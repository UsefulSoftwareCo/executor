import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Option, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { offlineEnvironment } from "../../../../lab/src/contracts/offline.ts";

const mebibyte = 1024 * 1024;
const refusedAfter = mebibyte + 1;

const localOnBun = Effect.gen(function* () {
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const server = yield* processes.spawn(
    ChildProcess.make("bun", [join(import.meta.dirname, "../src/bin.ts"), "serve"], {
      extendEnv: true,
      env: {
        ...offlineEnvironment,
        EXECUTOR_DATA_DIR: directory,
        EXECUTOR_KEY_STORAGE: "file",
        EXECUTOR_PORT: "0",
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1",
      },
      stderr: "ignore",
    }),
  );
  const ready = yield* server.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.startsWith("Executor: ")),
    Stream.runHead,
  );
  return new URL(Option.getOrThrow(ready).slice("Executor: ".length));
}).pipe(Effect.provide(NodeServices.layer));

const upload = (url: URL, framing: string) =>
  Effect.acquireRelease(
    Effect.callback<Socket>((resume) => {
      const socket = createConnection({ host: url.hostname, port: Number(url.port) }, () =>
        resume(Effect.succeed(socket)),
      );
      socket.on("error", () => undefined);
      socket.write(
        `POST /api/auth/oauth2/token HTTP/1.1\r\nHost: ${url.host}\r\nContent-Type: application/json\r\n${framing}\r\n\r\n`,
      );
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );

const answerTo = (socket: Socket) =>
  Effect.callback<string>((resume) => {
    let text = "";
    socket.setEncoding("utf8").on("data", (chunk) => {
      text += chunk;
      if (text.endsWith("}")) resume(Effect.succeed(text));
    });
    socket.once("close", () => resume(Effect.succeed(text)));
    socket.resume();
  });

export const answerToAClientThatSendsFirst = Effect.gen(function* () {
  const length = 32 * mebibyte;
  const socket = yield* upload(yield* localOnBun, `Content-Length: ${length}`);
  socket.pause();
  const sentWhole = yield* Effect.callback<boolean>((resume) => {
    socket.once("close", () => resume(Effect.succeed(false)));
    socket.write(Buffer.alloc(length, "a"), (error) => resume(Effect.succeed(!error)));
  });
  return { sentWhole, answer: yield* answerTo(socket) };
});

export const clientThatSendsOn = Effect.gen(function* () {
  const socket = yield* upload(yield* localOnBun, "Transfer-Encoding: chunked");
  const closed = new Promise<true>((resolve) => socket.once("close", () => resolve(true)));
  socket.write(`${refusedAfter.toString(16)}\r\n${"a".repeat(refusedAfter)}\r\n`);
  const answer = yield* answerTo(socket);
  yield* Effect.acquireRelease(
    Effect.sync(() => setInterval(() => socket.write("1\r\na\r\n"), 20)),
    (sending) => Effect.sync(() => clearInterval(sending)),
  );
  const later = new Promise<false>((resolve) => setTimeout(resolve, 4_000, false));
  return { answer, closed: yield* Effect.promise(() => Promise.race([closed, later])) };
});
