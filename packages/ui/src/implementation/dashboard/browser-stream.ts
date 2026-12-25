import { pageView } from "./browser-view.ts";

interface ViewSize {
  width: number;
  height: number;
  pixelRatio: number;
}
interface Playback {
  origin?: (origin: string) => void;
  blocked?: (origin: string) => void;
  popup?: (open: boolean) => void;
  switched?: () => void;
  audio: ReturnType<typeof viewerAudio>;
  sound: HTMLAudioElement;
  canvas: HTMLCanvasElement;
  displayed: (width: number, height: number) => void;
  signal: (
    answer?:
      | string
      | false
      | (ViewSize & { streamId: string })
      | { streamId: string; probe: number; overloaded: boolean },
  ) => Promise<unknown>;
}

export function viewerAudio() {
  let context: AudioContext | undefined;
  let unlocked = false;
  let time = 0;
  return {
    unlocked: () => unlocked,
    unlock() {
      unlocked = true;
      if (!context && typeof AudioContext !== "undefined") context = new AudioContext();
      if (context?.state === "suspended") void context.resume().catch(() => undefined);
    },
    play(pcm: string) {
      if (!context || context.state !== "running" || pcm.length !== 2732) return;
      const raw = atob(pcm);
      const samples = new Int16Array(Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer);
      const buffer = context.createBuffer(1, samples.length, 48000);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) data[i] = (samples[i] ?? 0) / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const now = context.currentTime;
      if (time > now + 0.35) return;
      if (time < now) time = now + 0.06;
      source.start(time);
      time += buffer.duration;
    },
    close() {
      void context?.close().catch(() => undefined);
      context = undefined;
      time = 0;
    },
  };
}

export function browserStream({
  audio,
  sound,
  signal,
  origin,
  blocked,
  popup,
  switched,
  canvas,
  displayed,
}: Playback) {
  let view: ReturnType<typeof pageView> | undefined;
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let closed = false;
  let streamId: string | undefined;
  let deadline: number | undefined;
  const enableSound = () => {
    if (closed) return;
    audio.unlock();
    if (sound.srcObject) {
      sound.muted = false;
      void sound.play().catch(() => {
        sound.muted = true;
        void sound.play().catch(() => undefined);
      });
    }
  };
  const reset = () => {
    window.clearTimeout(deadline);
    channel = undefined;
    const prior = peer;
    peer = undefined;
    prior?.close();
    sound.srcObject = null;
  };
  const fallback = () => {
    if (!peer || closed) return;
    reset();
    void signal(false).catch(() => undefined);
  };
  const connect = async (sdp: string, ice?: unknown) => {
    if (closed || peer) return;
    const relay =
      ice &&
      typeof ice === "object" &&
      "urls" in ice &&
      typeof ice.urls === "string" &&
      ice.urls.startsWith("turns:") &&
      "username" in ice &&
      typeof ice.username === "string" &&
      "credential" in ice &&
      typeof ice.credential === "string"
        ? { urls: ice.urls, username: ice.username, credential: ice.credential }
        : undefined;
    const connection = new RTCPeerConnection(
      relay ? { iceTransportPolicy: "relay", iceServers: [relay] } : { iceServers: [] },
    );
    peer = connection;
    const failed = () => {
      if (peer === connection) fallback();
    };
    deadline = window.setTimeout(failed, relay ? 12000 : 5000);
    connection.ondatachannel = (e) => {
      if (peer !== connection) return;
      channel = e.channel;
      channel.onclose = failed;
      channel.onopen = () => window.clearTimeout(deadline);
    };
    connection.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(connection.connectionState)) failed();
    };
    connection.ontrack = ({ track }) => {
      if (peer !== connection) return;
      sound.muted = !audio.unlocked();
      sound.srcObject = new MediaStream([track]);
      void sound.play().catch(() => {
        if (peer !== connection) return;
        sound.muted = true;
        void sound.play().catch(failed);
      });
    };
    await connection.setRemoteDescription({ type: "offer", sdp });
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    if (relay && connection.iceGatheringState !== "complete")
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(resolve, 4500);
        connection.onicecandidate = ({ candidate }) => {
          if (!candidate) {
            window.clearTimeout(timeout);
            resolve();
          }
        };
      });
    if (peer === connection) await signal(relay ? connection.localDescription?.sdp : answer.sdp);
  };
  const message = (value: unknown) => {
    if (!value || typeof value !== "object" || closed) return;
    if ("origin" in value && typeof value.origin === "string") origin?.(value.origin);
    if ("blockedOrigin" in value && typeof value.blockedOrigin === "string")
      blocked?.(value.blockedOrigin);
    if ("popup" in value && typeof value.popup === "boolean") popup?.(value.popup);
    if ("switched" in value) switched?.();
    if ("streamId" in value && typeof value.streamId === "string") {
      streamId = value.streamId;
      if ("probe" in value && typeof value.probe === "number") {
        void signal({
          streamId,
          probe: value.probe,
          overloaded: view?.overloaded() ?? false,
        }).catch(() => undefined);
      }
    }
    if ("offer" in value && typeof value.offer === "string")
      void connect(value.offer, "ice" in value ? value.ice : undefined).catch(fallback);
    if ("fallback" in value) reset();
    if ("audio" in value && typeof value.audio === "string") audio.play(value.audio);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    view?.close();
    reset();
  };
  return {
    enableSound,
    async resize(size: ViewSize) {
      if (!streamId || closed) return false;
      await signal({ ...size, streamId });
      return true;
    },
    close,
    send(event: unknown) {
      if (channel?.readyState !== "open") return false;
      try {
        channel.send(JSON.stringify(event));
        return true;
      } catch {
        fallback();
        return false;
      }
    },
    async read(body: ReadableStream<Uint8Array>, abort: AbortSignal) {
      const reader = body.getReader();
      const stop = () => void reader.cancel().catch(() => undefined);
      const heartbeat = window.setInterval(() => void signal().catch(stop), 10000);
      abort.addEventListener("abort", stop, { once: true });
      try {
        const shown = pageView(canvas, message, displayed, stop);
        view = shown;
        while (!closed && !abort.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          shown.push(value);
        }
      } finally {
        window.clearInterval(heartbeat);
        abort.removeEventListener("abort", stop);
        stop();
        close();
      }
    },
  };
}

export type BrowserInput =
  | { readonly type: "click" | "move"; readonly x: number; readonly y: number }
  | {
      readonly type: "press" | "release";
      readonly x: number;
      readonly y: number;
      readonly clicks: number;
    }
  | {
      readonly type: "scroll";
      readonly x: number;
      readonly y: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | { readonly type: "key" | "key-down" | "key-up"; readonly key: string }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "close-popup" };

export const maxText = 8192;

export function textInputs(value: string) {
  const pieces =
    value
      .replace(/\r\n?/gu, "\n")
      .replace(/(?![\n\t])[\p{Cc}\p{Cs}]/gu, "")
      .match(/.{1,512}/gsu) ?? [];
  const events = pieces
    .slice(0, maxText / 512)
    .map((text): BrowserInput => ({ type: "text", text }));
  return { events, cut: events.length < pieces.length };
}

export function whenSettled(run: () => Promise<void>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  const start = () => {
    again = false;
    running = true;
    void run().finally(() => {
      running = false;
      if (again && timer === undefined) start();
    });
  };
  return () => {
    if (timer === undefined && !running) start();
    else again = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (again && !running) start();
    }, ms);
  };
}

const maxWaiting = 32;

export function viewerInputs(
  send: (event: BrowserInput) => boolean,
  post: (events: readonly BrowserInput[]) => Promise<void>,
  hover: () => boolean = () => false,
) {
  const pending: BrowserInput[] = [];
  let sending = false;
  const drain = async () => {
    sending = true;
    try {
      while (pending[0]) {
        if (send(pending[0])) pending.shift();
        // external: Without a peer connection every request costs a round trip, so movement waits for the next press.
        else if (!hover() && pending.every(({ type }) => type === "move")) return;
        else await post(pending.splice(0, maxWaiting));
      }
    } finally {
      sending = false;
    }
  };
  return (event: BrowserInput) => {
    const previous = pending.at(-1);
    if (event.type === "move" && pending.length >= maxWaiting - 1) {
      const oldest = pending.findIndex(({ type }) => type === "move");
      if (oldest >= 0) pending.splice(oldest, 1);
    }
    if (
      event.type === "scroll" &&
      previous?.type === "scroll" &&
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
    pending.push(event);
    if (!sending) void drain();
  };
}
