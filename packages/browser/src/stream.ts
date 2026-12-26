import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Page } from "playwright-core";
import type { CaptureExtension } from "./capture-extension.ts";
import { viewport, type interactive } from "./interactive.ts";
import { recentMinimum, tabPixels } from "./pixels.ts";

const maxPacket = 4 * 1024 * 1024;
const maxWaiting = 64 * 1024 * 1024;
const askMs = 200;

export const viewType = "application/vnd.executor.view";
const packets = { message: 0, key: 1, delta: 2, still: 3, more: 4 } as const;

export function liveStream(
  response: ServerResponse,
  {
    page,
    controller,
    extension,
    codecs,
    valid,
    popup,
  }: {
    readonly page: Page;
    readonly controller: ReturnType<typeof interactive>;
    readonly extension: CaptureExtension | undefined;
    readonly codecs: readonly string[];
    readonly valid: () => boolean;
    readonly popup: boolean;
  },
) {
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
  response.writeHead(200, {
    "content-type": viewType,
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
  const quickest = recentMinimum();
  let slowest = 0;
  let overloaded = false;
  let held = false;
  const waiting = () => (asked[0] ? performance.now() - asked[0].at : 0);
  const late = () => waiting() > (quickest.value() === Infinity ? 500 : quickest.value()) + 100;
  const ready = () => open() && !response.writableNeedDrain && !late();
  const hold = () => {
    if (held) return;
    held = true;
    pixels.hold(true);
  };
  const resume = () => {
    if (!held || !ready()) return;
    held = false;
    pixels.hold(false);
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
    if (open() && !response.writableNeedDrain) write({ audio: data });
  };
  let needsKey = true;
  const pixels = tabPixels(page, controller, extension, codecs, {
    ready,
    codec(codec) {
      needsKey = true;
      write({ codec });
    },
    video({ key, busy: behind, page: [width = 0, height = 0], data }) {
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
      const head = Buffer.alloc(4);
      head.writeUInt16BE(width);
      head.writeUInt16BE(height, 2);
      const sent = packet(key ? packets.key : packets.delta, Buffer.concat([head, data]));
      pace();
      return sent;
    },
    still(png) {
      packet(packets.still, png);
      pace();
    },
    sound,
  });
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
    pixels.close();
    response.end();
  }
  response.once("close", close);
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
          quickest.add(delay);
          slowest = Math.max(slowest, delay);
          overloaded ||= "overloaded" in answer && answer.overloaded === true;
          resume();
        } else if ("width" in answer && "height" in answer && "pixelRatio" in answer) {
          const size = viewport(answer.width, answer.height);
          if (!(await controller.density(answer.pixelRatio, size)) || closed || !valid()) return;
          announce();
          pixels.resized();
        }
      }
    },
  };
}
