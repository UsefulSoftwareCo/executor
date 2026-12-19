import { randomUUID } from "node:crypto";
import type { Page } from "playwright";

function capture(name: string) {
  const output = Reflect.get(window, name);
  if (typeof output !== "function") return;
  const connect = AudioNode.prototype.connect;
  const sources = new WeakSet<HTMLMediaElement>();
  const tracks = new WeakSet<MediaStreamTrack>();
  let mixer: AudioContext | undefined;
  let tap: ScriptProcessorNode | undefined;

  function attach(stream: MediaStream) {
    const track = stream.getAudioTracks()[0];
    if (!track || tracks.has(track)) return;
    tracks.add(track);
    if (!mixer) {
      mixer = new AudioContext({ sampleRate: 48000 });
      tap = mixer.createScriptProcessor(1024, 1, 1);
      tap.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        const samples = new Int16Array(data.length);
        let sound = false;
        for (let i = 0; i < data.length; i++) {
          const sample = Math.round(32767 * Math.max(-1, Math.min(1, data[i] ?? 0)));
          samples[i] = sample;
          sound ||= sample !== 0;
        }
        if (sound) output(btoa(String.fromCharCode(...new Uint8Array(samples.buffer))));
      };
      Reflect.apply(connect, tap, [mixer.destination]);
    }
    void mixer.resume().catch(() => undefined);
    const source = mixer.createMediaStreamSource(stream);
    Reflect.apply(connect, source, [tap]);
    track.addEventListener("ended", () => source.disconnect(), { once: true });
  }

  function captureElement(element: HTMLMediaElement) {
    if (sources.has(element)) return;
    try {
      const stream = Reflect.apply(
        Reflect.get(element, "captureStream"),
        element,
        [],
      ) as MediaStream;
      sources.add(element);
      attach(stream);
      stream.addEventListener("addtrack", (e) => {
        if (e.track.kind === "audio") attach(new MediaStream([e.track]));
      });
    } catch {}
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    const result = play.call(this);
    void result.then(
      () => captureElement(this),
      () => undefined,
    );
    return result;
  };
  document.addEventListener(
    "playing",
    (e) => {
      if (e.target instanceof HTMLMediaElement) captureElement(e.target);
    },
    true,
  );
  const taps = new WeakMap<AudioContext, MediaStreamAudioDestinationNode>();
  AudioNode.prototype.disconnect = new Proxy(AudioNode.prototype.disconnect, {
    apply(target, node, args) {
      const result = Reflect.apply(target, node, args);
      const sink = taps.get(node.context);
      if (sink && args[0] === node.context.destination) {
        try {
          Reflect.apply(target, node, [sink, ...args.slice(1)]);
        } catch {}
      }
      return result;
    },
  });
  AudioNode.prototype.connect = new Proxy(connect, {
    apply(target, node, args) {
      const result = Reflect.apply(target, node, args);
      try {
        const context = node.context;
        if (
          context instanceof AudioContext &&
          context !== mixer &&
          args[0] === context.destination
        ) {
          let sink = taps.get(context);
          if (!sink) {
            sink = context.createMediaStreamDestination();
            taps.set(context, sink);
            attach(sink.stream);
          }
          Reflect.apply(target, node, [sink, args[1] ?? 0]);
        }
      } catch {}
      return result;
    },
  });
}

export async function tabAudio(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const name = "__audio_" + randomUUID().replaceAll("-", "");
  let send: ((data: string) => void) | undefined;
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Runtime.addBinding", { name });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: "(" + capture.toString() + ")(" + JSON.stringify(name) + ")",
  });
  let next = 0;
  cdp.on("Runtime.bindingCalled", (e) => {
    if (
      !send ||
      e.name !== name ||
      e.payload.length !== 2732 ||
      !/^[a-zA-Z0-9+/]{2731}=$/u.test(e.payload)
    )
      return;
    const now = Date.now();
    if (next > now + 200) return;
    next = Math.max(next, now) + 20;
    send(e.payload);
  });
  return (sink?: typeof send) => {
    send = sink;
  };
}
