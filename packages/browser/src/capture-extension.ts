import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface Chrome {
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
    onStartup: { addListener(listener: () => void): void };
    onInstalled: { addListener(listener: () => void): void };
    onMessage: {
      addListener(
        listener: (
          message: unknown,
          sender: { id?: string; url?: string },
          reply: (value: unknown) => void,
        ) => boolean,
      ): void;
    };
  };
  offscreen: {
    hasDocument(): Promise<boolean>;
    createDocument(options: {
      url: string;
      reasons: string[];
      justification: string;
    }): Promise<void>;
  };
  debugger: { getTargets(): Promise<{ id: string; type: string; tabId?: number }[]> };
  tabCapture: { getMediaStreamId(options: { targetTabId: number }): Promise<string> };
  declarativeNetRequest: {
    getSessionRules(): Promise<{ id: number }[]>;
    updateSessionRules(options: { removeRuleIds: number[]; addRules: object[] }): Promise<void>;
  };
}
declare const chrome: Chrome;

export const capturePage = "capture.html";

function worker(page: string) {
  const url = chrome.runtime.getURL(page);
  let opening: Promise<void> | undefined;
  const ensure = () =>
    (opening ??= chrome.offscreen
      .hasDocument()
      .then((open) =>
        open
          ? undefined
          : chrome.offscreen.createDocument({
              url: page,
              reasons: ["USER_MEDIA"],
              justification: "Executor live viewer",
            }),
      )
      .finally(() => {
        opening = undefined;
      }));
  Reflect.set(globalThis, "executorEnsure", ensure);
  chrome.runtime.onStartup.addListener(() => void ensure().catch(() => undefined));
  chrome.runtime.onInstalled.addListener(() => void ensure().catch(() => undefined));
  void ensure().catch(() => undefined);
  const limit = async (rules: TabRule[]) => {
    const targets = await chrome.debugger.getTargets();
    // external: A tab can close at any moment, and a rule that names no tab would apply to all of them.
    const ids = (tabs: (string | -1)[]) =>
      tabs.flatMap((tab) =>
        tab === -1 ? tab : (targets.find((target) => target.id === tab)?.tabId ?? []),
      );
    const old = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: old.map(({ id }) => id),
      addRules: rules.flatMap(({ allow, tabs, exceptTabs, ...condition }, index) => {
        const tabIds = tabs && ids(tabs);
        if (tabIds?.length === 0) return [];
        return {
          id: index + 1,
          priority: allow ? 2 : 1,
          action: { type: allow ? "allow" : "block" },
          condition: {
            ...condition,
            ...(tabIds && { tabIds }),
            ...(exceptTabs && { excludedTabIds: ids(exceptTabs) }),
          },
        };
      }),
    });
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.url !== url) return false;
    if (message && typeof message === "object" && "rules" in message) {
      limit(message.rules as TabRule[]).then(
        () => reply({ limited: true }),
        () => reply({}),
      );
      return true;
    }
    const target =
      message && typeof message === "object" && "target" in message ? message.target : undefined;
    if (typeof target !== "string" || !/^[A-F0-9]{32}$/u.test(target)) return false;
    chrome.debugger
      .getTargets()
      .then((targets) => {
        const tab = targets.find((t) => t.type === "page" && t.id === target)?.tabId;
        if (tab === undefined) throw new Error("Unknown tab");
        return chrome.tabCapture.getMediaStreamId({ targetTabId: tab });
      })
      .then(
        (id) => reply({ id }),
        () => reply({}),
      );
    return true;
  });
}

// external: -1 stands for requests that belong to no tab, such as those of a shared worker.
export interface TabRule {
  allow: boolean;
  tabs?: (string | -1)[];
  exceptTabs?: (string | -1)[];
  initiatorDomains?: string[];
  regexFilter?: string;
  resourceTypes: string[];
}
export interface CaptureStart {
  key: string;
  target: string;
  video?: {
    width: number;
    height: number;
    bitrate: number;
    codecs: string[];
    window: number;
  };
}
interface TrackProcessor<T> {
  readable: ReadableStream<T>;
}

function capture() {
  const sessions = new Map<
    string,
    {
      stop(): void;
      ack?(seq: number): void;
      keyframe?(): void;
      hold?(on: boolean): void;
      tune?(rate: number): void;
    }
  >();
  const base64 = (bytes: Uint8Array) => {
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768)
      text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  };
  const processor = <T>(track: MediaStreamTrack): ReadableStream<T> => {
    const Processor = Reflect.get(globalThis, "MediaStreamTrackProcessor");
    const created: TrackProcessor<T> = Reflect.construct(Processor, [{ track }]);
    return created.readable;
  };
  const listen = (stream: MediaStream, send: (value: object) => void) => {
    const sound = stream.getAudioTracks()[0];
    if (!sound) return;
    const samples = new Int16Array(1024);
    let filled = 0;
    let audible = false;
    let position = 0;
    let previous = 0;
    const reader = processor<AudioData>(sound).getReader();
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        try {
          // external: Chromium captures at the output device's rate, such as 24 kHz for a Bluetooth headset in a call.
          const step = value.sampleRate / 48000;
          const channels = Math.min(2, value.numberOfChannels);
          const planes: Float32Array[] = [];
          for (let c = 0; c < channels; c++) {
            const plane = new Float32Array(value.numberOfFrames);
            value.copyTo(plane, { planeIndex: c, format: "f32-planar" });
            planes.push(plane);
          }
          for (let i = 0; i < value.numberOfFrames; i++) {
            let mixed = 0;
            for (const plane of planes) mixed += plane[i] ?? 0;
            const current = Math.max(-1, Math.min(1, mixed / channels));
            for (; position < 1; position += step) {
              const sample = Math.round(32767 * (previous + (current - previous) * position));
              samples[filled++] = sample;
              audible ||= sample !== 0;
              if (filled === samples.length) {
                if (audible) send({ pcm: base64(new Uint8Array(samples.buffer)) });
                filled = 0;
                audible = false;
              }
            }
            position--;
            previous = current;
          }
        } finally {
          value.close();
        }
      }
    })().catch(() => undefined);
  };
  const start = async ({ key, target, video: options }: CaptureStart) => {
    if (sessions.has(key)) throw new Error("Duplicate capture");
    const emit = Reflect.get(globalThis, key);
    if (typeof emit !== "function") throw new Error("Missing binding");
    const send = (value: object) => Reflect.apply(emit, globalThis, [JSON.stringify(value)]);
    const granted = await chrome.runtime.sendMessage({ target });
    const id =
      granted && typeof granted === "object" && "id" in granted && typeof granted.id === "string"
        ? granted.id
        : undefined;
    if (!id) throw new Error("Tab capture refused");
    const source = { chromeMediaSource: "tab", chromeMediaSourceId: id };
    const stream: MediaStream = await Reflect.apply(
      navigator.mediaDevices.getUserMedia,
      navigator.mediaDevices,
      [
        {
          audio: { mandatory: source },
          video: options && {
            mandatory: {
              ...source,
              // external: Given room to spare, Chromium enlarges the page to fill it. Sites see that as a resize, and it breaks frames from other sites.
              maxWidth: options.width,
              minWidth: 2,
              maxHeight: options.height,
              minHeight: 2,
              maxFrameRate: 60,
            },
          },
        },
      ],
    );
    if (!options) {
      const stop = () => {
        if (!sessions.delete(key)) return;
        for (const track of stream.getTracks()) track.stop();
        send({ end: true });
      };
      sessions.set(key, { stop });
      stream.getAudioTracks()[0]?.addEventListener("ended", stop, { once: true });
      listen(stream, send);
      return {};
    }
    let stopped = false;
    let encoder: VideoEncoder | undefined;
    let codec: string | undefined;
    let size = "";
    let latest: VideoFrame | undefined;
    let dirty = false;
    let pressure = 0;
    const pages = new Map<number, number[]>();
    const patience = performance.now() + 500;
    let force = true;
    let held = false;
    let sent = 0;
    let acked = 0;
    let clock = 0;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      sessions.delete(key);
      for (const track of stream.getTracks()) track.stop();
      latest?.close();
      latest = undefined;
      if (encoder?.state !== "closed") encoder?.close();
      send({ end: true });
    };
    const fail = () => stop();
    const settings = (width: number, height: number, name: string): VideoEncoderConfig => ({
      codec: name,
      width,
      height,
      framerate: 60,
      bitrate: options.bitrate,
      bitrateMode: "variable",
      latencyMode: "realtime",
      hardwareAcceleration: "prefer-software",
      // external: Without this hint the encoders treat a page like camera video and blur its text.
      contentHint: "text",
      ...(name.startsWith("avc1.") ? { avc: { format: "annexb" as const } } : {}),
    });
    // external: 4:2:0 video stores color for pairs of pixels.
    const even = (value: number) => Math.max(2, 2 * Math.floor(value / 2));
    for (const name of options.codecs) {
      const probe = await VideoEncoder.isConfigSupported(
        settings(even(options.width), even(options.height), name),
      ).catch(() => undefined);
      if (probe?.supported) {
        codec = name;
        break;
      }
    }
    if (!codec) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error("No supported codec");
    }
    const chosen = codec;
    let before = new Int32Array(0);
    let spare = new Int32Array(0);
    const changed = async (frame: VideoFrame) => {
      const length = Math.ceil(frame.allocationSize() / 4);
      const after = spare.length === length ? spare : new Int32Array(length);
      await frame.copyTo(after);
      const same = after.length === before.length && after.every((value, i) => value === before[i]);
      spare = before;
      before = after;
      return !same;
    };
    const pump = () => {
      if (stopped || held || !dirty || !latest || !encoder || encoder.state === "closed") return;
      if (encoder.encodeQueueSize > 1 || sent - acked >= options.window) {
        pressure++;
        return;
      }
      const page = latest.visibleRect;
      if (!page) return;
      // external: The first frames can still have the page's previous pixel density.
      if (Math.abs(page.width - options.width) > 1 && performance.now() < patience) return;
      const [width, height] = [even(page.width), even(page.height)];
      if (size !== width + "x" + height) {
        size = width + "x" + height;
        encoder.configure(settings(width, height, chosen));
        force = true;
      }
      dirty = false;
      clock = Math.max(clock + 1, Math.round(performance.now() * 1000));
      pages.set(clock, [page.width, page.height]);
      const frame = new VideoFrame(latest, {
        timestamp: clock,
        visibleRect: { x: page.x, y: page.y, width, height },
        displayWidth: width,
        displayHeight: height,
      });
      try {
        encoder.encode(frame, { keyFrame: force });
        force = false;
      } finally {
        frame.close();
      }
    };
    encoder = new VideoEncoder({
      output(chunk) {
        if (stopped) return;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const page = pages.get(chunk.timestamp);
        for (const at of pages.keys()) if (at <= chunk.timestamp) pages.delete(at);
        sent++;
        send({
          seq: sent,
          busy: pressure > 1,
          key: chunk.type === "key",
          page,
          data: base64(data),
        });
        pressure = 0;
      },
      error: fail,
    });
    encoder.addEventListener("dequeue", pump);
    const video = stream.getVideoTracks()[0];
    if (!video) {
      stop();
      throw new Error("Missing video track");
    }
    video.contentHint = "detail";
    window.setTimeout(pump, 500);
    video.addEventListener("ended", fail, { once: true });
    const frames = processor<VideoFrame>(video).getReader();
    void (async () => {
      while (!stopped) {
        const { done, value } = await frames.read();
        if (done) break;
        const differs = await changed(value).catch(() => true);
        if (stopped) {
          value.close();
          break;
        }
        latest?.close();
        latest = value;
        dirty ||= differs;
        pump();
      }
    })().then(fail, fail);
    listen(stream, send);
    sessions.set(key, {
      stop,
      ack(seq) {
        if (seq > acked && seq <= sent) acked = seq;
        pump();
      },
      tune(rate) {
        if (options.bitrate === rate) return;
        options.bitrate = rate;
        const [width, height] = size.split("x").map(Number);
        if (encoder?.state === "configured" && width && height)
          encoder.configure(settings(width, height, chosen));
      },
      hold(on) {
        held = on;
        pump();
      },
      keyframe() {
        force = true;
        dirty = true;
        pump();
      },
    });
    return { codec: chosen };
  };
  Reflect.set(globalThis, "executorCapture", {
    start,
    limit: (rules: TabRule[]) => chrome.runtime.sendMessage({ rules }),
    stop: (key: string) => sessions.get(key)?.stop(),
    ack: (key: string, seq: number) => sessions.get(key)?.ack?.(seq),
    tune: (key: string, rate: number) => sessions.get(key)?.tune?.(rate),
    hold: (key: string, on: boolean) => sessions.get(key)?.hold?.(on),
    keyframe: (key: string) => sessions.get(key)?.keyframe?.(),
  });
}

const unpackedId = (path: string) =>
  Array.from(createHash("sha256").update(path).digest("hex").slice(0, 32))
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join("");

export interface CaptureExtension {
  readonly id: string;
  readonly args: readonly string[];
  readonly ignoreDefaultArgs: readonly string[];
}

export const captureExtension = async (profile: string): Promise<CaptureExtension> => {
  const directory = join(await realpath(profile), "executor-capture");
  await mkdir(directory, { mode: 0o700 });
  const files = {
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Executor capture",
      version: "1",
      permissions: ["tabCapture", "offscreen", "debugger", "declarativeNetRequest"],
      background: { service_worker: "worker.js" },
      content_security_policy: { extension_pages: "default-src 'self'" },
    }),
    "worker.js": "(" + worker.toString() + ")(" + JSON.stringify(capturePage) + ");",
    [capturePage]: '<!doctype html><script src="capture.js"></script>',
    "capture.js": "(" + capture.toString() + ")();",
  };
  for (const [name, content] of Object.entries(files))
    await writeFile(join(directory, name), content, { mode: 0o600, flag: "wx" });
  const id = unpackedId(directory);
  return {
    id,
    args: [
      "--disable-extensions-except=" + directory,
      "--load-extension=" + directory,
      "--allowlisted-extension-id=" + id,
      "--disable-audio-output",
    ],
    ignoreDefaultArgs: ["--disable-extensions", "--mute-audio"],
  };
};
