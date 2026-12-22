import { parseUrl } from "./url.ts";
import { Schema } from "effect";
import type { CDPSession, Page } from "playwright";
import { blockedNavigation } from "./runtime.ts";

// external: H.264 level 5.1 supports 4K, but a 3840 × 2880 frame exceeds its macroblock budget.
const maxScale = (width: number, height: number) =>
  Math.min(3840 / width, 2880 / height, Math.sqrt((3840 * 2160) / (width * height)));

export const viewport = (w: unknown, h: unknown, video = false) => {
  if (
    typeof w !== "number" ||
    typeof h !== "number" ||
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w < 1 ||
    h < 1
  )
    return { width: 1280, height: 800 };
  const scale = Math.min(1, video ? maxScale(w, h) : Math.min(1920 / w, 1440 / h));
  const round = video ? Math.floor : Math.round;
  return {
    width: Math.max(240, round(w * scale)),
    height: Math.max(180, round(h * scale)),
  };
};
const quality = 80;
const trustMs = 1000;
const settleMs = 100;

const below = (limit: number) =>
  Schema.Finite.check(Schema.makeFilter((value) => value >= 0 && value < limit));
const X = below(3840);
const Y = below(2880);
const Delta = Schema.Finite.check(Schema.makeFilter((value) => Math.abs(value) <= 4000));
const Key = Schema.Literals([
  "Enter",
  "Tab",
  "Shift+Tab",
  "Escape",
  "Backspace",
  "Delete",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ControlOrMeta+a",
  "ControlOrMeta+z",
  "ControlOrMeta+Shift+z",
  "Control+Backspace",
  "Meta+Backspace",
  "Shift+ArrowLeft",
  "Shift+ArrowRight",
  "Shift+ArrowUp",
  "Shift+ArrowDown",
  "Shift+Home",
  "Shift+End",
]);
const Text = Schema.String.check(Schema.isPattern(/^[^\p{Cc}\p{Cs}]{1,512}$/u));
const Scroll = Schema.Struct({
  type: Schema.Literal("scroll"),
  x: X,
  y: Y,
  deltaX: Delta,
  deltaY: Delta,
});
export const isScroll = Schema.is(Scroll);
const Input = Schema.Union([
  Schema.Struct({ type: Schema.Literal("click"), x: X, y: Y }),
  Scroll,
  Schema.Struct({ type: Schema.Literal("key"), key: Key }),
  Schema.Struct({ type: Schema.Literal("text"), text: Text }),
]);
const valid = Schema.is(Input);

const bounded = async <T>(promise: Promise<T>, ms: number) => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Browser deadline exceeded")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export const interactive = (page: Page, initial = viewport(undefined, undefined)) => {
  let { width, height } = initial;
  let session: CDPSession | undefined;
  let scale = 1;
  let subscriber: ((image: string) => void) | undefined;
  let lastCast: string | undefined;
  let latest: string | undefined;
  let stamp = 0;
  let seq = 0;
  let held: number[] = [];
  let lossy = false;
  let waiter: ((image: string | undefined) => void) | undefined;
  let capture: Promise<{ image: string; width: number; height: number; url: string }> | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let closed = false;

  const drop = async () => {
    const live = session;
    session = undefined;
    lastCast = undefined;
    latest = undefined;
    held = [];
    lossy = false;
    waiter?.(undefined);
    await live?.detach().catch(() => undefined);
  };

  const ack = (ids: readonly number[]) => {
    const live = session;
    for (const sessionId of ids) {
      void live?.send("Page.screencastFrameAck", { sessionId }).catch(() => {
        if (session === live) void drop();
      });
    }
  };

  const start = async () => {
    await page.setViewportSize({ width, height });
    try {
      const cdp = await page.context().newCDPSession(page);
      session = cdp;
      cdp.once("close", () => {
        if (session === cdp) void drop();
      });
      cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
        if (session !== cdp) return;
        // external: Capturing a full-size still can cause the compositor to resend the same frame.
        if (subscriber && !waiter && data === lastCast) {
          ack([sessionId]);
          return;
        }
        lastCast = data;
        seq++;
        latest = data;
        stamp = Date.now();
        if (subscriber && !waiter) {
          ack([sessionId]);
          subscriber(data);
          return;
        }
        if (waiter) {
          ack([sessionId]);
          waiter(data);
          return;
        }
        // external: Chromium drops screencast frames while earlier ones are unacknowledged.
        lossy ||= held.length > 0;
        if (held.length === 8) ack(held.splice(0));
        held.push(sessionId);
      });
    } catch {
      await drop();
    }
    if (closed) await drop();
  };

  const ready = start();
  ready.catch(() => undefined);

  let casting: Promise<void> | undefined;
  const startCast = async () => {
    await ready;
    const cdp = session;
    if (!cdp || closed) return;
    try {
      await cdp.send("Page.startScreencast", {
        format: "jpeg",
        quality,
        maxWidth: width,
        maxHeight: height,
      });
    } catch {
      if (session === cdp) await drop();
    }
  };

  const next = () =>
    new Promise<string | undefined>((resolve) => {
      const timer = setTimeout(() => waiter?.(undefined), settleMs);
      waiter = (image) => {
        clearTimeout(timer);
        waiter = undefined;
        resolve(image);
      };
    });

  const shot = async () => {
    const at = seq;
    const buffer = await page.screenshot({
      type: "jpeg",
      quality,
      scale: "css",
      caret: "initial",
      timeout: 4000,
    });
    if (at !== seq && latest) return latest;
    const image = buffer.toString("base64");
    if (session && at === seq) {
      latest = image;
      stamp = Date.now();
    }
    return image;
  };

  const grab = async () => {
    await (casting ??= startCast());
    if (closed) throw new Error("Interactive tab closed");
    if (session) {
      const dropped = lossy;
      const current = !dropped && Date.now() - stamp < trustMs ? latest : undefined;
      ack(held);
      held = [];
      lossy = false;
      const image = current ?? (dropped ? await next() : undefined);
      if (image) return image;
      if (closed) throw new Error("Interactive tab closed");
    }
    return shot();
  };

  const act = async (event: typeof Input.Type) => {
    await ready;
    if (closed) throw new Error("Interactive tab closed");
    if (event.type === "click") return page.mouse.click(event.x, event.y);
    if (event.type === "scroll") {
      if (session)
        return session.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: event.x,
          y: event.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        });
      await page.mouse.move(event.x, event.y);
      return page.mouse.wheel(event.deltaX, event.deltaY);
    }
    if (event.type === "key") {
      // On Linux Chromium has no native Cmd+Backspace binding. Send the
      // editing command, not Ctrl+Backspace (which deletes just one word).
      if (event.key === "Meta+Backspace" && session) {
        const key = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, modifiers: 4 };
        await session.send("Input.dispatchKeyEvent", {
          ...key,
          type: "rawKeyDown",
          commands: ["DeleteToBeginningOfLine"],
        });
        await session.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
        return;
      }
      return page.keyboard.press(event.key);
    }
    return page.keyboard.type(event.text);
  };

  const onClose = () => void close();
  const close = async () => {
    page.off("close", onClose);
    closed = true;
    await drop();
  };
  page.once("close", onClose);

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    wheel(event: typeof Scroll.Type) {
      if (closed || event.x >= width || event.y >= height || !session) return undefined;
      return bounded(act(event), 8000);
    },
    ready,
    async density(pixelRatio: unknown, size = { width, height }) {
      await ready;
      const ratio =
        typeof pixelRatio === "number" && Number.isFinite(pixelRatio)
          ? Math.max(1, Math.min(2, pixelRatio, maxScale(size.width, size.height)))
          : 1;
      if (session && (scale !== ratio || width !== size.width || height !== size.height)) {
        // external: CDP keeps input in CSS pixels while the compositor draws at display density.
        await session.send("Emulation.setDeviceMetricsOverride", {
          ...size,
          deviceScaleFactor: ratio,
          mobile: false,
        });
        width = size.width;
        height = size.height;
        scale = ratio;
      }
      return {
        width: Math.min(3840, Math.ceil(width * scale)),
        height: Math.min(2880, Math.ceil(height * scale)),
      };
    },
    preview: shot,
    async still() {
      if (!session || closed) return;
      const { data } = await bounded(
        session.send("Page.captureScreenshot", { format: "png", fromSurface: true }),
        2000,
      );
      if (data.length > Math.ceil((4 * 1024 * 1024) / 3) * 4) return;
      return Buffer.from(data, "base64");
    },
    blockedOrigin: () => blockedNavigation(page),
    followOrigin(callback: (origin: string) => void) {
      let last: string | undefined;
      const changed = (frame: import("playwright").Frame) => {
        if (frame !== page.mainFrame()) return;
        const url = parseUrl(frame.url());
        if (url?.protocol !== "https:" || url.origin === last) return;
        last = url.origin;
        callback(last);
      };
      page.on("framenavigated", changed);
      changed(page.mainFrame());
      return () => page.off("framenavigated", changed);
    },
    subscribe(callback: (image: string) => void) {
      casting ??= startCast();
      void casting.catch(() => undefined);
      subscriber = callback;
      ack(held);
      held = [];
      if (latest) callback(latest);
      return () => {
        if (subscriber === callback) subscriber = undefined;
      };
    },
    frame: () =>
      (capture ??= grab()
        .then((image) => ({ image, width, height, url: page.url() }))
        .finally(() => {
          capture = undefined;
        })),
    input: async (event: unknown): Promise<void> => {
      if (!valid(event) || ("x" in event && (event.x >= width || event.y >= height)))
        throw new Error("Invalid input");
      if (closed || queued >= 32) throw new Error("Interactive tab unavailable");
      queued++;
      const run = tail
        .then(() => bounded(act(event), 8000))
        .finally(() => {
          queued--;
        });
      tail = run.catch(() => undefined);
      await run;
    },
    close,
  };
};
