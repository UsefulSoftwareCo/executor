import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Deferred, Effect, Schema } from "effect";
import { containerExitCode, startBeside } from "./self-host.ts";

const Kills = Schema.Struct({
  count: Schema.Int,
  suspected: Schema.Int,
  places: Schema.Array(Schema.String),
  lines: Schema.Array(Schema.String),
});
const Line = Schema.fromJsonString(
  Schema.Struct({
    signal: Schema.optionalKey(Schema.NullOr(Schema.String)),
    own: Kills,
    machine: Kills,
  }),
);
type Line = typeof Line.Type;

const reader = fileURLToPath(new URL("./memory-kills.ts", import.meta.url));

export const memoryKillContainer = (role: "watches" | "loses-a-child" | "is-killed") =>
  Effect.gen(function* () {
    const suffix = `${role}-${randomBytes(6).toString("hex")}`;
    const first = yield* Deferred.make<Line>();
    const waiting: Array<Deferred.Deferred<Line>> = [];
    const started = yield* startBeside("none", {
      suffix,
      step: "stand-in",
      script: "memory-kills-run.ts",
      mounts: [[reader, "/stand-in/memory-kills.ts"]],
      args: [role],
      port: 0,
      memoryMb: 128,
      ready: () => true,
      logFile: join(tmpdir(), `executor-lab-memory-kills-${suffix}.log`),
      onLine: (text) => {
        const line = Schema.decodeUnknownSync(Line)(text);
        for (const reader of [first, ...waiting.splice(0)])
          Deferred.doneUnsafe(reader, Effect.succeed(line));
      },
    });
    return {
      name: `none-${suffix}`,
      first: Deferred.await(first),
      next: Effect.gen(function* () {
        const reader = yield* Deferred.make<Line>();
        waiting.push(reader);
        return yield* Deferred.await(reader);
      }),
      exitCode: containerExitCode("stand-in", started.container).pipe(
        Effect.provide(NodeServices.layer),
      ),
    };
  }).pipe(Effect.provide(NodeServices.layer));
