import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { faultyRegistry, type RegistryFault } from "../support/faulty-registry.ts";

const publish = (fault: RegistryFault, path: (url: string) => boolean) =>
  Effect.gen(function* () {
    const registry = yield* faultyRegistry(fault, path);
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "vendor-install-" });
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* processes.spawn(
      ChildProcess.make(
        "node",
        [
          "--import=./packages/apps-host/scripts/esbuild-in-node.mjs",
          "packages/apps-host/scripts/publish-vendor-sets.ts",
          directory,
        ],
        { extendEnv: true, env: { EXECUTOR_VENDOR_REGISTRY: registry.origin } },
      ),
    );
    const [log, exitCode] = yield* Effect.all(
      [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
      { concurrency: 2 },
    );
    return { log, exitCode, asked: (yield* registry.asked).filter(path) };
  });

const effectMetadata = (url: string) => url === "/effect" || url.startsWith("/effect?");
const effectTarball = (url: string) => /^\/effect\/-\/effect-[^/]+\.tgz$/u.test(url);

layer(NodeServices.layer)("Vendor set install", (it) => {
  it.effect(
    "a vendor set install whose registry request times out is tried again after a pause and the vendor sets are published",
    () =>
      Effect.gen(function* () {
        const run = yield* publish("stall-first", effectMetadata);
        expect(run.exitCode, run.log.slice(-2_000)).toBe(0);
        expect(
          run.asked.length,
          "effect's metadata was asked for again after the first request timed out",
        ).toBeGreaterThan(1);
      }).pipe(Effect.scoped),
    600_000,
  );

  it.effect(
    "a vendor set install the registry answers 404 fails at once, after one attempt, naming the 404",
    () =>
      Effect.gen(function* () {
        const run = yield* publish("not-found", effectTarball);
        expect(run.exitCode, "the publish fails").not.toBe(0);
        expect(run.log).toContain("answered HTTP 404");
        expect(run.log, "and names its single attempt").toContain("(1 attempt)");
        expect(run.asked.length, "the tarball was asked for once").toBe(1);
      }).pipe(Effect.scoped),
    600_000,
  );
});
