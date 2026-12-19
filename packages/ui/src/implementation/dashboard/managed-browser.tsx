import { browserStream } from "./browser-stream.ts";
import { leaveDocument } from "../hooks/settle.ts";
import { Alert02Icon, ArrowReloadHorizontalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@executor-js/ui/components/button";
import { Spinner } from "@executor-js/ui/components/spinner";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";

type BrowserInput =
  | { readonly type: "click"; readonly x: number; readonly y: number }
  | {
      readonly type: "scroll";
      readonly x: number;
      readonly y: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | { readonly type: "key"; readonly key: string }
  | { readonly type: "text"; readonly text: string };

type Frame = {
  readonly src: string;
  readonly width: number;
  readonly height: number;
};

type Phase =
  | { readonly kind: "opening" }
  | {
      readonly kind: "review";
      id: string;
      origin: string;
      method: string;
      path: string;
      fields: string;
    }
  | { readonly kind: "reviewed"; allow: boolean }
  | { readonly kind: "live"; readonly lagging: boolean }
  | { readonly kind: "ended"; readonly message: string };

class ViewerFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const isTerminal = (error: unknown) =>
  error instanceof ViewerFailure && [401, 403, 404, 409, 410, 422].includes(error.status);

const FAST_POLL_MS = 80;
const IDLE_POLL_MS = 900;
const MAX_FRAME_FAILURES = 5;
const DRAG_SLOP_PX = 8;

const NAMED_KEYS = new Set([
  "Enter",
  "Backspace",
  "Delete",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS"]);

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {};

const text = (value: unknown, field: string) => {
  const found = record(value)[field];
  if (typeof found !== "string") throw new ViewerFailure(`The viewer response had no ${field}.`, 0);
  return found;
};

const count = (value: unknown, field: string) => {
  const found = record(value)[field];
  if (typeof found !== "number" || !Number.isFinite(found) || found <= 0)
    throw new ViewerFailure(`The viewer response had no ${field}.`, 0);
  return found;
};

const failureMessage = async (response: Response) => {
  const body: unknown = await response.json().catch(() => undefined);
  const message = record(body).message ?? record(body).error;
  if (typeof message === "string" && message.length > 0) return message;
  if (response.status === 409)
    return "Another session or tool is using this profile. Try again when it finishes.";
  if (response.status === 410)
    return "This session ended or moved to another window. Reopen the profile to continue.";
  if (response.status === 422)
    return "The browser could not complete this request. Try opening the profile again.";
  if (response.status === 404)
    return "This browser profile is unavailable. Check the linked profile in App accounts.";
  if (response.status === 401 || response.status === 403)
    return "You are not signed in to this Executor, or this app is not yours.";
  return `The browser host answered ${response.status}.`;
};

const endpoint = (
  base: string,
  action: "open" | "frame" | "input" | "stream" | "signal" | "close",
) => base + "/" + action;

const requestInit = (
  profile: string | undefined,
  body: unknown,
  extra?: RequestInit,
): RequestInit => ({
  method: "POST",
  credentials: "same-origin",
  cache: "no-store",
  redirect: "error",
  headers: {
    "content-type": "application/json",
    "x-executor-viewer": "1",
    ...(profile ? { "x-executor-profile": profile } : {}),
  },
  body: JSON.stringify(body),
  ...extra,
});

const post = async (
  app: string,
  profile: string | undefined,
  action: "open" | "frame" | "input" | "stream" | "signal" | "close",
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> => {
  const response = await fetch(
    endpoint(app, action),
    requestInit(profile, body, signal === undefined ? undefined : { signal }),
  );
  if (!response.ok) throw new ViewerFailure(await failureMessage(response), response.status);
  return response.json().catch(() => ({}));
};

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

const decodeFrame = async (src: string) => {
  const image = new Image();
  image.src = src;
  await image.decode().catch(() => undefined);
};

const pressedKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.nativeEvent.isComposing || event.key === "Process" || event.key === "Dead") return;
  if (MODIFIER_KEYS.has(event.key)) return;
  const shortcut = event.ctrlKey || event.metaKey;
  if (!shortcut && !NAMED_KEYS.has(event.key)) return;
  if (
    event.altKey ||
    (shortcut && (event.code !== "KeyA" || event.shiftKey)) ||
    (event.shiftKey && event.key !== "Tab")
  )
    return;

  const base = event.code.startsWith("Key")
    ? event.code.slice(3).toLowerCase()
    : event.code.startsWith("Digit")
      ? event.code.slice(5)
      : event.key === " "
        ? "Space"
        : event.key;
  const modifiers = [
    // external: the remote browser may run on another OS, and Playwright maps ControlOrMeta to its shortcut key.
    event.metaKey || event.ctrlKey ? "ControlOrMeta" : undefined,
    event.altKey ? "Alt" : undefined,
    event.shiftKey ? "Shift" : undefined,
  ].filter((modifier) => modifier !== undefined);
  return [...modifiers, base].join("+");
};

export function ManagedBrowser({ endpoint: base }: { readonly endpoint: string }) {
  const [profile] = useState(() =>
    typeof window === "undefined"
      ? undefined
      : (new URLSearchParams(window.location.hash.slice(1)).get("profile") ?? undefined),
  );
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: "opening" });
  const [frame, setFrame] = useState<Frame | undefined>();
  const [origin, setOrigin] = useState<string | undefined>();
  const [warning, setWarning] = useState(false);
  const [caret, setCaret] = useState({ left: 0, top: 0 });

  const session = useRef<string | undefined>(undefined);
  const closed = useRef(false);
  const inputs = useRef<Promise<void>>(Promise.resolve());
  const wake = useRef<() => void>(() => {});
  const playback = useRef<ReturnType<typeof browserStream> | undefined>(undefined);
  const video = useRef<HTMLVideoElement>(null);
  const screen = useRef<HTMLImageElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const pendingScroll = useRef<
    { x: number; y: number; deltaX: number; deltaY: number } | undefined
  >(undefined);
  const pointer = useRef<
    | { id: number; x: number; y: number; lastX: number; lastY: number; dragging: boolean }
    | undefined
  >(undefined);
  const frameSize = useRef({ width: 0, height: 0 });

  const end = useCallback(
    (message: string) => {
      const id = session.current;
      if (id !== undefined)
        void post(base, profile, "close", { session: id }).catch(() => undefined);
      playback.current?.close();
      closed.current = true;
      session.current = undefined;
      setFrame(undefined);
      setPhase({ kind: "ended", message });
    },
    [base, profile],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    closed.current = false;

    const run = async () => {
      let id: string;
      let openedOrigin: string;
      try {
        // external: an aborted fetch can still start a browser on the server; only its session id lets this page close it.
        const opened = await post(base, profile, "open", viewport());
        const review = record(opened).inspection;
        if (review) {
          const fields = record(review).fields;
          if (!Array.isArray(fields) || !fields.every((field) => typeof field === "string"))
            throw new ViewerFailure("Invalid fields", 0);
          if (!signal.aborted)
            setPhase({
              kind: "review",
              id: text(review, "id"),
              origin: text(opened, "origin"),
              method: text(review, "method"),
              path: text(review, "path"),
              fields: fields.join(", "),
            });
          return;
        }
        id = text(opened, "session");
        openedOrigin = text(opened, "origin");
      } catch (error) {
        if (!signal.aborted)
          end(error instanceof Error ? error.message : "Could not start the browser.");
        return;
      }
      if (signal.aborted) {
        void post(base, profile, "close", { session: id }).catch(() => undefined);
        return;
      }
      session.current = id;
      setOrigin(openedOrigin);
      document.title = new URL(openedOrigin).hostname;
      setPhase({ kind: "live", lagging: false });

      let retries = 0;
      while (
        video.current &&
        !signal.aborted &&
        !closed.current &&
        session.current === id &&
        retries < 3
      ) {
        const connection = new AbortController();
        const abort = () => connection.abort();
        let resizing = false;
        let timer: number | undefined;
        const resize = () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            resizing = true;
            abort();
          }, 200);
        };
        const player = browserStream({
          video: video.current,
          signal: (answer) =>
            post(base, profile, "signal", { session: id, answer }, connection.signal),
          image(image, width, height) {
            if (signal.aborted || closed.current || session.current !== id) return;
            const src = "data:image/jpeg;base64," + image;
            if (
              screen.current &&
              frameSize.current.width === width &&
              frameSize.current.height === height
            ) {
              screen.current.src = src;
              return;
            }
            frameSize.current = { width, height };
            setFrame({ src, width, height });
          },
        });
        playback.current = player;
        signal.addEventListener("abort", abort, { once: true });
        window.addEventListener("resize", resize);
        try {
          const response = await fetch(
            endpoint(base, "stream"),
            requestInit(
              profile,
              {
                session: id,
                ...viewport(),
                rtc: typeof RTCPeerConnection !== "undefined",
              },
              { signal: connection.signal },
            ),
          );
          if (
            !response.ok ||
            !response.body ||
            !response.headers.get("content-type")?.includes("application/x-ndjson")
          ) {
            await response.body?.cancel();
            break;
          }
          const started = await player.read(response.body, connection.signal);
          if (started) retries = 0;
        } catch {
          if (signal.aborted) return;
        } finally {
          signal.removeEventListener("abort", abort);
          window.removeEventListener("resize", resize);
          window.clearTimeout(timer);
          abort();
          player.close();
          if (playback.current === player) playback.current = undefined;
        }
        if (!resizing) await sleep(++retries * 250, signal);
      }
      let failures = 0;
      let unchanged = 0;
      let previous = "";
      while (!signal.aborted && !closed.current && session.current === id) {
        if (document.visibilityState === "hidden") {
          await new Promise<void>((resolve) => {
            wake.current = resolve;
            document.addEventListener("visibilitychange", () => resolve(), { once: true });
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          continue;
        }
        try {
          const next = await post(base, profile, "frame", { session: id, ...viewport() }, signal);
          setWarning(record(next).saveFailed === true);
          const src = `data:image/jpeg;base64,${text(next, "image")}`;
          const width = count(next, "width");
          const height = count(next, "height");
          unchanged = src === previous ? unchanged + 1 : 0;
          if (src !== previous) await decodeFrame(src);
          previous = src;
          if (signal.aborted || session.current !== id) return;
          frameSize.current = { width, height };
          setFrame((current) =>
            current?.src === src && current.width === width && current.height === height
              ? current
              : { src, width, height },
          );
          if (failures > 0) setPhase({ kind: "live", lagging: false });
          failures = 0;
        } catch (error) {
          if (signal.aborted || session.current !== id) return;
          failures += 1;
          if (isTerminal(error) || failures >= MAX_FRAME_FAILURES) {
            end(error instanceof Error ? error.message : "The browser stopped responding.");
            return;
          }
          setPhase({ kind: "live", lagging: true });
        }
        const delay =
          failures > 0
            ? 400 * 2 ** failures
            : Math.min(IDLE_POLL_MS, FAST_POLL_MS * 2 ** Math.min(unchanged, 4));
        const pause = new AbortController();
        wake.current = () => pause.abort();
        const stop = () => pause.abort();
        signal.addEventListener("abort", stop, { once: true });
        await sleep(delay, pause.signal);
        signal.removeEventListener("abort", stop);
      }
    };
    const start = window.setTimeout(() => void run(), 0);

    return () => {
      window.clearTimeout(start);
      playback.current?.close();
      controller.abort();
      wake.current();
      const id = session.current;
      session.current = undefined;
      if (id !== undefined && !closed.current)
        void post(base, profile, "close", { session: id }).catch(() => undefined);
    };
  }, [base, profile, attempt, end]);

  // external: sendBeacon cannot set x-executor-viewer, and only keepalive fetches outlive pagehide.
  useEffect(() => {
    const leave = () => {
      setFrame(undefined);
      const id = session.current;
      if (id === undefined || closed.current) return;
      playback.current?.close();
      closed.current = true;
      session.current = undefined;
      void fetch(
        endpoint(base, "close"),
        requestInit(profile, { session: id }, { keepalive: true }),
      ).catch(() => undefined);
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) leaveDocument((here) => here.reload());
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
    };
  }, [base, profile]);

  const send = useCallback(
    (event: BrowserInput) => {
      const id = session.current;
      if (id === undefined || closed.current) return;
      if (playback.current?.send(event)) return;
      inputs.current = inputs.current
        .then(() => post(base, profile, "input", { session: id, event }))
        .then(
          () => wake.current(),
          (error: unknown) => {
            if (isTerminal(error) && session.current === id)
              end(error instanceof Error ? error.message : "This browser session has ended.");
          },
        );
      wake.current();
    },
    [base, profile, end],
  );

  const toPage = (clientX: number, clientY: number) => {
    const element = screen.current;
    const { width, height } = frameSize.current;
    if (element === null || width === 0) return;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const x = ((clientX - box.left) / box.width) * width;
    const y = ((clientY - box.top) / box.height) * height;
    if (x < 0 || y < 0 || x > width || y > height) return;
    return { x: Math.min(width - 1, Math.round(x)), y: Math.min(height - 1, Math.round(y)) };
  };

  const focusKeyboard = (clientX?: number, clientY?: number) => {
    const surface = keyboard.current?.parentElement?.getBoundingClientRect();
    if (surface !== undefined && clientX !== undefined && clientY !== undefined)
      setCaret({ left: clientX - surface.left, top: clientY - surface.top });
    keyboard.current?.focus({ preventScroll: true });
  };

  const flushScroll = () => {
    const scroll = pendingScroll.current;
    pendingScroll.current = undefined;
    if (scroll === undefined) return;
    const limit = (n: number) => Math.max(-4000, Math.min(4000, n));
    send({ type: "scroll", ...scroll, deltaX: limit(scroll.deltaX), deltaY: limit(scroll.deltaY) });
  };

  const queueScroll = (clientX: number, clientY: number, deltaX: number, deltaY: number) => {
    const point = toPage(clientX, clientY);
    if (point === undefined) return;
    const scale = frameSize.current.width / (screen.current?.getBoundingClientRect().width || 1);
    const scroll = pendingScroll.current;
    if (scroll === undefined) {
      pendingScroll.current = { ...point, deltaX: deltaX * scale, deltaY: deltaY * scale };
      requestAnimationFrame(flushScroll);
    } else {
      scroll.deltaX += deltaX * scale;
      scroll.deltaY += deltaY * scale;
    }
  };

  const onWheel = (event: WheelEvent<HTMLImageElement>) => {
    const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    queueScroll(event.clientX, event.clientY, event.deltaX * lines, event.deltaY * lines);
  };

  const onPointerDown = (event: PointerEvent<HTMLImageElement>) => {
    if (event.button !== 0) return;
    playback.current?.enableSound();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      dragging: false,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLImageElement>) => {
    const press = pointer.current;
    if (press === undefined || press.id !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    if (!press.dragging && moved < DRAG_SLOP_PX) return;
    press.dragging = true;
    if (event.pointerType !== "mouse")
      queueScroll(press.x, press.y, press.lastX - event.clientX, press.lastY - event.clientY);
    press.lastX = event.clientX;
    press.lastY = event.clientY;
  };

  const onPointerUp = (event: PointerEvent<HTMLImageElement>) => {
    const press = pointer.current;
    pointer.current = undefined;
    if (press === undefined || press.id !== event.pointerId || press.dragging) return;
    const point = toPage(event.clientX, event.clientY);
    if (point !== undefined) send({ type: "click", ...point });
    focusKeyboard(event.clientX, event.clientY);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    playback.current?.enableSound();
    const key = pressedKey(event);
    if (key === undefined) return;
    event.preventDefault();
    send({ type: "key", key });
  };

  const onInput = (event: FormEvent<HTMLTextAreaElement>) => {
    const field = event.currentTarget;
    const native = event.nativeEvent;
    if ("isComposing" in native && native.isComposing === true) return;
    if (field.value.length > 0) send({ type: "text", text: field.value });
    field.value = "";
  };

  const onCompositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    const field = event.currentTarget;
    const value = field.value || event.data;
    if (value.length > 0) send({ type: "text", text: value });
    field.value = "";
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    event.preventDefault();
    const pasted = event.clipboardData.getData("text/plain");
    if (/^[^\p{Cc}\p{Cs}]{1,512}$/u.test(pasted)) send({ type: "text", text: pasted });
  };

  if (phase.kind === "review" || phase.kind === "reviewed") {
    const decide = async (allow: boolean) => {
      if (phase.kind !== "review") return;
      setPhase({ kind: "opening" });
      try {
        const result = await post(base, profile, "open", { decision: { id: phase.id, allow } });
        if (record(result).reviewed !== true) throw new ViewerFailure("Review expired", 409);
        setPhase({ kind: "reviewed", allow });
      } catch {
        end("The inspection request expired or could not be reviewed.");
      }
    };
    return (
      <main className="fixed inset-0 grid place-items-center bg-background p-6 text-foreground">
        <section className="grid max-w-md gap-4 rounded-lg border p-6 shadow-sm">
          {phase.kind === "review" ? (
            <>
              <h1 className="text-lg font-semibold">Share a JSON sample with this app?</h1>
              <p className="text-sm break-all">
                Profile {profile} · {phase.origin}
              </p>
              <code>
                {phase.method} {phase.path}
              </code>
              <p className="text-sm">
                The app and its agent can read these fields from one matching request and response
                within two minutes of requesting access. Values may appear in tool history.
              </p>
              <strong className="text-sm">{phase.fields}</strong>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => void decide(false)}>
                  Decline
                </Button>
                <Button onClick={() => void decide(true)}>Allow once</Button>
              </div>
            </>
          ) : (
            <p role="status">
              {phase.allow
                ? "Allowed once. Return to the agent to run the inspection."
                : "Inspection declined."}{" "}
              You can close this tab.
            </p>
          )}
        </section>
      </main>
    );
  }
  const live = phase.kind === "live";
  const site = origin ? new URL(origin).hostname : "Managed browser";
  return (
    <div className="fixed inset-0 z-50 bg-background text-foreground">
      <main className="relative grid h-full w-full place-items-center overflow-hidden">
        {frame !== undefined && live && (
          <img
            ref={screen}
            src={frame.src}
            alt={`Live view of the browser for ${site}`}
            draggable={false}
            className="block max-h-dvh max-w-full touch-none select-none object-contain"
            style={{
              width: `min(100vw, ${(100 * frame.width) / frame.height}dvh)`,
              aspectRatio: `${frame.width} / ${frame.height}`,
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => (pointer.current = undefined)}
            onWheel={onWheel}
            onContextMenu={(event) => event.preventDefault()}
          />
        )}
        <video
          ref={video}
          hidden
          playsInline
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-auto max-h-dvh max-w-full object-contain"
          style={
            frame
              ? {
                  width: `min(100vw, ${(100 * frame.width) / frame.height}dvh)`,
                  aspectRatio: `${frame.width} / ${frame.height}`,
                }
              : undefined
          }
        />
        <textarea
          ref={keyboard}
          aria-label={`Keyboard input for ${site}`}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={!live}
          className="pointer-events-none absolute h-6 w-px resize-none border-0 bg-transparent p-0 text-transparent caret-transparent opacity-0 outline-none"
          style={{ left: caret.left, top: caret.top }}
          onKeyDown={onKeyDown}
          onInput={onInput}
          onCompositionEnd={onCompositionEnd}
          onPaste={onPaste}
        />
        {live && (phase.lagging || warning) && (
          <p
            role="status"
            className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-md bg-foreground px-3 py-2 text-sm text-background shadow"
          >
            {phase.lagging
              ? "Reconnecting…"
              : "Executor couldn’t save this session. Keep this window open while it retries."}
          </p>
        )}
        <Overlay
          phase={phase}
          hasFrame={frame !== undefined}
          onRetry={() => {
            setPhase({ kind: "opening" });
            setFrame(undefined);
            setAttempt((value) => value + 1);
          }}
        />
      </main>
    </div>
  );
}

function Overlay({
  phase,
  hasFrame,
  onRetry,
}: {
  readonly phase: Phase;
  readonly hasFrame: boolean;
  readonly onRetry: () => void;
}) {
  if (phase.kind === "live" && hasFrame) return null;
  const body =
    phase.kind === "opening" || (phase.kind === "live" && !hasFrame) ? (
      <>
        <Spinner className="size-6 text-muted-foreground" />
        <h1 className="text-base font-semibold">Opening browser…</h1>
        <p className="text-sm text-muted-foreground">
          Executor saves your sign-in automatically. Close this window to let tools use it.
        </p>
      </>
    ) : (
      <>
        <HugeiconsIcon
          icon={Alert02Icon}
          aria-hidden
          size={28}
          strokeWidth={1.6}
          className="text-destructive"
        />
        <h1 className="text-base font-semibold">Browser unavailable</h1>
        <p role="alert" className="text-sm text-muted-foreground">
          {phase.kind === "ended" ? phase.message : ""}
        </p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <HugeiconsIcon icon={ArrowReloadHorizontalIcon} aria-hidden strokeWidth={1.8} />
          Try again
        </Button>
      </>
    );
  return (
    <div
      className={`absolute inset-0 grid place-items-center p-6 ${hasFrame ? "bg-background/70 backdrop-blur-sm" : ""}`}
    >
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-lg border bg-background px-6 py-7 text-center shadow-sm">
        {body}
      </div>
    </div>
  );
}
