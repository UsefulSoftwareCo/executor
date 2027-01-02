import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { once } from "node:events";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Console, Deferred, Effect } from "effect";
import { runCopy } from "../src/implementation/patched-copy.ts";

const fill = (copy: string, folders: number) => {
  for (let at = 0; at < folders; at++) {
    mkdirSync(join(copy, `part-${at}`));
    writeFileSync(join(copy, `part-${at}`, "file"), "");
  }
};
const dieHalfway = ({ copy, left }: { copy: string; left: number }) =>
  Effect.sync(() => {
    if (readdirSync(copy).length <= left) process.kill(process.pid, "SIGKILL");
  }).pipe(Effect.andThen(Effect.yieldNow), Effect.forever);

NodeRuntime.runMain(
  Effect.gen(function* () {
    const filled = yield* Deferred.make<{ copy: string; left: number }>();
    const run = Effect.scoped(
      Effect.gen(function* () {
        const copy = yield* runCopy("a-test.its-break");
        yield* Console.log(copy);
        const [line] = yield* Effect.promise(() => once(process.stdin, "data"));
        const [folders = 0, left = 0] = String(line).split(" ").map(Number);
        fill(copy, folders);
        yield* Deferred.succeed(filled, { copy, left });
      }),
    );
    const death = Deferred.await(filled).pipe(Effect.flatMap(dieHalfway));
    yield* Effect.all([run, death], { concurrency: "unbounded" });
  }).pipe(Effect.provide(NodeServices.layer)),
);
