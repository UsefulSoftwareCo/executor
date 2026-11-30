/**
 * Desktop features, as an optional service. Present when the page is open in
 * the Executor desktop app, absent in a browser tab:
 *
 * ```ts
 * const found = yield* Desktop.find
 * if (Option.isNone(found)) return                        // a browser tab
 * const presses = yield* found.value.shortcut("CommandOrControl+Shift+I")   // held while the scope is open
 * yield* Stream.runForEach(presses, () => openSearch)
 * ```
 *
 * Notifications, the microphone and the camera are the web's own APIs; the
 * desktop asks the person in front of them. This service has what the web has
 * no API for.
 */
import { Context, Effect, Layer, Option, Queue, Schedule, type Scope, Stream } from "effect";
import {
  type Bridge,
  findBridge,
  type PermissionState,
  SHORTCUT_EVENT,
  WINDOW_EVENT,
  type WindowOptions,
} from "./bridge.ts";
import {
  type DesktopError,
  type DesktopInvalidInput,
  type DesktopPermissionDenied,
  type DesktopUnsupported,
  fromRejection,
  type PermissionName,
  type ShortcutTaken,
} from "./errors.ts";

export type { PermissionState, WindowOptions };

export interface DesktopShape {
  /** Whether the person allowed `name`, without asking. */
  readonly permission: (name: PermissionName) => Effect.Effect<PermissionState, DesktopError>;
  /** Ask now, if the person has not answered yet, and return their answer. */
  readonly requestPermission: (
    name: PermissionName,
  ) => Effect.Effect<PermissionState, DesktopError>;
  /**
   * Hold a global shortcut, in Electron's accelerator syntax, while the scope
   * is open; its presses are the stream. Closing the scope gives it back.
   */
  readonly shortcut: (
    accelerator: string,
  ) => Effect.Effect<
    Stream.Stream<void>,
    ShortcutTaken | DesktopPermissionDenied | DesktopInvalidInput | DesktopUnsupported,
    Scope.Scope
  >;
  readonly menuBar: {
    /** Up to 24 characters beside the app's menu-bar icon; `null` shows the app's name. */
    readonly setTitle: (text: string | null) => Effect.Effect<void, DesktopError>;
  };
  readonly window: {
    readonly show: Effect.Effect<void, DesktopError>;
    readonly hide: Effect.Effect<void, DesktopError>;
    readonly focus: Effect.Effect<void, DesktopError>;
    readonly toggle: Effect.Effect<void, DesktopError>;
    /** Keep the window above others. Needs the `floating` permission. */
    readonly setFloating: (on: boolean) => Effect.Effect<void, DesktopError>;
    /** Open another window of the app at a path on its own address, or focus the one that shows it. */
    readonly open: (path: string, options?: WindowOptions) => Effect.Effect<void, DesktopError>;
    /** The page's window gaining and losing focus. */
    readonly events: Stream.Stream<"focus" | "blur">;
  };
  readonly badge: {
    /** A count on the app's icon; `null` or 0 removes it. */
    readonly set: (count: number | null) => Effect.Effect<void, DesktopError>;
  };
  /** Ask for system audio; afterwards `getDisplayMedia` in this page captures what the computer plays. */
  readonly systemAudio: Effect.Effect<void, DesktopError>;
}

export class Desktop extends Context.Service<Desktop, DesktopShape>()("apps/desktop/Desktop") {}

/** Where the bridge and its events are: the page's `window`. Set it only in tests. */
export const DesktopWindow = Context.Reference<unknown>("apps/desktop/DesktopWindow", {
  defaultValue: () => globalThis,
});

const call = <A>(run: () => Promise<A>): Effect.Effect<A, DesktopError> =>
  Effect.tryPromise({ try: run, catch: (cause) => cause }).pipe(
    Effect.catch((cause) => {
      const error = fromRejection(cause);
      return error === undefined ? Effect.die(cause) : Effect.fail(error);
    }),
  );

interface Target {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

const detail = (event: unknown): Record<string, unknown> | undefined => {
  const value = (event as { detail?: unknown } | null)?.detail;
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
};

/** The service over a bridge, with presses and window events from `target`. */
export const make = (bridge: Bridge, target: Target): DesktopShape => ({
  permission: (name) => call(() => bridge.permission(name)),
  requestPermission: (name) => call(() => bridge.requestPermission(name)),
  shortcut: (accelerator) =>
    Effect.gen(function* () {
      const presses = yield* Queue.unbounded<void>();
      const { id } = yield* Effect.acquireRelease(
        call(() => bridge.registerShortcut(accelerator)).pipe(
          Effect.catchTag("SystemAudioBlocked", (error) => Effect.die(error)),
        ),
        ({ id }) =>
          // external: the desktop app holds a shortcut until unregisterShortcut resolves, even across a page reload.
          call(() => bridge.unregisterShortcut(id)).pipe(
            Effect.retry({ schedule: Schedule.exponential("50 millis"), times: 4 }),
            Effect.catch((error) =>
              Effect.logWarning("apps/desktop: a shortcut could not be given back", error),
            ),
          ),
      );
      // external: the desktop app delivers every shortcut press to every window of the app.
      const listener = (event: unknown) => {
        if (detail(event)?.id === id) Queue.offerUnsafe(presses, undefined);
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => target.addEventListener(SHORTCUT_EVENT, listener)),
        () =>
          Effect.andThen(
            Effect.sync(() => target.removeEventListener(SHORTCUT_EVENT, listener)),
            Queue.shutdown(presses),
          ),
      );
      return Stream.fromQueue(presses);
    }),
  menuBar: { setTitle: (text) => call(() => bridge.setMenuBarTitle(text)) },
  window: {
    show: call(() => bridge.windowAction("show")),
    hide: call(() => bridge.windowAction("hide")),
    focus: call(() => bridge.windowAction("focus")),
    toggle: call(() => bridge.windowAction("toggle")),
    setFloating: (on) => call(() => bridge.setFloating(on)),
    open: (path, options) => call(() => bridge.openWindow(path, options ?? {})),
    events: Stream.callback<"focus" | "blur">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (event: unknown) => {
            const type = detail(event)?.type;
            if (type === "focus" || type === "blur") Queue.offerUnsafe(queue, type);
          };
          target.addEventListener(WINDOW_EVENT, listener);
          return listener;
        }),
        (listener) => Effect.sync(() => target.removeEventListener(WINDOW_EVENT, listener)),
      ),
    ),
  },
  badge: { set: (count) => call(() => bridge.setBadge(count)) },
  systemAudio: call(() => bridge.systemAudio()),
});

/** The desktop service if the page is in the desktop app, from the window itself. */
export const fromWindow: Effect.Effect<Option.Option<DesktopShape>> = Effect.gen(function* () {
  const host = yield* DesktopWindow;
  const bridge = findBridge(host);
  return bridge === undefined ? Option.none() : Option.some(make(bridge, host as Target));
});

/**
 * The desktop, when there is one: a provided {@link Desktop} first (a test or
 * a stand-in), then the window's own bridge.
 */
export const find: Effect.Effect<Option.Option<DesktopShape>> = Effect.gen(function* () {
  const provided = yield* Effect.serviceOption(Desktop);
  return Option.isSome(provided) ? provided : yield* fromWindow;
});

/**
 * Provides {@link Desktop} in the desktop app and nothing in a browser tab, so
 * code below it reads it with `Effect.serviceOption(Desktop)`.
 */
export const layer: Layer.Layer<never> = Layer.unwrap(
  Effect.map(fromWindow, (found) =>
    Option.isSome(found)
      ? (Layer.succeed(Desktop, found.value) as Layer.Layer<never>)
      : Layer.empty,
  ),
);
