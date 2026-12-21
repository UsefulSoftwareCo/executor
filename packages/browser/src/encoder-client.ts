import { fork } from "node:child_process";
import type { TurnEndpoint } from "./turn.ts";

export function encoder(
  input: (event: unknown) => void,
  write: (event: object) => boolean,
  endpoint?: TurnEndpoint,
  direct = false,
) {
  const entry = import.meta.url.endsWith(".ts")
    ? new URL("./encoder.ts", import.meta.url)
    : process.versions.bun
      ? "--executor-browser-encoder"
      : new URL("./encoder.mjs", import.meta.url);
  const child = fork(entry, [], {
    execArgv: [],
    serialization: "json",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      PATH: process.env.PATH,
      ...(process.env.NODE_EXTRA_CA_CERTS
        ? { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS }
        : {}),
    },
  });
  let closed = false;
  let ready = false;
  let answered = false;
  let queued = 0;
  const timeout = setTimeout(() => {
    if (!ready) close();
  }, 20000);
  function close() {
    if (closed) return;
    closed = true;
    ready = false;
    clearTimeout(timeout);
    if (child.connected) child.send({ close: true }, () => {});
    if (child.exitCode === null) {
      const kill = setTimeout(() => child.kill("SIGKILL"), 1500);
      kill.unref();
      child.once("exit", () => clearTimeout(kill));
    }
    write({ fallback: true });
  }
  child.once("error", close);
  child.once("exit", close);
  child.once("disconnect", close);
  child.on("message", (message: unknown) => {
    if (closed || !message || typeof message !== "object") return;
    if ("event" in message) input(message.event);
    else if ("ready" in message) ready = true;
    else if ("offer" in message && !write(message)) close();
  });
  const send = (data: object) => {
    if (closed || !child.connected) return false;
    if (queued < 6) {
      queued++;
      child.send(data, (error) => {
        queued--;
        if (error) close();
      });
    }
    return ready;
  };
  send({ start: endpoint ?? null, direct });
  return {
    close,
    answer: (answer: string) => {
      if (!answered) {
        answered = true;
        send({ answer });
      }
    },
    frame: (image: string) => !direct && answered && send({ image }),
    sound: (audio: string) => ready && send({ audio }),
  };
}
