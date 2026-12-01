import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (module: string) => `import { Effect, Logger } from "effect";
import { passWithCaller } from ${JSON.stringify(module)};

const run = async (caller, pass) => {
  const logged = [];
  const logger = Logger.make(({ message }) => logged.push(String(Array.isArray(message) ? message[0] : message)));
  const response = await Effect.runPromise(
    passWithCaller(caller, pass).pipe(Effect.provide(Logger.layer([logger]))),
  );
  return { status: response.status, logged };
};
const callerFails = await run(Effect.fail(new Error("no such member")), () => Effect.succeed(new Response("forwarded")));
const forwardDefects = await run(Effect.succeed({ id: "member" }), () => Effect.die(new Error("the app host's socket closed")));
const forwards = await run(Effect.succeed({ id: "member" }), () => Effect.succeed(new Response("forwarded", { status: 200 })));
console.log(JSON.stringify({ callerFails, forwardDefects, forwards }));
`;

const Outcome = Schema.Struct({ status: Schema.Number, logged: Schema.Array(Schema.String) });
const Results = Schema.Struct({ callerFails: Outcome, forwardDefects: Outcome, forwards: Outcome });

it.live(
  "Cloud's MCP pass-through names which step failed: a caller it cannot name, or a call it could not forward to the app, each recorded as what it is",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: path.resolve("apps/hosted/cloud"),
        prefix: ".pass-through-labels-probe-",
      });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(
        file,
        probe(path.resolve("apps/hosted/cloud/src/infrastructure/mcp-pass-through-caller.ts")),
      );
      const child = yield* processes.spawn(
        ChildProcess.make("bun", [file], { cwd: path.resolve("apps/hosted/cloud") }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(code, stderr).toBe(0);
      const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Results))(
        stdout.trim().split("\n").at(-1) ?? "",
      );
      expect(seen.callerFails.status).toBe(503);
      expect(seen.callerFails.logged).toEqual(["The MCP pass-through could not name its caller"]);
      expect(seen.forwardDefects.status).toBe(503);
      expect(seen.forwardDefects.logged).toEqual([
        "The MCP pass-through could not forward the call to the app",
      ]);
      expect(seen.forwards).toEqual({ status: 200, logged: [] });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);
