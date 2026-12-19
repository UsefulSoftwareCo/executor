import { relay, type TurnEndpoint } from "./turn.ts";
export async function createPeer(
  input: (value: unknown) => void,
  failed: () => void,
  endpoint?: TurnEndpoint,
  direct = false,
) {
  const { default: rtc } = await import("@roamhq/wrtc");
  const sharp = direct ? undefined : (await import("sharp")).default;
  const turn = endpoint ? await relay(endpoint) : undefined;
  const pc = new rtc.RTCPeerConnection(
    turn ? { iceTransportPolicy: "relay", iceServers: [turn.sender] } : { iceServers: [] },
  );
  const video = new rtc.nonstandard.RTCVideoSource({ isScreencast: true });
  const audio = new rtc.nonstandard.RTCAudioSource();
  const tracks = direct ? [audio.createTrack()] : [video.createTrack(), audio.createTrack()];
  for (const track of tracks) pc.addTransceiver(track, { direction: "sendonly" });
  const channel = pc.createDataChannel("controls", { ordered: true });
  let closed = false;
  let sending = false;
  let pending: string | undefined;
  let samples = Buffer.alloc(0);
  const timer = setInterval(() => {
    if (samples.length < 960) return;
    const chunk = new Int16Array(480);
    Buffer.from(chunk.buffer).set(samples.subarray(0, 960));
    samples = samples.subarray(960);
    audio.onData({ samples: chunk, sampleRate: 48000, channelCount: 1, numberOfFrames: 480 });
  }, 10);
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    channel.close();
    for (const track of tracks) track.stop();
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
  const encode = async () => {
    sending = true;
    try {
      while (sharp && !closed && pending) {
        const image = pending;
        pending = undefined;
        const { data, info } = await sharp(Buffer.from(image, "base64"), {
          limitInputPixels: 1920 * 1440,
        })
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        if (closed) return;
        const { width, height } = info;
        const frame = {
          width,
          height,
          data: new Uint8Array(width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2)),
        };
        rtc.nonstandard.rgbaToI420({ width, height, data }, frame);
        video.onFrame(frame);
      }
    } catch {
      fail();
    } finally {
      sending = false;
    }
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
      frame(image: string) {
        if (closed || channel.readyState !== "open") return false;
        pending = image;
        if (!sending) void encode();
        return true;
      },
      sound(data: string) {
        if (closed || channel.readyState !== "open") return false;
        if (samples.length > 19200) samples = Buffer.alloc(0);
        samples = Buffer.concat([samples, Buffer.from(data, "base64")]);
        return true;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
