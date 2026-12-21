import { randomBytes } from "node:crypto";
import { Schema } from "effect";
import type { CDPSession, Page } from "playwright";
import { capturePage, type CaptureExtension, type CaptureStart } from "./capture-extension.ts";

export interface VideoChunk {
  readonly key: boolean;
  readonly busy: boolean;
  readonly timestamp: number;
  readonly data: Uint8Array;
  readonly config?: {
    readonly codec: string;
    readonly codedWidth: number;
    readonly codedHeight: number;
  };
}

export interface TabCaptureOptions {
  readonly width: number;
  readonly height: number;
  readonly codecs: readonly string[];
  readonly frameRate?: number;
  readonly bitrate?: number;
  readonly video: (chunk: VideoChunk) => boolean;
  readonly audio?: (pcm: string) => void;
}

export interface TabCapture {
  readonly codec: string;
  keyframe(): void;
  tune(rate: number): void;
  resize(width: number, height: number): Promise<void>;
  close(): Promise<void>;
  readonly closed: Promise<void>;
}

const Config = Schema.Struct({
  codec: Schema.String,
  codedWidth: Schema.Number,
  codedHeight: Schema.Number,
});
const Message = Schema.Union([
  Schema.Struct({
    seq: Schema.Number,
    busy: Schema.Boolean,
    key: Schema.Boolean,
    timestamp: Schema.Number,
    data: Schema.String,
    config: Schema.optionalKey(Config),
  }),
  Schema.Struct({ pcm: Schema.String }),
  Schema.Struct({ end: Schema.Boolean }),
]);
const decodeMessage = Schema.decodeUnknownSync(Schema.fromJsonString(Message));
const Envelope = Schema.Struct({
  id: Schema.optionalKey(Schema.Number),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Unknown),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});
const decodeEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(Envelope));
const Binding = Schema.Struct({ name: Schema.String, payload: Schema.String });
const Evaluated = Schema.Struct({
  result: Schema.Struct({ value: Schema.optionalKey(Schema.Unknown) }),
  exceptionDetails: Schema.optionalKey(Schema.Unknown),
});
const Started = Schema.Struct({ codec: Schema.String });
const Targets = Schema.Struct({
  targetInfos: Schema.Array(
    Schema.Struct({ targetId: Schema.String, type: Schema.String, url: Schema.String }),
  ),
});

const codecPattern = /^(?:vp8|avc1\.42[0-9A-Fa-f]{4})$/u;
const pcmPattern = /^[a-zA-Z0-9+/]{2731}=$/u;
const ackWindow = 4;

const integer = (value: number, min: number, max: number) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

const attach = async (browser: CDPSession, targetId: string, detached: () => void) => {
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: false });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const bindings = new Map<string, (payload: string) => void>();
  let next = 0;
  let open = true;
  const finish = () => {
    if (!open) return;
    open = false;
    browser.off("Target.receivedMessageFromTarget", receive);
    browser.off("Target.detachedFromTarget", detach);
    for (const waiter of pending.values()) waiter.reject(new Error("Capture page detached"));
    pending.clear();
    detached();
  };
  const receive = (event: { sessionId?: string; message: string }) => {
    if (event.sessionId !== sessionId) return;
    try {
      const message = decodeEnvelope(event.message);
      if (message.id !== undefined) {
        const waiter = pending.get(message.id);
        pending.delete(message.id);
        if (message.error !== undefined) waiter?.reject(new Error("Capture command failed"));
        else waiter?.resolve(message.result);
        return;
      }
      if (message.method !== "Runtime.bindingCalled") return;
      const call = Schema.decodeUnknownSync(Binding)(message.params);
      bindings.get(call.name)?.(call.payload);
    } catch {
      finish();
    }
  };
  const detach = (event: { sessionId?: string }) => {
    if (event.sessionId === sessionId) finish();
  };
  browser.on("Target.receivedMessageFromTarget", receive);
  browser.on("Target.detachedFromTarget", detach);
  const send = (method: string, params: object) => {
    if (!open) return Promise.reject(new Error("Capture page detached"));
    const id = ++next;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      browser
        .send("Target.sendMessageToTarget", {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch(() => finish());
    });
  };
  const evaluate = async (expression: string) => {
    const evaluated = Schema.decodeUnknownSync(Evaluated)(
      await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
    );
    if (evaluated.exceptionDetails !== undefined) throw new Error("Capture script failed");
    return evaluated.result.value;
  };
  return {
    evaluate,
    async bind(name: string, listener: (payload: string) => void) {
      bindings.set(name, listener);
      await send("Runtime.addBinding", { name });
    },
    async close() {
      if (!open) return;
      await browser.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      finish();
    },
  };
};

const capturePageTarget = async (browser: CDPSession, extension: CaptureExtension) => {
  const origin = "chrome-extension://" + extension.id + "/";
  let nudged = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    const { targetInfos } = Schema.decodeUnknownSync(Targets)(
      await browser.send("Target.getTargets"),
    );
    const ready = targetInfos.find((t) => t.url === origin + capturePage);
    if (ready) return ready.targetId;
    const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith(origin));
    if (worker && !nudged) {
      nudged = true;
      const session = await attach(browser, worker.targetId, () => undefined);
      await session.evaluate("executorEnsure()").catch(() => undefined);
      await session.close();
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
};

export const captureTab = async (
  page: Page,
  extension: CaptureExtension,
  options: TabCaptureOptions,
): Promise<TabCapture> => {
  const frameRate = options.frameRate ?? 60;
  const bitrate = options.bitrate ?? 3_000_000;
  const codecs = [...options.codecs];
  if (
    !integer(options.width, 1, 3840) ||
    !integer(options.height, 1, 2880) ||
    !integer(frameRate, 1, 60) ||
    !integer(bitrate, 100_000, 20_000_000) ||
    !codecs.length ||
    codecs.length > 8 ||
    !codecs.every((codec) => codecPattern.test(codec))
  )
    throw new Error("Invalid capture options");
  const browser = page.context().browser();
  if (!browser) throw new Error("Missing browser");
  const probe = await page.context().newCDPSession(page);
  const { targetInfo } = await probe.send("Target.getTargetInfo").finally(() => probe.detach());
  const cdp = await browser.newBrowserCDPSession();
  const key = "executorCaptureSink_" + randomBytes(16).toString("hex");
  let closing: Promise<void> | undefined;
  let settle = () => {};
  const closed = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let session: Awaited<ReturnType<typeof attach>> | undefined;
  const close = () =>
    (closing ??= (async () => {
      page.off("close", onPageClose);
      await session
        ?.evaluate("executorCapture.stop(" + JSON.stringify(key) + ")")
        .catch(() => undefined);
      await session?.close();
      await cdp.detach().catch(() => undefined);
      settle();
    })());
  const onPageClose = () => void close();
  page.once("close", onPageClose);
  try {
    const target = await capturePageTarget(cdp, extension);
    if (!target) throw new Error("Capture page unavailable");
    session = await attach(cdp, target, () => void close());
    const live = session;
    let waitingKey = false;
    let resend = false;
    let config: VideoChunk["config"];
    let nextSound = 0;
    const keyframe = () => {
      if (!closing)
        void live.evaluate("executorCapture.keyframe(" + JSON.stringify(key) + ")").catch(close);
    };
    await live.bind(key, (payload) => {
      if (closing) return;
      const message = decodeMessage(payload);
      if ("end" in message) return void close();
      if ("pcm" in message) {
        const now = Date.now();
        if (!options.audio || !pcmPattern.test(message.pcm) || nextSound > now + 200) return;
        nextSound = Math.max(nextSound, now) + 20;
        return options.audio(message.pcm);
      }
      void live
        .evaluate("executorCapture.ack(" + JSON.stringify(key) + "," + message.seq + ")")
        .catch(close);
      if (message.data.length > 8 * 1024 * 1024) return void close();
      config = message.config ?? config;
      if (waitingKey && !message.key) return;
      const header = message.config ?? (resend && message.key ? config : undefined);
      const chunk: VideoChunk = {
        key: message.key,
        busy: message.busy,
        timestamp: message.timestamp,
        data: Buffer.from(message.data, "base64"),
        ...(header ? { config: header } : {}),
      };
      waitingKey = !options.video(chunk);
      resend = waitingKey || (resend && !header);
      if (waitingKey) keyframe();
    });
    const start: CaptureStart = {
      key,
      target: targetInfo.targetId,
      width: options.width,
      height: options.height,
      frameRate,
      bitrate,
      codecs,
      audio: options.audio !== undefined,
      window: ackWindow,
    };
    const { codec } = Schema.decodeUnknownSync(Started)(
      await live.evaluate("executorCapture.start(" + JSON.stringify(start) + ")"),
    );
    if (!codecs.includes(codec)) throw new Error("Unexpected capture codec");
    const tune = (rate: number) => {
      if (!closing && integer(rate, 100_000, 20_000_000))
        void live
          .evaluate("executorCapture.tune(" + JSON.stringify(key) + "," + rate + ")")
          .catch(close);
    };
    const resize = async (width: number, height: number) => {
      if (closing || !integer(width, 1, 3840) || !integer(height, 1, 2880))
        throw new Error("Invalid capture dimensions");
      await live.evaluate(
        "executorCapture.resize(" + JSON.stringify(key) + "," + width + "," + height + ")",
      );
    };
    return { codec, keyframe, tune, resize, close, closed };
  } catch (error) {
    await close();
    throw error;
  }
};
