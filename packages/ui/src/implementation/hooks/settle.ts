import { scheduleTask } from "@effect/atom-react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";

const pending = new Set<object>();
const releasing = new Map<object, number>();
interface Commits {
  requested: number;
  request: ((generation: number) => void) | undefined;
}
const commits: Commits = { requested: 0, request: undefined };
const documentKey = {};
if (typeof document !== "undefined") pending.add(documentKey);

const publish = () => {
  const root = document.documentElement;
  if (root.hasAttribute("data-hydrated")) root.dataset.settling = String(pending.size);
};

const release = (through: number) => {
  for (const [key, generation] of releasing)
    if (generation <= through) {
      releasing.delete(key);
      pending.delete(key);
    }
  publish();
};

export const markSettling = (key: object, active: boolean) => {
  if (typeof document === "undefined") return;
  if (active) {
    releasing.delete(key);
    if (pending.has(key)) return;
    pending.add(key);
    publish();
    return;
  }
  if (!pending.has(key) || releasing.has(key)) return;
  const request = commits.request;
  if (request === undefined) {
    pending.delete(key);
    publish();
    return;
  }
  commits.requested += 1;
  const generation = commits.requested;
  releasing.set(key, generation);
  scheduleTask(() => request(generation));
};

export const documentDrawn = () => markSettling(documentKey, false);

export const useDrawnInsteadOfRoute = (drawn: boolean) =>
  useLayoutEffect(() => {
    if (drawn) documentDrawn();
  }, [drawn]);

export const leaveDocument = (leave: (here: Location) => void) => {
  markSettling({}, true);
  leave(window.location);
};

export const settling = <A>(work: Promise<A>): Promise<A> => {
  const key = {};
  markSettling(key, true);
  return work.finally(() => markSettling(key, false));
};

export const runSettled = <A, E>(effect: Effect.Effect<A, E>) =>
  settling(Effect.runPromiseExit(effect));

export const useSettled = <Args extends ReadonlyArray<unknown>, A>(
  set: (...args: Args) => Promise<A>,
) => useCallback((...args: Args) => settling(set(...args)), [set]);

export const useSettling = (active: boolean) =>
  useLayoutEffect(() => {
    if (!active) return;
    const key = {};
    markSettling(key, true);
    return () => markSettling(key, false);
  }, [active]);

export function SettleMarks() {
  const [committed, setCommitted] = useState(0);
  useEffect(() => {
    commits.request = (generation) => setCommitted((current) => Math.max(current, generation));
    document.documentElement.dataset.hydrated = "";
    publish();
    return () => {
      commits.request = undefined;
    };
  }, []);
  useLayoutEffect(() => release(committed), [committed]);
  return null;
}

export const settles = <A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
  Atom.readable(
    (get) => {
      const key = {};
      const result = get(atom);
      markSettling(key, AsyncResult.isInitial(result) || result.waiting);
      get.addFinalizer(() => markSettling(key, false));
      return result;
    },
    (refresh) => refresh(atom),
  );
