import {
  createElement,
  Fragment,
  Suspense,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

// external: React hydrates a Suspense boundary only once everything in it can render, so the
// boundary around a split view stays as the server drew it until the view's code has loaded. An
// urgent update that reaches it before then, as new props or as a changed context value from any
// provider above it, makes React stop hydrating it and draw it again from scratch, dropping what
// the person already did in the server's HTML. A transition that reaches it waits until it has
// hydrated instead. Every atom read is a useSyncExternalStore read, whose updates are always
// urgent; useDeferredValue keeps the previous value in the urgent render and delivers the new one
// as a transition.
//
// Only that case is held: a boundary React is hydrating from the server's HTML, and an update to
// the same view, app or organization. A boundary mounted in the browser has no server HTML to keep,
// a different view or identity is new content, and once nothing is waiting nothing is deferred.

const dehydrated = new Set<object>();

const settled = new WeakSet<object>();

const hydrated = new WeakSet<object>();

// external: in React 19.3 the transition useDeferredValue schedules does not commit when it reached
// a boundary that was still dehydrated: React hydrates the boundary with the props it already had,
// retries the transition, and the retry stops at the boundary without committing. So each
// component that has committed a held value renders once more when a server-drawn boundary
// settles, and then hands over its latest value.
const holding = new Set<() => void>();

const stopWaiting = (boundary: object) => {
  if (!dehydrated.delete(boundary)) return;
  for (const release of holding) release();
};

const settle = (boundary: object) => {
  settled.add(boundary);
  stopWaiting(boundary);
};

function Settled({ boundary }: { readonly boundary: object }) {
  useLayoutEffect(() => settle(boundary), [boundary]);
  return null;
}

const noSubscription = () => () => {};

// external: React reads a useSyncExternalStore server snapshot only when the component is being
// hydrated from the server's HTML and the client snapshot otherwise; there is no other way to ask
// it. The client snapshot then stays equal to what hydration read, so React never renders again
// for it.
const useHydratedFromServer = (boundary: object) =>
  useSyncExternalStore(
    noSubscription,
    () => hydrated.has(boundary),
    () => {
      hydrated.add(boundary);
      return true;
    },
  );

interface Committed<A> {
  readonly identity: unknown;
  readonly value: A;
  readonly handed: unknown;
}

/* oxlint-disable react/refs -- useHeld reads what its component last committed, written only in its layout effect; this build does not run the React Compiler */
const useHeld = <A>(waiting: boolean, identity: unknown, value: A): A => {
  const [, release] = useReducer((renders: number) => renders + 1, 0);
  const committed = useRef<Committed<A>>({ identity, value, handed: undefined });
  const live = useMemo(() => ({ identity, value }), [identity, value]);
  const last = committed.current;
  const hold = waiting && Object.is(last.identity, identity) && !Object.is(last.value, value);
  const deferred = useDeferredValue(hold ? live : last.handed);
  const held = hold && deferred !== live;
  const result = held ? last.value : value;
  useLayoutEffect(() => {
    committed.current = { identity, value: result, handed: deferred };
  }, [identity, result, deferred]);
  useLayoutEffect(() => {
    if (!held) return;
    holding.add(release);
    return () => {
      holding.delete(release);
    };
  }, [held]);
  return result;
};
/* oxlint-enable react/refs */

interface Inputs {
  readonly fallback: ReactNode;
  readonly children?: ReactNode;
}

function ViewBoundary({ fallback, children }: Inputs) {
  const [boundary] = useState(() => ({}));
  const fromServer = useHydratedFromServer(boundary);
  useLayoutEffect(() => {
    if (!fromServer || settled.has(boundary)) return;
    dehydrated.add(boundary);
    return () => stopWaiting(boundary);
  }, [boundary, fromServer]);
  const inputs = useMemo(() => ({ fallback, children }), [fallback, children]);
  const shown = useHeld(dehydrated.has(boundary), undefined, inputs);
  return useMemo(
    () =>
      createElement(
        Suspense,
        {
          fallback: createElement(
            Fragment,
            null,
            createElement(Settled, { boundary }),
            shown.fallback,
          ),
        },
        createElement(Settled, { boundary }),
        shown.children,
      ),
    [boundary, shown],
  );
}

export function SplitViewBoundary({
  view,
  fallback,
  children,
}: Inputs & { readonly view: string }) {
  return createElement(ViewBoundary, { key: view, fallback }, children);
}

export const useHeldWhileSplitViewsDraw = <A>(identity: string, value: A): A =>
  useHeld(dehydrated.size > 0, identity, value);
