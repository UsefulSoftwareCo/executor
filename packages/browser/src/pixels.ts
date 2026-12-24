import type { Page } from "playwright";
import type { CaptureExtension } from "./capture-extension.ts";
import type { interactive } from "./interactive.ts";
import { bounded } from "./live-profiles.ts";
import { captureTab, type TabCapture, type VideoChunk } from "./tab-capture.ts";

const quietMs = 240;
const stillMs = 1500;
const openMs = 8_000;

const pngWidth = (png: Buffer) => png.readUInt32BE(16);

export const videoBudget = (width: number, height: number) =>
  Math.min(20_000_000, Math.max(8_000_000, width * height * 5));

export function adaptiveRate(initial: number, change: (rate: number) => void) {
  let limit = initial;
  let rate = initial;
  let baseline = Infinity;
  let healthy = 0;
  const set = (target: number) => {
    const next = Math.round(Math.min(limit, Math.max(1_500_000, target)));
    if (next !== rate) {
      rate = next;
      change(rate);
    }
  };
  return {
    current: () => rate,
    resize(maximum: number) {
      const share = rate / limit;
      limit = maximum;
      set(limit * share);
    },
    sample(delay: number, congested: boolean, active: boolean) {
      baseline = Math.min(baseline, delay);
      if (congested || delay > baseline + 120) {
        healthy = 0;
        set(rate * 0.7);
      } else if (active && delay < baseline + 50) {
        if (++healthy >= 2) {
          healthy = 0;
          set(rate * 1.2);
        }
      } else healthy = 0;
    },
  };
}

export function tabPixels(
  page: Page,
  controller: ReturnType<typeof interactive>,
  extension: CaptureExtension | undefined,
  codecs: readonly string[],
  view: {
    readonly ready: () => boolean;
    readonly codec: (codec: string) => void;
    readonly video: (chunk: VideoChunk) => boolean;
    readonly still: (png: Buffer) => void;
    readonly sound: (pcm: string) => void;
  },
) {
  let capture: TabCapture | undefined;
  let stale = true;
  let starting = false;
  let failures = 0;
  let retryAt = 0;
  let held = false;
  let closed = false;
  let revision = 0;
  let nextStill = 0;
  let blurry = 0;
  let quiet: NodeJS.Timeout | undefined;
  let shown: Buffer | undefined;
  const size = () => ({
    width: Math.ceil(controller.width * controller.scale),
    height: Math.ceil(controller.height * controller.scale),
  });
  const budget = () => {
    const { width, height } = size();
    return videoBudget(width, height);
  };
  const rate = adaptiveRate(budget(), (next) => capture?.tune(next));

  const failed = () => {
    capture = undefined;
    stale = true;
    retryAt = Date.now() + Math.min(30_000, 500 * 2 ** failures++);
  };
  const start = async () => {
    if (!extension || starting || closed || Date.now() < retryAt) return;
    starting = true;
    try {
      while (!closed && stale) {
        stale = false;
        const previous = capture;
        capture = undefined;
        await previous?.close();
        const { width, height } = size();
        const opening = captureTab(page, extension, {
          ...(codecs.length && {
            video: {
              width: Math.min(3840, width),
              height: Math.min(2880, height),
              codecs,
              bitrate: rate.current(),
              chunk: video,
            },
          }),
          audio: view.sound,
        });
        try {
          const opened = await bounded(opening, openMs);
          if (closed) return void opened.close();
          capture = opened;
          failures = 0;
          if (opened.codec) view.codec(opened.codec);
          if (held) opened.hold(true);
          opened.keyframe();
          void opened.closed.then(() => {
            if (capture === opened) failed();
          });
        } catch {
          void opening.then((late) => late.close()).catch(() => undefined);
          failed();
          return;
        }
      }
    } finally {
      starting = false;
    }
  };

  const still = async () => {
    if (closed || held || !view.ready()) return;
    const at = revision;
    nextStill = Date.now() + stillMs;
    const png = await controller.still();
    if (!png) return;
    // external: Chromium can still draw at the previous pixel density for a moment.
    if (pngWidth(png) !== size().width && blurry++ < 5) return settle();
    blurry = 0;
    if (closed || held || at !== revision || !view.ready() || shown?.equals(png)) return;
    shown = png;
    view.still(png);
  };
  const settle = (soon = false) => {
    clearTimeout(quiet);
    quiet = setTimeout(
      () => void still().catch(() => undefined),
      soon ? 0 : Math.max(quietMs, nextStill - Date.now()),
    );
  };
  function video(chunk: VideoChunk) {
    if (closed) return true;
    revision++;
    shown = undefined;
    settle();
    return view.video(chunk);
  }
  const refresh = () => {
    void start();
    settle(true);
  };
  refresh();

  return {
    rate,
    resized() {
      revision++;
      shown = undefined;
      stale = true;
      rate.resize(budget());
      refresh();
    },
    hold(on: boolean) {
      held = on;
      capture?.hold(on);
      if (!on) settle();
    },
    everySecond() {
      void start();
      if (!capture?.codec) settle();
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(quiet);
      void capture?.close();
    },
  };
}
