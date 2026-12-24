import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Page } from "playwright";
import type { CaptureExtension } from "./capture-extension.ts";
import { drawPage } from "./drawing.ts";
import { viewport, isMove, isScroll, maxInputs, type interactive } from "./interactive.ts";
import { openPeer } from "./peer-client.ts";
import { tabPixels } from "./pixels.ts";
import type { TurnEndpoint } from "./turn.ts";

const maxPacket = 4 * 1024 * 1024;
const maxWaiting = 64 * 1024 * 1024;
const askMs = 50;
const maxMoves = maxInputs / 4;

const packets = { message: 0, key: 1, delta: 2, still: 3, more: 7 } as const;

export function liveStream(
  response: ServerResponse,
  {
    page,
    controller,
    extension,
    codecs,
    valid,
    input,
    rtc,
    popup,
  }: {
    readonly page: Page;
    readonly controller: ReturnType<typeof interactive>;
    readonly extension: CaptureExtension | undefined;
    readonly codecs: readonly string[];
    readonly valid: () => boolean;
    readonly input: (event: unknown) => Promise<unknown>;
    readonly rtc: boolean | TurnEndpoint;
    readonly popup: boolean;
  },
) {
  let peer: ReturnType<typeof openPeer> | undefined;
  let drawing: Awaited<ReturnType<typeof drawPage>> | undefined;
  let closed = false;
  let deadline = Date.now() + 25000;
  const open = () => !closed && !response.destroyed && !response.writableEnded && valid();
  const packet = (kind: number, data: Uint8Array) => {
    if (!open() || !data.length) return false;
    for (let at = 0; at < data.length; at += maxPacket) {
      const slice = data.subarray(at, at + maxPacket);
      const head = Buffer.alloc(5);
      head[0] = at + maxPacket < data.length ? packets.more : kind;
      head.writeUInt32BE(slice.length, 1);
      response.write(Buffer.concat([head, slice]));
    }
    return true;
  };
  const write = (value: object) => packet(packets.message, Buffer.from(JSON.stringify(value)));
  const placed = (place: readonly number[], data: Uint8Array) => {
    const head = Buffer.alloc(12);
    place.forEach((value, i) => head.writeUInt16BE(value, 2 * i));
    return Buffer.concat([head, data]);
  };
  response.writeHead(200, {
    "content-type": "application/vnd.executor.view",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  const streamId = randomUUID();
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
  const ready = () => open() && !response.writableNeedDrain && !late();
  const hold = () => {
    if (held) return;
    held = true;
    pixels.hold(true);
  };
  const resume = () => {
    if (!ready()) return;
    if (held) {
      held = false;
      pixels.hold(false);
    }
    drawing?.resume();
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
  const announce = () =>
    write({ width: controller.width, height: controller.height, streamId, popup });
  announce();
  const unfollow = controller.followOrigin((origin) => {
    write({ origin });
  });
  const sound = (data: string) => {
    if (open() && !peer?.sound(data) && !response.writableNeedDrain) write({ audio: data });
  };
  let needsKey = true;
  const pixels = tabPixels(page, controller, extension, codecs, {
    ready,
    codec(codec) {
      needsKey = true;
      write({ codec });
    },
    video({ key, busy: behind, place, data }) {
      if (!open()) return true;
      frames++;
      if (behind) busy++;
      if (response.writableNeedDrain) {
        congestion = true;
        hold();
      }
      if (needsKey && !key) return false;
      needsKey = false;
      if (response.writableLength > maxWaiting) {
        close();
        return true;
      }
      const sent = packet(key ? packets.key : packets.delta, placed(place, data));
      pace();
      return sent;
    },
    still(place, png) {
      packet(packets.still, placed(place, png));
      pace();
    },
    sound,
  });
  void drawPage(page, {
    size: () => ({ width: controller.width, height: controller.height }),
    ready,
    send(kind, data) {
      packet(kind, data);
      pace();
    },
    regions: pixels.regions,
    failed: () => close(),
  }).then((opened) => {
    if (closed) return opened.close();
    drawing = opened;
    opened.change();
  }, close);
  let reported: string | undefined;
  const reportBlocked = () => {
    const blockedOrigin = controller.blockedOrigin();
    if (blockedOrigin !== reported && write({ blockedOrigin })) reported = blockedOrigin;
  };
  reportBlocked();
  response.on("drain", resume);
  const timer = setInterval(() => {
    if (!valid() || Date.now() > deadline || response.destroyed) return close();
    reportBlocked();
    const delay = late() ? Math.max(slowest, waiting()) : slowest;
    if (delay) {
      pixels.rate.sample(delay, congestion || overloaded || busy > frames / 5, frames >= 5);
      slowest = frames = busy = 0;
      congestion = overloaded = false;
    }
    // external: a lost answer would otherwise leave the stream paused.
    if (waiting() > 1800) write({ probe, streamId });
    else if (!asked.length) write({ ping: true });
    pixels.everySecond();
  }, 1000);
  function close() {
    if (closed) return;
    closed = true;
    unfollow();
    clearInterval(timer);
    response.off("drain", resume);
    drawing?.close();
    pixels.close();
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
        } else if ("width" in answer && "height" in answer && "pixelRatio" in answer) {
          await controller.density(answer.pixelRatio, viewport(answer.width, answer.height));
          if (closed || !valid()) return;
          announce();
          pixels.resized();
          drawing?.change();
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
