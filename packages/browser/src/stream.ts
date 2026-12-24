import type { TabCapture, VideoChunk } from "./tab-capture.ts";
import type { ServerResponse } from "node:http";
import { openPeer } from "./peer-client.ts";
import { randomUUID } from "node:crypto";
import { viewport, isMove, isScroll, maxInputs, type interactive } from "./interactive.ts";

const maxPacket = 4 * 1024 * 1024;
const askMs = 50;
const maxMoves = maxInputs / 4;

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
  valid: () => boolean,
  input: (event: unknown) => Promise<unknown>,
  rtc: boolean | import("./turn.ts").TurnEndpoint,
  video?: { capture: TabCapture; rate: number },
  popup = false,
) {
  const capture = video?.capture;
  const frameMs = rtc === true ? 16 : 33;
  let peer: ReturnType<typeof openPeer> | undefined;
  let closed = false;
  let last = 0;
  let deadline = Date.now() + 25000;
  let latest: string | undefined;
  let lastImage = 0;
  let deferred: NodeJS.Timeout | undefined;
  const open = () => !closed && !response.destroyed && !response.writableEnded && valid();
  const packet = (kind: number, data: Uint8Array) => {
    if (!open() || !data.length || data.length > maxPacket) return false;
    const buffer = Buffer.allocUnsafe(5 + data.length);
    buffer[0] = kind;
    buffer.writeUInt32BE(data.length, 1);
    buffer.set(data, 5);
    response.write(buffer);
    return true;
  };
  const write = (value: object) => {
    if (capture) return packet(0, Buffer.from(JSON.stringify(value)));
    if (!open()) return false;
    response.write(JSON.stringify(value) + "\n");
    return true;
  };
  response.writeHead(200, {
    "content-type": capture ? "application/vnd.executor.video" : "application/x-ndjson",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  const streamId = randomUUID();
  const rate = video && adaptiveRate(video.rate, video.capture.tune);
  let frames = 0;
  let busy = 0;
  let congestion = false;
  let probe = 0;
  let askedAt = 0;
  const asked: { probe: number; at: number }[] = [];
  let quickest = Infinity;
  let slowest = 0;
  let overloaded = false;
  let held = false;
  const waiting = () => (asked[0] ? performance.now() - asked[0].at : 0);
  const late = () => waiting() > (quickest === Infinity ? 500 : quickest) + 100;
  const hold = () => {
    if (held) return;
    held = true;
    capture?.hold(true);
  };
  const resume = () => {
    if (held && !response.writableNeedDrain && !late()) {
      held = false;
      capture?.hold(false);
    }
    flush();
  };
  // external: sockets and proxies buffer frames out of sight, so only the viewer's answer shows how far behind it is.
  const pace = () => {
    const at = performance.now();
    if (at - askedAt >= askMs) {
      askedAt = at;
      asked.push({ probe: ++probe, at });
      write({ probe, streamId });
    }
    if (late()) hold();
  };
  const announce = () => write({ width: controller.width, height: controller.height, streamId });
  write({
    width: controller.width,
    height: controller.height,
    codec: capture?.codec,
    streamId,
    popup,
  });
  const unfollow = controller.followOrigin((origin) => {
    write({ origin });
  });
  const flush = () => {
    if (!latest || !open() || response.writableNeedDrain || late()) return;
    const delay = frameMs - (Date.now() - lastImage);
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
      pace();
    }
  };
  const frame = (image: string) => {
    if (closed || !valid() || image.length > 2 * 1024 * 1024) return;
    last = Date.now();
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
        if (!open() || response.writableNeedDrain || held) return;
        nextStill = Date.now() + 1500;
        const image = await controller.still().catch(() => undefined);
        // external: captureScreenshot itself can submit one more compositor frame.
        if (image && revision <= at + 1 && !held && !response.writableNeedDrain) {
          clearTimeout(idle);
          packet(3, image);
        }
      },
      Math.max(240, nextStill - Date.now()),
    );
  };
  let needsKey = true;
  response.on("drain", resume);
  const sound = (data: string) => {
    if (open() && !peer?.sound(data) && !response.writableNeedDrain) write({ audio: data });
  };
  const unsubscribe = capture ? undefined : controller.subscribe(frame);
  if (capture) {
    // external: tab capture can wait several seconds for a static page to repaint.
    void controller.preview().then(
      (image) => {
        if (needsKey && image.length <= 2 * 1024 * 1024) write({ image });
      },
      () => undefined,
    );
    capture.keyframe();
    void capture.closed.then(close, close);
  }
  let reported: string | undefined;
  const reportBlocked = () => {
    const blockedOrigin = controller.blockedOrigin();
    if (blockedOrigin !== reported && write({ blockedOrigin })) reported = blockedOrigin;
  };
  reportBlocked();
  const timer = setInterval(() => {
    if (!valid() || Date.now() > deadline || response.destroyed) return close();
    reportBlocked();
    const delay = late() ? Math.max(slowest, waiting()) : slowest;
    if (delay) {
      rate?.sample(delay, congestion || overloaded || busy > frames / 5, frames >= 5);
      slowest = frames = busy = 0;
      congestion = overloaded = false;
    }
    // external: a lost answer would otherwise leave the encoder paused.
    if (waiting() > 1800) write({ probe, streamId });
    else if (!asked.length) write({ ping: true });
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
    response.off("drain", resume);
    unsubscribe?.();
    void capture?.close();
    peer?.close();
    response.end();
  }
  response.once("close", close);
  const control = streamControls(() => !closed && valid(), controller.relay, input, close);
  if (rtc) {
    try {
      peer = openPeer(control, write, typeof rtc === "object" ? rtc : undefined);
    } catch {
      write({ fallback: true });
    }
  }
  return {
    close,
    switched() {
      write({ switched: true });
      close();
    },
    sound,
    video(chunk: VideoChunk) {
      if (closed || !valid()) return true;
      frames++;
      if (chunk.busy) busy++;
      settle();
      if (response.writableNeedDrain) {
        congestion = true;
        hold();
      }
      if (needsKey && !chunk.key) return true;
      needsKey = false;
      if (chunk.data.length > maxPacket || response.writableLength > 2 * maxPacket) {
        close();
        return true;
      }
      const sent = packet(chunk.key ? 1 : 2, chunk.data);
      pace();
      return sent;
    },
    async signal(answer: unknown) {
      if (closed || !valid()) throw new Error("Stream ended");
      deadline = Date.now() + 25000;
      if (
        typeof answer === "object" &&
        answer &&
        "streamId" in answer &&
        answer.streamId === streamId
      ) {
        if ("probe" in answer) {
          const index = asked.findIndex((entry) => entry.probe === answer.probe);
          const found = asked.splice(0, index + 1).at(-1);
          if (!found) return;
          const delay = performance.now() - found.at;
          quickest = Math.min(quickest, delay);
          slowest = Math.max(slowest, delay);
          overloaded ||= "overloaded" in answer && answer.overloaded === true;
          resume();
        } else if (rate && "width" in answer && "height" in answer && "pixelRatio" in answer) {
          const size = viewport(answer.width, answer.height, true);
          const pixels = await controller.density(answer.pixelRatio, size);
          if (closed || !valid()) return;
          await capture?.resize(pixels.width, pixels.height);
          rate.resize(videoBudget(pixels.width, pixels.height));
          revision++;
          clearTimeout(idle);
          announce();
          settle();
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
  relay: ReturnType<typeof interactive>["relay"],
  input: (event: unknown) => Promise<unknown>,
  close: () => void,
) {
  const pending: unknown[] = [];
  let inflight = 0;
  let exclusive = false;
  const dispatch = () => {
    while (pending.length && valid() && !exclusive) {
      const event = pending[0];
      if (inflight >= (isMove(event) ? maxMoves : 3)) return;
      const relayed = isScroll(event) || isMove(event) ? relay(event) : undefined;
      if (!relayed && inflight) return;
      pending.shift();
      exclusive = !relayed;
      inflight++;
      void (relayed ?? input(event)).then(() => {
        inflight--;
        exclusive = false;
        dispatch();
      }, close);
    }
  };
  return (event: unknown) => {
    if (!valid()) return close();
    const previous = pending.at(-1);
    if (isMove(event) && pending.length >= maxMoves) {
      const oldest = pending.findIndex(isMove);
      if (oldest >= 0) pending.splice(oldest, 1);
    }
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
    if (pending.length + inflight >= maxInputs) return close();
    pending.push(event);
    dispatch();
  };
}
