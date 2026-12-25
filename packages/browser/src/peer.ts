import { relay, type TurnEndpoint } from "./turn.ts";
const chunkMs = 10;
const chunkBytes = 960;
const catchUpMs = 100;
const maxBuffered = 20 * chunkBytes;

export function pacer(emit: (chunk: Buffer) => void) {
  let samples = Buffer.alloc(0);
  let due: number | undefined;
  return {
    push(data: Buffer) {
      samples = Buffer.concat([samples, data]).subarray(-maxBuffered);
    },
    tick(now: number) {
      for (due = Math.max(due ?? now, now - catchUpMs); due <= now; due += chunkMs) {
        if (samples.length < chunkBytes) {
          due = undefined;
          return;
        }
        emit(samples.subarray(0, chunkBytes));
        samples = samples.subarray(chunkBytes);
      }
    },
  };
}

export async function createPeer(
  input: (value: unknown) => void,
  failed: () => void,
  endpoint?: TurnEndpoint,
) {
  const { default: rtc } = await import("@roamhq/wrtc");
  const turn = endpoint ? await relay(endpoint) : undefined;
  const pc = new rtc.RTCPeerConnection(
    turn ? { iceTransportPolicy: "relay", iceServers: [turn.sender] } : { iceServers: [] },
  );
  const audio = new rtc.nonstandard.RTCAudioSource();
  const track = audio.createTrack();
  pc.addTransceiver(track, { direction: "sendonly" });
  const channel = pc.createDataChannel("controls", { ordered: true });
  let closed = false;
  const playback = pacer((chunk) => {
    const samples = new Int16Array(480);
    Buffer.from(samples.buffer).set(chunk);
    audio.onData({ samples, sampleRate: 48000, channelCount: 1, numberOfFrames: 480 });
  });
  const timer = setInterval(() => playback.tick(performance.now()), chunkMs);
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    channel.close();
    track.stop();
    pc.close();
    turn?.close();
  };
  const fail = () => {
    if (!closed) {
      close();
      failed();
    }
  };
  channel.onclose = fail;
  channel.onmessage = ({ data }) => {
    if (typeof data !== "string" || data.length > 4096) return fail();
    try {
      input(JSON.parse(data));
    } catch {
      fail();
    }
  };
  pc.onconnectionstatechange = () => {
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)) fail();
  };
  try {
    const gathering = new Promise<void>((resolve) => {
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate) resolve();
      };
    });
    await pc.setLocalDescription(await pc.createOffer());
    await Promise.race([
      gathering,
      new Promise((resolve) => setTimeout(resolve, turn ? 3500 : 900)),
    ]);
    const offer = pc.localDescription?.sdp
      .split("\r\n")
      .filter(
        (line) =>
          !line.startsWith("a=candidate:") ||
          ((turn ? line.includes(" typ relay ") : line.includes(" 127.0.0.1 ")) &&
            line.includes(" udp ")),
      )
      .map((line) =>
        line.startsWith("c=IN ")
          ? "c=IN IP4 127.0.0.1"
          : line.startsWith("a=rtcp:")
            ? "a=rtcp:9 IN IP4 127.0.0.1"
            : line,
      )
      .join("\r\n");
    if (!offer?.includes("a=candidate:")) throw new Error("No usable ICE candidate");
    return {
      offer,
      channel,
      ice: turn?.receiver,
      close,
      async answer(sdp: string) {
        if (sdp.length > 65536) throw new Error("Invalid answer");
        const addresses = new Set(
          offer
            .split("\r\n")
            .filter((line) => line.startsWith("a=candidate:"))
            .map((line) => line.split(" ")[4]),
        );
        for (const line of sdp.split(/[\r\n]/u)) {
          if (!/candidate:/iu.test(line)) continue;
          if (
            !turn ||
            !line.startsWith("a=candidate:") ||
            !line.includes(" typ relay ") ||
            !addresses.has(line.split(" ")[4])
          )
            throw new Error("Invalid candidate");
        }
        await pc.setRemoteDescription({ type: "answer", sdp });
      },
      sound(data: string) {
        if (closed || channel.readyState !== "open") return false;
        playback.push(Buffer.from(data, "base64"));
        return true;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
