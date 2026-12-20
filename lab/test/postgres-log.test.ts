import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import net from "node:net";
import { Deferred, Effect, FileSystem, Option, Path, Redacted, Schema } from "effect";
import { NodeServices } from "@effect/platform-node";
import {
  createCluster,
  postgresDatabase,
  postgresLogBeside,
  postgresUser,
  startPostgres,
} from "../src/implementation/postgres.ts";
import declarations from "./postgres-log.verifies.ts";

const protocol3 = 196608;
const protocol1 = 65536;

const startup = (version: number) => {
  const fields = Buffer.from(`user\0${postgresUser}\0database\0${postgresDatabase}\0\0`);
  const packet = Buffer.alloc(8 + fields.length);
  packet.writeInt32BE(packet.length, 0);
  packet.writeInt32BE(version, 4);
  fields.copy(packet, 8);
  return packet;
};

type Ended =
  | { readonly how: "answered"; readonly first: string }
  | { readonly how: "closed" }
  | { readonly how: "error"; readonly message: string };

const askToConnect = (port: number, version: number) =>
  Effect.callback<Ended>((resume) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => socket.write(startup(version)));
    const done = (ended: Ended) => {
      socket.removeAllListeners();
      socket.destroy();
      resume(Effect.succeed(ended));
    };
    socket.once("data", (bytes: Buffer) =>
      done({ how: "answered", first: String.fromCharCode(bytes[0] ?? 0) }),
    );
    socket.once("error", (error) => done({ how: "error", message: error.message }));
    socket.once("close", () => done({ how: "closed" }));
    return Effect.sync(() => socket.destroy());
  });

const answeredWith = (ended: Ended, expected: string, port: number, asked: string) =>
  ended.how === "answered" && ended.first === expected
    ? undefined
    : `the connection to 127.0.0.1:${port} asking ${asked} did not reach Postgres as expected: it ${
        ended.how === "answered"
          ? `was answered with a message of type ${JSON.stringify(ended.first)}, not ${JSON.stringify(expected)}`
          : ended.how === "closed"
            ? "closed without an answer"
            : `failed: ${ended.message}`
      }`;

tests(declarations, {
  "beside-the-product-log": property(
    { product: Schema.Literals(["cloud", "cloud-template", "run"]) },
    ({ product }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const logs = yield* fs.makeTempDirectoryScoped({ prefix: "postgres-log-logs-" });
          const cluster = yield* fs.makeTempDirectoryScoped({ prefix: "postgres-log-cluster-" });
          const data = path.join(cluster, "data");
          yield* createCluster(data, Redacted.make("lab-test-password"));
          const postgres = yield* startPostgres(
            data,
            postgresLogBeside(path.join(logs, `${product}.log`)),
          );
          const received = yield* postgres.logged("a received connection", (line) =>
            line.includes("connection received"),
          );
          const fence = yield* postgres.logged("the refused old protocol", (line) =>
            line.includes("unsupported frontend protocol"),
          );
          const first = answeredWith(
            yield* askToConnect(postgres.port, protocol3),
            "R",
            postgres.port,
            "for protocol 3.0, which Postgres answers with an authentication request",
          );
          if (first !== undefined) return expect.unreachable(first);
          const second = answeredWith(
            yield* askToConnect(postgres.port, protocol1),
            "E",
            postgres.port,
            "for protocol 1.0, which Postgres refuses with an error it logs first",
          );
          if (second !== undefined) return expect.unreachable(second);
          yield* Deferred.await(fence);
          const seen = yield* Deferred.poll(received);
          if (Option.isNone(seen))
            return expect.unreachable(
              "Postgres logged the refused old protocol, which it does after answering the first connection, but never logged that it received that connection",
            );
          const line = yield* seen.value;
          expect(line).toMatch(
            /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} UTC \[\d+\] LOG: {2}connection received/u,
          );
          expect(yield* fs.readDirectory(logs)).toEqual([`${product}-postgres.log`]);
          const logged = yield* fs.readFileString(path.join(logs, `${product}-postgres.log`));
          expect(logged).toContain("database system is ready to accept connections");
          expect(logged).toContain(line);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 2 },
  ),
});
