import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Option, Path, Result, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { macLauncherOutdated, stageMacLauncher } from "../src/implementation/mac-launcher.ts";
import declarations from "./mac-launcher.verifies.ts";

tests(declarations, {
  "sign-and-verify-before-install": property(
    { suffix: Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/u)) },
    ({ suffix }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
        const root = yield* fs.makeTempDirectoryScoped();
        const directory = path.join(root, "Executor Apps");
        const stub = path.join(root, "launcher-stub");
        const identifier = `com.usefulsoftware.executor.app.${suffix}`;
        const link = `executor://app/server/${suffix}`;
        const icon = Buffer.from([1, 2, 3]);
        yield* fs.makeDirectory(directory);
        yield* fs.writeFileString(stub, "standalone stub");
        for (const failure of ["sign", "verify", "none"]) {
          const steps: Array<string> = [];
          let staged = "";
          const result = yield* stageMacLauncher({
            directory,
            stub,
            name: "Time & Tide",
            icon,
            identifier,
            link,
            executorBundleId: Option.some("com.example.executor"),
          }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, {
              ...spawner,
              exitCode: (command) =>
                Effect.gen(function* () {
                  if (command._tag !== "StandardCommand")
                    return yield* Effect.die("Unexpected pipeline");
                  expect(command.command).toBe("/usr/bin/codesign");
                  const bundle = String(command.args.at(-1));
                  const contents = path.join(bundle, "Contents");
                  if (command.args.includes("--sign")) {
                    steps.push("sign");
                    staged = bundle;
                    expect(bundle.endsWith(".app")).toBe(true);
                    expect(path.dirname(path.dirname(bundle))).toBe(directory);
                    expect(command.args).toEqual([
                      "--force",
                      "--sign",
                      "-",
                      "--identifier",
                      identifier,
                      "--options",
                      "runtime",
                      "--timestamp=none",
                      bundle,
                    ]);
                    const plist = yield* fs.readFileString(path.join(contents, "Info.plist"));
                    expect(plist).toContain(
                      `<key>CFBundleIdentifier</key><string>${identifier}</string>`,
                    );
                    expect(plist).toContain(`<key>ExecutorAppLink</key><string>${link}</string>`);
                    expect(plist).toContain("Time &amp; Tide");
                    expect(
                      yield* fs.readFile(path.join(contents, "Resources", "icon.icns")),
                    ).toEqual(icon);
                    const executable = path.join(contents, "MacOS", "launcher");
                    expect(yield* fs.readFileString(executable)).toBe("standalone stub");
                    expect((yield* fs.stat(executable)).mode & 0o777).toBe(0o755);
                    expect(
                      yield* macLauncherOutdated(bundle).pipe(Effect.provideContext(services)),
                    ).toBe(true);
                    if (failure === "sign") return ChildProcessSpawner.ExitCode(1);
                    const seal = path.join(contents, "_CodeSignature");
                    yield* fs.makeDirectory(seal);
                    yield* fs.writeFileString(path.join(seal, "CodeResources"), "sealed");
                    yield* fs.writeFileString(executable, "signed launcher");
                  } else {
                    steps.push("verify");
                    expect(command.args).toEqual([
                      "--verify",
                      "--strict",
                      "--all-architectures",
                      staged,
                    ]);
                    if (failure === "verify") return ChildProcessSpawner.ExitCode(1);
                  }
                  return ChildProcessSpawner.ExitCode(0);
                }),
            }),
            Effect.tap((bundle) =>
              Effect.gen(function* () {
                expect(bundle).toBe(staged);
                expect(yield* macLauncherOutdated(bundle)).toBe(false);
                const executable = path.join(bundle, "Contents", "MacOS", "launcher");
                expect(yield* fs.readFileString(executable)).toBe("signed launcher");
                yield* fs.writeFileString(executable, "#!/bin/sh");
                expect(yield* macLauncherOutdated(bundle)).toBe(true);
              }),
            ),
            Effect.scoped,
            Effect.result,
          );
          expect(steps).toEqual(failure === "sign" ? ["sign"] : ["sign", "verify"]);
          if (failure === "none") expect(Result.isSuccess(result)).toBe(true);
          else
            expect(Result.isFailure(result) && result.failure).toMatchObject({
              _tag: "LauncherSignatureFailed",
              step: failure,
              exitCode: 1,
            });
          expect(yield* fs.readDirectory(directory)).toEqual([]);
          expect(yield* fs.readFileString(stub)).toBe("standalone stub");
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 5 },
  ),
});
