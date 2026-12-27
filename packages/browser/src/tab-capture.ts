import { randomBytes } from "node:crypto";
import { Schema } from "effect";
import type { CDPSession, Page } from "playwright-core";
import { capturePage, type CaptureExtension, type CaptureStart } from "./capture-extension.ts";

export interface VideoChunk {
  readonly key: boolean;
  readonly busy: boolean;
  readonly page: readonly number[];
  readonly data: Uint8Array;
}

interface TabCaptureOptions {
  readonly video?: {
    readonly width: number;
    readonly height: number;
    readonly codecs: readonly string[];
    readonly bitrate: number;
    readonly chunk: (chunk: VideoChunk) => boolean;
  };
  readonly audio: (pcm: string) => void;
}

export interface TabCapture {
  readonly codec: string | undefined;
  keyframe(): void;
  hold(on: boolean): void;
  tune(rate: number): void;
  close(): Promise<void>;
  readonly closed: Promise<void>;
}

const Message = Schema.Union([
  Schema.Struct({
    seq: Schema.Number,
    busy: Schema.Boolean,
    key: Schema.Boolean,
    page: Schema.Tuple([Schema.Int, Schema.Int]),
    data: Schema.String,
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
const Started = Schema.Struct({ codec: Schema.optionalKey(Schema.String) });
const Targets = Schema.Struct({
  targetInfos: Schema.Array(
    Schema.Struct({
      targetId: Schema.String,
      type: Schema.String,
      url: Schema.String,
      browserContextId: Schema.optionalKey(Schema.String),
    }),
  ),
});

const pcmPattern = /^[a-zA-Z0-9+/]{2731}=$/u;
const ackWindow = 4;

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

const capturePageTarget = async (
  browser: CDPSession,
  extension: CaptureExtension,
  profile: string | undefined,
) => {
  const origin = "chrome-extension://" + extension.id + "/";
  let nudged = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = Schema.decodeUnknownSync(Targets)(await browser.send("Target.getTargets"));
    const targetInfos = found.targetInfos.filter((t) => t.browserContextId === profile);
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

export const targetOf = async (page: Page) => {
  const probe = await page.context().newCDPSession(page);
  const { targetInfo } = await probe.send("Target.getTargetInfo").finally(() => probe.detach());
  return targetInfo;
};

const command = (
  session: Awaited<ReturnType<typeof attach>>,
  name: "start" | "stop" | "ack" | "tune" | "hold" | "keyframe",
  ...args: readonly unknown[]
) =>
  session.evaluate(`executorCapture.${name}(${args.map((value) => JSON.stringify(value)).join()})`);

export const inExtension = async (
  page: Page,
  extension: CaptureExtension,
  expression: string,
): Promise<unknown> => {
  const browser = page.context().browser();
  if (!browser) throw new Error("Missing browser");
  const { browserContextId } = await targetOf(page);
  const cdp = await browser.newBrowserCDPSession();
  try {
    const target = await capturePageTarget(cdp, extension, browserContextId);
    if (!target) throw new Error("Capture page unavailable");
    const session = await attach(cdp, target, () => undefined);
    return await session.evaluate(expression).finally(session.close);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
};

export const captureTab = async (
  page: Page,
  extension: CaptureExtension,
  { video, audio }: TabCaptureOptions,
): Promise<TabCapture> => {
  const codecs = [...(video?.codecs ?? [])];
  const browser = page.context().browser();
  if (!browser) throw new Error("Missing browser");
  const targetInfo = await targetOf(page);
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
      if (session) await command(session, "stop", key).catch(() => undefined);
      await session?.close();
      await cdp.detach().catch(() => undefined);
      settle();
    })());
  const onPageClose = () => void close();
  page.once("close", onPageClose);
  try {
    const target = await capturePageTarget(cdp, extension, targetInfo.browserContextId);
    if (!target) throw new Error("Capture page unavailable");
    session = await attach(cdp, target, () => void close());
    const live = session;
    let waitingKey = false;
    let nextSound = 0;
    const tell = (name: "ack" | "tune" | "hold" | "keyframe", ...args: readonly unknown[]) => {
      if (!closing) void command(live, name, key, ...args).catch(close);
    };
    const keyframe = () => tell("keyframe");
    await live.bind(key, (payload) => {
      if (closing) return;
      const message = decodeMessage(payload);
      if ("end" in message) return void close();
      if ("pcm" in message) {
        const now = Date.now();
        if (!pcmPattern.test(message.pcm) || nextSound > now + 200) return;
        nextSound = Math.max(nextSound, now) + 20;
        return audio(message.pcm);
      }
      tell("ack", message.seq);
      if (message.data.length > 8 * 1024 * 1024) return void close();
      if (waitingKey && !message.key) return;
      const data = Buffer.from(message.data, "base64");
      waitingKey = video?.chunk({ ...message, data }) === false;
      if (waitingKey) keyframe();
    });
    const start: CaptureStart = {
      key,
      target: targetInfo.targetId,
      ...(video && {
        video: {
          width: video.width,
          height: video.height,
          bitrate: video.bitrate,
          codecs,
          window: ackWindow,
        },
      }),
    };
    const { codec } = Schema.decodeUnknownSync(Started)(await command(live, "start", start));
    if (video && (!codec || !codecs.includes(codec))) throw new Error("Unexpected capture codec");
    return {
      codec,
      keyframe,
      hold: (on) => tell("hold", on),
      tune: (rate) => tell("tune", rate),
      close,
      closed,
    };
  } catch (error) {
    await close();
    throw error;
  }
};
