import type { TabCapture, VideoChunk } from "./tab-capture.ts";
import type { ServerResponse } from "node:http";
import { encoder } from "./encoder-client.ts";
import { randomUUID } from "node:crypto";
import { viewport, isScroll, type interactive } from "./interactive.ts";
import type { tabAudio } from "./audio.ts";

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

export function liveStream(
  response: ServerResponse,
  controller: ReturnType<typeof interactive>,
  audio: Awaited<ReturnType<typeof tabAudio>>,
  valid: () => boolean,
  input: (event: unknown) => Promise<unknown>,
  rtc: boolean | import("./turn.ts").TurnEndpoint,
  capture?: TabCapture,
  lossless = false,
  initialRate?: number,
) {
  const direct = rtc === true || !!capture;
  let peer: ReturnType<typeof encoder> | undefined;
  let closed = false;
  let last = 0;
  let deadline = Date.now() + 25000;
  let latest: string | undefined;
  let lastImage = 0;
  let deferred: NodeJS.Timeout | undefined;
  const packet = (kind: number, data: Uint8Array) => {
    if (
      closed ||
      response.destroyed ||
      response.writableEnded ||
      response.writableNeedDrain ||
      !valid() ||
      !data.length ||
      data.length > 4 * 1024 * 1024
    )
      return false;
    const buffer = Buffer.allocUnsafe(5 + data.length);
    buffer[0] = kind;
    buffer.writeUInt32BE(data.length, 1);
    buffer.set(data, 5);
    response.write(buffer);
    return true;
  };
  const write = (value: object) => {
    if (capture) return packet(0, Buffer.from(JSON.stringify(value)));
    if (closed || response.destroyed || response.writableEnded || !valid()) return false;
    if (response.writableNeedDrain) return false;
    response.write(JSON.stringify(value) + "\n");
    return true;
  };
  response.writeHead(200, {
    "content-type": capture ? "application/vnd.executor.video" : "application/x-ndjson",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  const streamId = capture && initialRate ? randomUUID() : undefined;
  const rate = capture && initialRate ? adaptiveRate(initialRate, capture.tune) : undefined;
  let frames = 0;
  let busy = 0;
  let congestion = false;
  let probe = 0;
  let outstanding = 0;
  let sentAt = 0;
  let layout = false;
  const announce = () => write({ width: controller.width, height: controller.height, streamId });
  write({ width: controller.width, height: controller.height, codec: capture?.codec, streamId });
  const unfollow = controller.followOrigin((origin) => {
    if (!write({ origin })) response.destroy();
  });
  const flush = () => {
    if (!latest || closed || !valid()) return;
    const delay = (direct ? 16 : 33) - (Date.now() - lastImage);
    if (delay > 0) {
      deferred ??= setTimeout(() => {
        deferred = undefined;
        flush();
      }, delay);
      return;
    }
    if (write({ image: latest })) {
      lastImage = Date.now();
      latest = undefined;
    }
  };
  const frame = (image: string) => {
    if (closed || !valid() || image.length > 2 * 1024 * 1024) return;
    last = Date.now();
    if (peer?.frame(image)) {
      latest = undefined;
      return;
    }
    latest = image;
    flush();
  };
  let idle: NodeJS.Timeout | undefined;
  let revision = 0;
  let nextStill = 0;
  const settle = () => {
    const at = ++revision;
    clearTimeout(idle);
    idle = setTimeout(
      async () => {
        if (closed || !valid() || response.writableNeedDrain) return;
        nextStill = Date.now() + 1500;
        const image = await controller.still().catch(() => undefined);
        // external: captureScreenshot itself can submit one more compositor frame.
        if (image && revision <= at + 1 && !blocked) {
          clearTimeout(idle);
          packet(3, image);
        }
      },
      Math.max(240, nextStill - Date.now()),
    );
  };
  let blocked = false;
  let needsKey = true;
  const drain = () => {
    if (blocked) {
      blocked = false;
      capture?.keyframe();
    }
    if (layout) layout = !announce();
    flush();
  };
  response.on("drain", drain);
  const sound = (data: string) => {
    if (!closed && valid() && !peer?.sound(data)) write({ audio: data });
  };
  const unsubscribe = capture ? undefined : controller.subscribe(frame);
  if (capture) {
    // external: tab capture can wait several seconds for a static page to repaint.
    void controller.preview().then(
      (image) => {
        if (needsKey && !blocked && image.length <= 2 * 1024 * 1024) write({ image });
      },
      () => undefined,
    );
    capture.keyframe();
    void capture.closed.then(close, close);
  } else audio(sound);
  let reported: string | undefined;
  const reportBlocked = () => {
    const blockedOrigin = controller.blockedOrigin();
    if (blockedOrigin !== reported && write({ blockedOrigin })) reported = blockedOrigin;
  };
  reportBlocked();
  const timer = setInterval(() => {
    if (!valid() || Date.now() > deadline || response.destroyed) return close();
    reportBlocked();
    if (rate && (frames || outstanding)) {
      const now = performance.now();
      if (outstanding && now - sentAt > 1800) {
        rate.sample(now - sentAt, true, false);
        outstanding = 0;
      }
      if (!outstanding && write({ probe: ++probe, streamId })) {
        sentAt = now;
        outstanding = probe;
      }
    } else write({ ping: true });
    if (!capture && Date.now() - last > 950)
      void controller.frame().then((result) => frame(result.image), close);
  }, 1000);
  function close() {
    if (closed) return;
    closed = true;
    unfollow();
    clearInterval(timer);
    clearTimeout(deferred);
    clearTimeout(idle);
    response.off("drain", drain);
    unsubscribe?.();
    void capture?.close();
    audio();
    peer?.close();
    response.end();
  }
  response.once("close", close);
  const control = streamControls(() => !closed && valid(), controller.wheel, input, close);
  if (rtc) {
    try {
      peer = encoder(control, write, typeof rtc === "object" ? rtc : undefined, direct);
    } catch {
      write({ fallback: true });
    }
  }
  return {
    close,
    sound,
    video(chunk: VideoChunk) {
      if (closed || !valid()) return true;
      frames++;
      if (chunk.busy) busy++;
      if (lossless) settle();
      if (response.writableNeedDrain) {
        congestion = true;
        blocked = true;
        needsKey = true;
      }
      if (blocked || (needsKey && !chunk.key)) return true;
      needsKey = false;
      if (chunk.data.length > 4 * 1024 * 1024) {
        close();
        return true;
      }
      return packet(chunk.key ? 1 : 2, chunk.data);
    },
    async signal(answer: unknown) {
      if (closed || !valid()) throw new Error("Stream ended");
      deadline = Date.now() + 25000;
      if (
        rate &&
        streamId &&
        typeof answer === "object" &&
        answer &&
        "streamId" in answer &&
        answer.streamId === streamId
      ) {
        if ("probe" in answer && outstanding && answer.probe === outstanding) {
          rate.sample(
            performance.now() - sentAt,
            congestion ||
              busy > frames / 5 ||
              ("overloaded" in answer && answer.overloaded === true),
            frames >= 5,
          );
          outstanding = 0;
          frames = 0;
          busy = 0;
          congestion = false;
        } else if ("width" in answer && "height" in answer && "pixelRatio" in answer) {
          const size = viewport(answer.width, answer.height, true);
          const pixels = await controller.density(answer.pixelRatio, size);
          if (closed || !valid()) return;
          await capture?.resize(pixels.width, pixels.height);
          rate.resize(videoBudget(pixels.width, pixels.height));
          revision++;
          clearTimeout(idle);
          layout = !announce();
          if (lossless) settle();
        }
        return;
      }
      if (answer === false) {
        peer?.close();
        peer = undefined;
      }
      if (typeof answer === "string" && peer) peer.answer(answer);
    },
  };
}

export function streamControls(
  valid: () => boolean,
  wheelInput: ReturnType<typeof interactive>["wheel"],
  input: (event: unknown) => Promise<unknown>,
  close: () => void,
) {
  const pending: unknown[] = [];
  let inflight = 0;
  let exclusive = false;
  const dispatch = () => {
    while (pending.length && valid() && !exclusive && inflight < 3) {
      const event = pending[0];
      const wheel = isScroll(event) ? wheelInput(event) : undefined;
      if (!wheel && inflight) return;
      pending.shift();
      exclusive = !wheel;
      inflight++;
      void (wheel ?? input(event)).then(() => {
        inflight--;
        exclusive = false;
        dispatch();
      }, close);
    }
  };
  return (event: unknown) => {
    if (!valid()) return close();
    const previous = pending.at(-1);
    if (
      isScroll(event) &&
      isScroll(previous) &&
      previous.x === event.x &&
      previous.y === event.y &&
      previous.deltaX * event.deltaX >= 0 &&
      previous.deltaY * event.deltaY >= 0
    ) {
      const deltaX = previous.deltaX + event.deltaX;
      const deltaY = previous.deltaY + event.deltaY;
      if (Math.abs(deltaX) <= 4000 && Math.abs(deltaY) <= 4000) {
        pending[pending.length - 1] = { ...event, deltaX, deltaY };
        return;
      }
    }
    if (pending.length + inflight >= 32) return close();
    pending.push(event);
    dispatch();
  };
}
