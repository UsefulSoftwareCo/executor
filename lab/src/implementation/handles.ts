import { createHook } from "node:async_hooks";
import { Duration } from "effect";
import { hangAfter } from "../contracts/clock.ts";
import { repositoryRoot } from "./call-site.ts";

const tracked = new Set([
  "TCPWRAP",
  "TCPSERVERWRAP",
  "PIPEWRAP",
  "PIPESERVERWRAP",
  "PROCESSWRAP",
  "UDPWRAP",
  "FSEVENTWRAP",
  "Timeout",
]);

interface Handle {
  readonly type: string;
  readonly resource: WeakRef<object>;
  readonly origin: string;
}

const originOf = (stack: string | undefined) =>
  (stack ?? "")
    .split("\n")
    .slice(1)
    .map((frame) => frame.trim())
    .find(
      (frame) =>
        frame.includes(repositoryRoot) &&
        !frame.includes("/lab/src/implementation/handles.ts") &&
        !frame.includes("node_modules/.bun/vitest") &&
        !frame.includes("node_modules/.bun/@vitest"),
    ) ?? "an unknown origin";

const runnerFrames = ["node_modules/.bun/vitest", "node_modules/.bun/@vitest"];

export const openedByRunner = (stack: string | undefined) => {
  const first = (stack ?? "")
    .split("\n")
    .slice(1)
    .map((frame) => frame.trim())
    .find(
      (frame) =>
        !frame.includes("(node:") &&
        !frame.startsWith("at node:") &&
        !frame.includes("/lab/src/implementation/handles.ts"),
    );
  return first !== undefined && runnerFrames.some((runner) => first.includes(runner));
};

const deepStack = () => {
  const previous = Error.stackTraceLimit;
  Error.stackTraceLimit = 60;
  const stack = new Error().stack;
  Error.stackTraceLimit = previous;
  return stack;
};

const holdsProcessOpen = (handle: Handle) => {
  const resource = handle.resource.deref();
  if (resource === undefined) return false;
  return "hasRef" in resource && typeof resource.hasRef === "function"
    ? resource.hasRef() === true
    : true;
};

export const installHandleTracker = () => {
  const open = new Map<number, Handle>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of Array.from(listeners)) listener();
  };
  const window = { recording: false };
  createHook({
    init(asyncId, type, _trigger, resource) {
      if (!window.recording || !tracked.has(type)) return;
      const stack = deepStack();
      if (openedByRunner(stack)) return;
      open.set(asyncId, { type, resource: new WeakRef(resource), origin: originOf(stack) });
    },
    after(asyncId) {
      if (open.has(asyncId) && listeners.size > 0) setImmediate(notify);
    },
    destroy(asyncId) {
      if (open.delete(asyncId)) notify();
    },
  }).enable();
  const leaked = () => [...open.values()].filter(holdsProcessOpen);
  return {
    opened: () => leaked().map((handle) => `${handle.type} opened at ${handle.origin}`),
    start: () => {
      window.recording = true;
    },
    settle: () =>
      new Promise<void>((resolve, reject) => {
        if (leaked().length === 0) return resolve();
        const check = () => {
          if (leaked().length > 0) return;
          listeners.delete(check);
          clearTimeout(hang);
          resolve();
        };
        const hang = setTimeout(() => {
          listeners.delete(check);
          if (leaked().length === 0) return resolve();
          reject(
            new Error(
              `A test left handles open after it finished:\n${leaked()
                .map((handle) => `  ${handle.type} opened at ${handle.origin}`)
                .join("\n")}`,
            ),
          );
        }, Duration.toMillis(hangAfter));
        hang.unref();
        listeners.add(check);
      }),
  };
};
