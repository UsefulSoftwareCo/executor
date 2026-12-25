import { parseUrl } from "./url.ts";
import { Schema } from "effect";
import type { CDPSession, Page } from "playwright-core";
import { bounded } from "./live-profiles.ts";
import { pageKeys } from "./primitives.ts";
import { hasWindow } from "./browse.ts";
import { blockedNavigation } from "./runtime.ts";

// external: H.264 level 5.1 supports 4K, but a 3840 × 2880 frame exceeds its macroblock budget.
const maxScale = (width: number, height: number) =>
  Math.min(3840 / width, 2880 / height, Math.sqrt((3840 * 2160) / (width * height)));

export const viewport = (w: unknown, h: unknown) => {
  if (
    typeof w !== "number" ||
    typeof h !== "number" ||
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w < 1 ||
    h < 1
  )
    return { width: 1280, height: 800 };
  const scale = Math.min(1, maxScale(w, h));
  return {
    width: Math.max(240, Math.floor(w * scale)),
    height: Math.max(180, Math.floor(h * scale)),
  };
};
const density = (pixelRatio: unknown, width: number, height: number) =>
  typeof pixelRatio === "number" && Number.isFinite(pixelRatio)
    ? Math.max(1, Math.min(2, pixelRatio, maxScale(width, height)))
    : 1;
const Pixels = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16384 }));
const Display = Schema.Struct({ width: Pixels, height: Pixels });
const isDisplay = Schema.is(Display);
// external: The size Browse's own window adds around a page.
const frame = { width: 220, height: 40 };
export const maxInputs = 64;

const below = (limit: number) =>
  Schema.Finite.check(Schema.makeFilter((value) => value >= 0 && value < limit));
const X = below(3840);
const Y = below(2880);
const Delta = Schema.Finite.check(Schema.makeFilter((value) => Math.abs(value) <= 4000));
const Key = Schema.Literals([
  ...pageKeys,
  "ControlOrMeta+z",
  "ControlOrMeta+Shift+z",
  "Control+Backspace",
  "Meta+Backspace",
  "Shift+Home",
  "Shift+End",
]);
const Text = Schema.String.check(Schema.isPattern(/^(?:[^\p{Cc}\p{Cs}]|[\n\t]){1,512}$/u));
const Scroll = Schema.Struct({
  type: Schema.Literal("scroll"),
  x: X,
  y: Y,
  deltaX: Delta,
  deltaY: Delta,
});
export const isScroll = Schema.is(Scroll);
const Move = Schema.Struct({ type: Schema.Literal("move"), x: X, y: Y });
export const isMove = Schema.is(Move);
const HeldKey = Schema.Union([
  Schema.Literals([
    "Shift",
    "Enter",
    "Tab",
    "Escape",
    "Backspace",
    "Delete",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ]),
  Schema.String.check(Schema.isPattern(/^[ -~]$/u)),
]);
const Input = Schema.Union([
  Schema.Struct({ type: Schema.Literal("click"), x: X, y: Y }),
  Move,
  Schema.Struct({
    type: Schema.Literals(["press", "release"]),
    x: X,
    y: Y,
    clicks: Schema.Literals([1, 2, 3]),
  }),
  Schema.Struct({ type: Schema.Literals(["key-down", "key-up"]), key: HeldKey }),
  Scroll,
  Schema.Struct({ type: Schema.Literal("key"), key: Key }),
  Schema.Struct({ type: Schema.Literal("text"), text: Text }),
]);
const valid = Schema.is(Input);

// external: A blinking caret redraws the page twice a second, so its sharp picture would keep giving way to video.
const steadyCaret = async (cdp: CDPSession) => {
  const steady = async (frameId: string) => {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { styleSheetId } = await cdp.send("CSS.createStyleSheet", { frameId });
    const text = ":root { caret-animation: manual !important }";
    await cdp.send("CSS.setStyleSheetText", { styleSheetId, text });
    await cdp.send("CSS.disable");
    await cdp.send("DOM.disable");
  };
  let tail = Promise.resolve();
  const queue = (frameId: string) => {
    tail = tail.then(() => steady(frameId)).catch(() => undefined);
  };
  cdp.on("Page.frameNavigated", ({ frame }) => queue(frame.id));
  await cdp.send("Page.enable");
  const { frameTree } = await cdp.send("Page.getFrameTree");
  queue(frameTree.frame.id);
};

export const interactive = (
  page: Page,
  initial = viewport(undefined, undefined),
  { display, pixelRatio }: { display?: unknown; pixelRatio?: unknown } = {},
) => {
  const window = hasWindow(page);
  let { width, height } = initial;
  let session: CDPSession | undefined;
  let scale = density(pixelRatio, width, height);
  let tail: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let closed = false;
  let pressed = false;
  let pointer: { x: number; y: number } | undefined;
  const keysDown = new Set<string>();

  const drop = async () => {
    const live = session;
    session = undefined;
    await live?.detach().catch(() => undefined);
  };

  // external: Playwright otherwise reports a screen of exactly the page's size.
  const metrics = (deviceScaleFactor: number, size = { width, height }) => ({
    ...size,
    deviceScaleFactor,
    mobile: false,
    ...(isDisplay(display) && {
      screenWidth: Math.max(size.width, display.width),
      screenHeight: Math.max(size.height, display.height),
    }),
  });

  const resize = async (cdp: CDPSession, ratio: number, size = { width, height }) => {
    if (window) {
      const { windowId } = await cdp.send("Browser.getWindowForTarget");
      const bounds = {
        left: 0,
        top: 0,
        width: size.width + frame.width,
        height: size.height + frame.height,
      };
      await cdp.send("Browser.setWindowBounds", { windowId, bounds });
    }
    await cdp.send("Emulation.setDeviceMetricsOverride", metrics(ratio, size));
  };

  const start = async () => {
    await page.setViewportSize({ width, height });
    try {
      const cdp = await page.context().newCDPSession(page);
      session = cdp;
      await resize(cdp, scale);
      cdp.once("close", () => {
        if (session === cdp) void drop();
      });
      void steadyCaret(cdp).catch(() => undefined);
    } catch {
      await drop();
    }
    if (closed) await drop();
  };

  const ready = start();
  ready.catch(() => undefined);

  const point = ({ x, y }: { x: number; y: number }) => {
    pointer = { x, y };
    return page.mouse.move(x, y);
  };

  const act = async (event: typeof Input.Type) => {
    await ready;
    if (closed) return;
    if ("x" in event && (event.x >= width || event.y >= height)) {
      if (event.type !== "release") return;
      event = { ...event, x: Math.min(event.x, width - 1), y: Math.min(event.y, height - 1) };
    }
    if (event.type === "click") {
      pointer = event;
      return page.mouse.click(event.x, event.y);
    }
    if (event.type === "move") return point(event);
    if ("clicks" in event) {
      if (pointer?.x !== event.x || pointer.y !== event.y) await point(event);
      pressed = event.type === "press";
      return page.mouse[pressed ? "down" : "up"]({ clickCount: event.clicks });
    }
    if (event.type === "key-down") {
      keysDown.add(event.key);
      return page.keyboard.down(event.key);
    }
    if (event.type === "key-up") {
      keysDown.delete(event.key);
      return page.keyboard.up(event.key);
    }
    // external: Playwright types a newline as the Enter key, which sends a message in a chat.
    if (event.type === "text")
      return page.keyboard[/^[^\n\t]$/u.test(event.text) ? "type" : "insertText"](event.text);
    if (event.type === "scroll") {
      if (session)
        return session.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: event.x,
          y: event.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        });
      await point(event);
      return page.mouse.wheel(event.deltaX, event.deltaY);
    }
    if (event.type === "key") {
      // external: Chromium on Linux has no Cmd+Backspace binding, and Ctrl+Backspace deletes just one word.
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
  };

  const perform = (event: typeof Input.Type) =>
    bounded(act(event), 8000).catch((error: unknown) => {
      if (!closed) throw error;
    });

  // external: Playwright keeps a key or button down until it is released, even for the page's next viewer.
  const release = async () => {
    const releases = [...keysDown].map((key) => page.keyboard.up(key));
    if (pressed) releases.push(page.mouse.up());
    keysDown.clear();
    pressed = false;
    await bounded(Promise.all(releases), 1000).catch(() => undefined);
  };

  const onClose = () => void close();
  const close = async () => {
    page.off("close", onClose);
    closed = true;
    await drop();
    if (!page.isClosed()) await release();
  };
  page.once("close", onClose);

  return {
    ready,
    display,
    get scale() {
      return scale;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    relay(event: typeof Scroll.Type | typeof Move.Type) {
      if (closed || event.x >= width || event.y >= height) return undefined;
      if (event.type === "move" ? pressed : !session) return undefined;
      return perform(event);
    },
    async density(pixelRatio: unknown, size = { width, height }) {
      await ready;
      const ratio = density(pixelRatio, size.width, size.height);
      if (scale === ratio && width === size.width && height === size.height) return false;
      // external: CDP keeps input in CSS pixels while the compositor draws at display density.
      if (session) await resize(session, ratio, size);
      else await page.setViewportSize(size);
      width = size.width;
      height = size.height;
      scale = ratio;
      return true;
    },
    async still() {
      if (!session || closed) return;
      const { data } = await bounded(
        session.send("Page.captureScreenshot", { format: "png", fromSurface: true }),
        2000,
      );
      return Buffer.from(data, "base64");
    },
    blockedOrigin: () => blockedNavigation(page),
    followOrigin(callback: (origin: string) => void) {
      let last: string | undefined;
      const changed = (frame: import("playwright-core").Frame) => {
        if (frame !== page.mainFrame()) return;
        const url = parseUrl(frame.url());
        if (url?.protocol !== "https:" || url.origin === last) return;
        last = url.origin;
        callback(last);
      };
      page.on("framenavigated", changed);
      changed(page.mainFrame());
      return () => void page.off("framenavigated", changed);
    },
    input: async (event: unknown): Promise<void> => {
      if (!valid(event)) throw new Error("Invalid input");
      if (closed) return;
      if (queued >= maxInputs) throw new Error("Interactive tab unavailable");
      queued++;
      const run = tail
        .then(() => perform(event))
        .finally(() => {
          queued--;
        });
      tail = run.catch(() => undefined);
      await run;
    },
    release,
    close,
  };
};
