import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { EventEmitter } from "node:events";
import { expect, it } from "@effect/vitest";
import { onTestFinished, vi } from "vitest";
import type { Page } from "playwright";
import { interactive } from "../../packages/browser/src/interactive.ts";
import { pacer } from "../../packages/browser/src/peer.ts";
import { adaptiveRate, recentMinimum, tabPixels } from "../../packages/browser/src/pixels.ts";
import { liveStream, streamControls } from "../../packages/browser/src/stream.ts";
import {
  browserStream,
  maxText,
  textInputs,
  viewerAudio,
  viewerInputs,
  whenSettled,
} from "../../packages/ui/src/implementation/dashboard/browser-stream.ts";
import { packets } from "../../packages/ui/src/implementation/dashboard/browser-view.ts";

const size = { width: 300, height: 200 };

const pageDouble = () => {
  const calls: unknown[][] = [];
  const events = new EventEmitter();
  const record =
    (name: string) =>
    async (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const mouse = { move: record("move"), down: record("down"), up: record("up"), click: vi.fn() };
  let closed = false;
  const page = Object.assign(events, {
    mouse,
    keyboard: { type: record("type"), insertText: record("insert"), up: record("key-up") },
    setViewportSize: record("size"),
    isClosed: () => closed,
    context: () => ({ newCDPSession: () => Promise.reject(new Error("No CDP session")) }),
  });
  return {
    calls,
    click: mouse.click,
    close() {
      closed = true;
      events.emit("close");
    },
    controller: interactive(page as unknown as Page, size),
  };
};

it("drops pointer input outside the page but always lets go of a button", async () => {
  const { calls, controller } = pageDouble();
  await controller.ready;
  calls.length = 0;
  for (const type of ["move", "click"]) await controller.input({ type, x: 300, y: 10 });
  await controller.input({ type: "scroll", x: 10, y: 250, deltaX: 0, deltaY: 9 });
  await controller.input({ type: "press", x: 10, y: 200, clicks: 1 });
  expect(calls).toEqual([]);
  await controller.input({ type: "press", x: 10, y: 10, clicks: 1 });
  await controller.input({ type: "release", x: 900, y: 700, clicks: 1 });
  expect(calls.slice(-2)).toEqual([
    ["move", 299, 199],
    ["up", { clickCount: 1 }],
  ]);
  for (const event of [{ type: "eval" }, { type: "move", x: -1, y: 0 }])
    await expect(controller.input(event)).rejects.toThrow("Invalid input");
});

it("ignores input for a page that closes but reports an action that fails", async () => {
  const { click, close, controller } = pageDouble();
  const event = { type: "click", x: 1, y: 1 };
  click.mockRejectedValueOnce(new Error("Crashed"));
  await expect(controller.input(event)).rejects.toThrow("Crashed");
  click.mockImplementationOnce(async () => {
    close();
    throw new Error("Target closed");
  });
  await Promise.all([controller.input(event), controller.input(event)]);
  await controller.input(event);
  expect(click).toHaveBeenCalledTimes(2);
});

it("resizes without a CDP session and reports only real changes", async () => {
  const { calls, controller } = pageDouble();
  expect(await controller.density(1, size)).toBe(false);
  const larger = { width: 400, height: 250 };
  expect(await controller.density(1, larger)).toBe(true);
  expect(calls).toEqual([
    ["size", size],
    ["size", larger],
  ]);
  expect(controller).toMatchObject(larger);
  await controller.input({ type: "press", x: 350, y: 9, clicks: 1 });
  await controller.release();
  await controller.release();
  expect(calls.filter(([name]) => name === "up")).toHaveLength(1);
});

it("splits typed and pasted text into events the browser accepts", () => {
  const texts = (value: string) =>
    textInputs(value).events.map((event) => (event.type === "text" ? event.text : event));
  expect(texts("one\r\ntwo\rthree\n\tfour\0\u0007\ud800!")).toEqual(["one\ntwo\nthree\n\tfour!"]);
  expect(textInputs("\0")).toEqual({ events: [], cut: false });
  const faces = "😀".repeat(513);
  expect(texts(faces)).toEqual(["😀".repeat(512), "😀"]);
  expect(textInputs("a".repeat(maxText)).cut).toBe(false);
  const long = textInputs("a".repeat(maxText + 1));
  expect(long.cut).toBe(true);
  expect(long.events).toHaveLength(16);
});

it("enters text in order on both transports and never presses Enter for a newline", async () => {
  const text = "same ".repeat(512).slice(0, 1024) + "\n" + "é\n\t".repeat(400) + "z";
  for (const peer of [true, false]) {
    const { calls, click, controller } = pageDouble();
    await controller.ready;
    calls.length = 0;
    let failed = false;
    const channel = streamControls(
      () => true,
      controller.relay,
      controller.input,
      () => {
        failed = true;
      },
    );
    const send = viewerInputs(
      (event) => {
        if (peer) channel(event);
        return peer;
      },
      async (events) => {
        for (const event of events) await controller.input(event);
      },
    );
    for (const value of [text, "\n", "é", "\t", text]) textInputs(value).events.forEach(send);
    await new Promise<void>((entered) => {
      click.mockImplementationOnce(async () => entered());
      send({ type: "click", x: 1, y: 1 });
    });
    expect(calls.map(([, value]) => value).join("")).toBe(text + "\né\t" + text);
    expect(calls.filter(([name]) => name === "type")).toEqual([["type", "é"]]);
    expect(failed).toBe(false);
  }
});

const png = (width: number) => {
  const picture = Buffer.alloc(24);
  picture.writeUInt32BE(width, 16);
  return picture;
};

const controllerDouble = (
  still: () => Promise<ReturnType<typeof png>>,
  density = async () => true,
) => ({
  ...size,
  ready: Promise.resolve(),
  display: undefined,
  scale: 1,
  relay: () => undefined,
  density,
  still,
  blockedOrigin: () => "",
  followOrigin: () => () => undefined,
  input: async () => undefined,
  release: async () => undefined,
  close: async () => undefined,
});

it("sends the sharp picture later when the viewer is not ready or a capture fails", async () => {
  const answers = [false, true, true, false, true, true];
  const capture = vi.fn(async () => png(size.width));
  capture.mockRejectedValueOnce(new Error("Timed out"));
  const picture = await new Promise<Buffer>((still) => {
    const pixels = tabPixels({} as Page, controllerDouble(capture), undefined, [], {
      ready: () => answers.shift() ?? true,
      codec: () => undefined,
      video: () => true,
      still,
      sound: () => undefined,
    });
    onTestFinished(() => pixels.close());
  });
  expect(picture).toEqual(png(size.width));
  expect(answers).toEqual([]);
  expect(capture).toHaveBeenCalledTimes(3);
});

const samples = (first: number, count: number) => Buffer.alloc(count * 960, first);

it("plays sound at its own speed with a late timer", () => {
  let played = 0;
  let pushed = 0;
  const pace = pacer(() => played++);
  for (let now = 0; now < 60_000; now += 12) {
    for (; pushed * 20 <= now; pushed++) pace.push(samples(1, 2));
    pace.tick(now);
  }
  expect(pushed * 2 - played).toBeLessThan(4);
});

it("limits how much sound it catches up on and starts over after a gap", () => {
  const played: number[] = [];
  const pace = pacer((chunk) => played.push(chunk[0]!));
  const tick = (now: number) => {
    played.length = 0;
    pace.tick(now);
    return played.length;
  };
  pace.push(samples(1, 20));
  expect(tick(0)).toBe(1);
  expect(tick(5000)).toBe(11);
  expect(tick(5080)).toBe(8);
  expect(tick(5090)).toBe(0);
  pace.push(samples(1, 5));
  expect(tick(5150)).toBe(1);
  for (const value of [2, 3]) pace.push(samples(value, 15));
  tick(5150 + 100);
  expect(played).toEqual([...Array<number>(5).fill(2), ...Array<number>(5).fill(3)]);
});

it("forgets an old best delay after a while", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(100_000);
  onTestFinished(() => clock.mockRestore());
  const recent = recentMinimum();
  const rates: number[] = [];
  const rate = adaptiveRate(8_000_000, (next) => rates.push(next));
  expect(recent.value()).toBe(Infinity);
  const sample = (at: number, delay: number) => {
    clock.mockReturnValue(100_000 + at);
    recent.add(delay);
    rate.sample(delay, false, true);
    return recent.value();
  };
  expect(sample(0, 20)).toBe(20);
  expect(sample(14_000, 200)).toBe(20);
  expect(sample(16_000, 200)).toBe(20);
  const slowed = rates.length;
  expect(sample(31_000, 200)).toBe(200);
  expect(sample(32_000, 210)).toBe(200);
  expect(slowed).toBe(2);
  expect(rates.at(-1)).toBeGreaterThan(rates[1]!);
  expect(sample(200_000, 300)).toBe(300);
});

it("resizes at once for a lone change and once more when a drag ends", async () => {
  const lone = vi.fn(async () => undefined);
  whenSettled(lone, 20)();
  expect(lone).toHaveBeenCalledTimes(1);

  let runs = 0;
  let finish = () => {};
  await new Promise<void>((settled) => {
    const resize = whenSettled(() => {
      if (++runs === 2) settled();
      return new Promise((resolve) => {
        finish = resolve;
      });
    }, 20);
    for (let i = 0; i < 20; i++) resize();
    expect(runs).toBe(1);
    finish();
  });
  expect(runs).toBe(2);
  expect(lone).toHaveBeenCalledTimes(1);
});

it("announces a resize only when the page changes size", async () => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const messages: { width?: number; streamId?: string; probe?: number }[] = [];
  const read = packets((kind, data) => {
    if (kind === 0) messages.push(JSON.parse(Buffer.from(data).toString()));
  });
  vi.spyOn(response, "write").mockImplementation((chunk: Uint8Array) => {
    read(chunk);
    return true;
  });
  const density = vi.fn(async () => false);
  const stream = liveStream(response, {
    page: {} as Page,
    controller: controllerDouble(async () => png(size.width), density),
    extension: undefined,
    codecs: [],
    valid: () => true,
    input: async () => undefined,
    rtc: false,
    popup: false,
  });
  onTestFinished(() => stream.close());
  const { streamId } = messages[0]!;
  const announced = () => messages.filter(({ width }) => width).length;
  const answer = { streamId, ...size, pixelRatio: 1 };
  await stream.signal(answer);
  expect(announced()).toBe(1);
  density.mockResolvedValueOnce(true);
  await stream.signal(answer);
  expect(announced()).toBe(2);
});

it("keeps sound playing after the viewer reconnects", async () => {
  const contexts: { closed: boolean }[] = [];
  const started: number[] = [];
  class Context {
    state = "running";
    currentTime = 1;
    destination = {};
    closed = false;
    constructor() {
      contexts.push(this);
    }
    createBuffer = (_: number, length: number, rate: number) => ({
      duration: length / rate,
      getChannelData: () => new Float32Array(length),
    });
    createBufferSource = () => ({
      connect: () => undefined,
      start: (at: number) => void started.push(at),
    });
    close = async () => {
      this.closed = true;
    };
  }
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("AudioContext", Context);
  onTestFinished(() => void vi.unstubAllGlobals());
  const audio = viewerAudio();
  const data = Buffer.from(JSON.stringify({ audio: Buffer.alloc(2048, 1).toString("base64") }));
  const connect = (gesture: boolean) => {
    const player = browserStream({
      audio,
      sound: { srcObject: null } as HTMLAudioElement,
      canvas: { getContext: () => ({}) } as unknown as HTMLCanvasElement,
      displayed: () => undefined,
      signal: async () => undefined,
    });
    if (gesture) player.enableSound();
    const head = Buffer.alloc(5);
    head.writeUInt32BE(data.length, 1);
    return player.read(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(Buffer.concat([head, data])));
          controller.close();
        },
      }),
      new AbortController().signal,
    );
  };
  await connect(false);
  expect(started).toHaveLength(0);
  await connect(true);
  await connect(false);
  expect(started).toHaveLength(2);
  expect(started[1]).toBeGreaterThan(started[0]!);
  expect(contexts).toMatchObject([{ closed: false }]);
  audio.close();
  expect(contexts).toMatchObject([{ closed: true }]);
});
