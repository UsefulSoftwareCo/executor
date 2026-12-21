import type { ServerResponse } from "node:http";
import { encoder } from "./encoder-client.ts";
import { isScroll, type interactive } from "./interactive.ts";
import type { tabAudio } from "./audio.ts";

export function liveStream(
  response: ServerResponse,
  controller: ReturnType<typeof interactive>,
  audio: Awaited<ReturnType<typeof tabAudio>>,
  valid: () => boolean,
  input: (event: unknown) => Promise<unknown>,
  rtc: boolean | import("./turn.ts").TurnEndpoint,
) {
  const direct = rtc === true;
  let peer: ReturnType<typeof encoder> | undefined;
  let closed = false;
  let last = 0;
  let deadline = Date.now() + 25000;
  let latest: string | undefined;
  let lastImage = 0;
  let deferred: NodeJS.Timeout | undefined;
  const write = (value: object) => {
    if (closed || response.destroyed || response.writableEnded || !valid()) return false;
    if (response.writableNeedDrain) return false;
    response.write(JSON.stringify(value) + "\n");
    return true;
  };
  response.writeHead(200, {
    "content-type": "application/x-ndjson",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  write({ width: controller.width, height: controller.height });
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
  response.on("drain", flush);
  const unsubscribe = controller.subscribe(frame);
  audio((data) => {
    if (!closed && valid() && !peer?.sound(data)) write({ audio: data });
  });
  const timer = setInterval(() => {
    if (!valid() || Date.now() > deadline || response.destroyed) return close();
    write({ ping: true });
    if (Date.now() - last > 950)
      void controller.frame().then((result) => frame(result.image), close);
  }, 1000);
  function close() {
    if (closed) return;
    closed = true;
    unfollow();
    clearInterval(timer);
    clearTimeout(deferred);
    response.off("drain", flush);
    unsubscribe();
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
    signal(answer: unknown) {
      if (closed || !valid()) throw new Error("Stream ended");
      deadline = Date.now() + 25000;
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
