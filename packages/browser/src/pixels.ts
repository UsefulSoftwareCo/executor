import type { Page } from "playwright";
import type { CaptureExtension } from "./capture-extension.ts";
import type { interactive } from "./interactive.ts";
import { bounded } from "./live-profiles.ts";
import { cropPng, pngSize } from "./png.ts";
import { cropAround, type Rect } from "./regions.ts";
import { captureTab, type TabCapture, type VideoChunk } from "./tab-capture.ts";

const quietMs = 240;
const stillMs = 1500;
const spareMs = 10_000;
const openMs = 8_000;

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
    readonly still: (place: readonly number[], png: Buffer) => void;
    readonly sound: (pcm: string) => void;
  },
) {
  let crop: Rect | undefined;
  let capture: TabCapture | undefined;
  let mode: "video" | "sound" | undefined;
  let stale = false;
  let starting = false;
  let failures = 0;
  let retryAt = 0;
  let held = false;
  let closed = false;
  let unused = 0;
  let revision = 0;
  let nextStill = 0;
  let blurry = 0;
  let quiet: NodeJS.Timeout | undefined;
  let shown: Buffer | undefined;
  const size = () => ({ width: controller.width, height: controller.height });
  const pixels = ({ width, height }: { width: number; height: number }) =>
    Math.ceil(width * controller.scale) * Math.ceil(height * controller.scale);
  const rate = adaptiveRate(videoBudget(1, 1), (next) => capture?.tune(next));
  const part = (rect: Rect): Rect => {
    const { width, height } = size();
    return {
      x: rect.x / width,
      y: rect.y / height,
      width: rect.width / width,
      height: rect.height / height,
    };
  };
  const paused = () => held || unused > 0;
  const wanted = () => (crop && codecs.length ? "video" : "sound");

  const failed = () => {
    capture = undefined;
    mode = undefined;
    retryAt = Date.now() + Math.min(30_000, 500 * 2 ** failures++);
  };
  const start = async () => {
    if (!extension || starting || closed || Date.now() < retryAt) return;
    starting = true;
    try {
      while (!closed && (stale || mode !== wanted())) {
        stale = false;
        mode = wanted();
        const previous = capture;
        capture = undefined;
        await previous?.close();
        const area = crop;
        const opening = captureTab(page, extension, {
          ...(mode === "video" &&
            area && {
              video: {
                width: Math.min(3840, Math.ceil(controller.width * controller.scale)),
                height: Math.min(2880, Math.ceil(controller.height * controller.scale)),
                crop: part(area),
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
          if (paused()) opened.hold(true);
          if (crop && crop !== area) opened.crop(part(crop));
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
    const area = crop;
    if (!area || closed || paused() || !view.ready()) return;
    const at = revision;
    nextStill = Date.now() + stillMs;
    const png = await controller.still();
    if (!png) return;
    const { width, height } = pngSize(png);
    // external: Chromium can still draw at the previous pixel density for a moment.
    if (width !== Math.ceil(controller.width * controller.scale) && blurry++ < 5) return settle();
    blurry = 0;
    const { x, y, width: across, height: down } = part(area);
    const [left, top] = [Math.floor(x * width), Math.floor(y * height)];
    const cut = {
      x: left,
      y: top,
      width: Math.min(width, Math.ceil((x + across) * width)) - left,
      height: Math.min(height, Math.ceil((y + down) * height)) - top,
    };
    const sharp = await cropPng(png, cut);
    if (closed || paused() || at !== revision || area !== crop || !view.ready()) return;
    if (shown?.equals(sharp)) return;
    shown = sharp;
    view.still([cut.x, cut.y, cut.width, cut.height, width, height], sharp);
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

  return {
    rate,
    regions(regions: readonly Rect[]) {
      const next = cropAround(regions, { x: 0, y: 0, ...size() }, crop);
      if (!next) {
        // external: Starting a tab capture interrupts the tab's sound.
        if (crop && !unused) {
          unused = Date.now();
          capture?.hold(true);
        }
        void start();
        return;
      }
      if (unused) {
        unused = 0;
        if (!held) capture?.hold(false);
      }
      const first = !crop;
      if (next !== crop) {
        crop = next;
        shown = undefined;
        rate.resize(videoBudget(1, pixels(next)));
        capture?.crop(part(next));
      }
      void start();
      settle(first);
    },
    resized() {
      revision++;
      crop = undefined;
      unused = 0;
      stale = true;
      void start();
    },
    hold(on: boolean) {
      held = on;
      capture?.hold(paused());
      if (!on && crop) settle();
    },
    everySecond() {
      if (unused && Date.now() - unused > spareMs) {
        unused = 0;
        crop = undefined;
      }
      void start();
      if (crop && !capture?.codec) settle();
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(quiet);
      void capture?.close();
    },
  };
}
