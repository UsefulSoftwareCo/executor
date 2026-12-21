import { fork } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { join, sep } from "node:path";

const [, , directory, executable] = process.argv;
const root = realpathSync(directory);
const encoder = join(root, "runtime", "encoder.mjs");
const installed = createRequire(encoder);
for (const name of ["playwright", "@roamhq/wrtc"]) {
  if (!installed.resolve(name).startsWith(root + sep)) throw new Error("Missing installed " + name);
}
if (!installed("playwright").chromium.launchPersistentContext)
  throw new Error("Missing browser driver");
const rtc = installed("@roamhq/wrtc");
const pc = new rtc.RTCPeerConnection({ iceServers: [] });
const child = fork(executable ? "--executor-browser-encoder" : encoder, [], {
  execPath: executable ? join(root, executable) : process.execPath,
  execArgv: [],
  serialization: "json",
  env: { PATH: process.env.PATH },
});
const exit = once(child, "exit");
const timeout = setTimeout(() => {
  console.error("Timed out waiting for installed browser controls and audio");
  child.kill("SIGKILL");
  process.exit(1);
}, 15000);

let control = false;
let audio = false;
let sink;
let tone;
function finish() {
  if (!control || !audio || !tone) return;
  clearInterval(tone);
  tone = undefined;
  child.send({ close: true });
}
pc.ontrack = ({ track }) => {
  sink = new rtc.nonstandard.RTCAudioSink(track);
  sink.ondata = ({ samples }) => {
    if (samples.some((value) => Math.abs(value) > 100)) audio = true;
    finish();
  };
};
pc.ondatachannel = ({ channel }) => {
  const send = () => channel.send(JSON.stringify({ type: "key", key: "Tab" }));
  if (channel.readyState === "open") send();
  else channel.onopen = send;
};
child.on("message", async (message) => {
  if (message.offer) {
    await pc.setRemoteDescription({ type: "offer", sdp: message.offer });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    child.send({ answer: answer.sdp });
  }
  if (message.ready) {
    const samples = Int16Array.from({ length: 480 }, (_, i) => 8000 * Math.sin((i * Math.PI) / 48));
    tone = setInterval(
      () => child.send({ audio: Buffer.from(samples.buffer).toString("base64") }),
      10,
    );
  }
  if (message.event?.key === "Tab") control = true;
  finish();
});
child.send({ start: null, direct: true });
const [code] = await exit;
clearTimeout(timeout);
clearInterval(tone);
sink?.stop();
pc.close();
if (code !== 0 || !control || !audio) throw new Error("Installed browser encoder failed");
console.log("Installed Playwright, WebRTC controls and audio passed");
// external: libwebrtc owns native threads beyond the peer's lifetime.
process.exit(0);
