import { Clock, Console, Effect, FileSystem, Option, Path } from "effect";
import { workersDirectory } from "@executor-js/hosted-cloud/deploy-bundles";
import { DeployRefused, VersionsRefused } from "../contracts/deploy.ts";
import { readManifest } from "./bundles.ts";
import { uploadVersion, versionBindings } from "./cloudflare.ts";
import { latestServing } from "./records.ts";

const contentType = (file: string) =>
  file.endsWith(".wasm")
    ? "application/wasm"
    : /\.m?js$/u.test(file)
      ? "application/javascript+module"
      : "application/octet-stream";

export type VersionCheck = {
  readonly worker: string;
  readonly script: string;
  readonly seconds: number;
  readonly bytes: number;
} & (
  | { readonly accepted: true; readonly version: string }
  | { readonly accepted: false; readonly errors: ReadonlyArray<string> }
);

export const checkVersions = (request: {
  readonly stage: string;
  readonly bundles: string;
  readonly label: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.resolve(request.bundles);
    const manifest = yield* readManifest(directory);
    const serving = yield* latestServing(request.stage);
    if (Option.isNone(serving))
      return yield* new DeployRefused({
        message: `${request.stage} has no serving record; deploy it once before checking versions against it.`,
      });
    const changed = Object.entries(manifest.workers).flatMap(([id, worker]) => {
      const current = serving.value.workers[id];
      return current?.script !== undefined &&
        current.version !== undefined &&
        current.hash.split("+")[0] !== worker.hash
        ? [{ id, worker, script: current.script, version: current.version }]
        : [];
    });
    const checks = yield* Effect.forEach(
      changed,
      ({ id, worker, script, version }) =>
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis;
          const bound = yield* versionBindings(script, version);
          const root = path.join(directory, workersDirectory, id);
          const files = (yield* fs.readDirectory(root, { recursive: true }))
            .filter((file) => !file.endsWith(".map"))
            .toSorted();
          const form = new FormData();
          form.set(
            "metadata",
            JSON.stringify({
              main_module: worker.main,
              compatibility_date: worker.compatibility.date,
              compatibility_flags: worker.compatibility.flags,
              bindings: bound.map((binding) => ({ type: "inherit", name: binding.name })),
              keep_assets: true,
              annotations: { "workers/message": request.label },
            }),
          );
          for (const file of files) {
            if ((yield* fs.stat(path.join(root, file))).type !== "File") continue;
            const content = yield* fs.readFile(path.join(root, file));
            form.append(
              file,
              new Blob([new Uint8Array(content)], { type: contentType(file) }),
              file,
            );
          }
          const outcome = yield* uploadVersion(script, form);
          const seconds = Math.round((yield* Clock.currentTimeMillis) - started) / 1000;
          return outcome.accepted
            ? ({
                worker: id,
                script,
                seconds,
                bytes: worker.bytes,
                accepted: true,
                version: outcome.version,
              } satisfies VersionCheck)
            : ({
                worker: id,
                script,
                seconds,
                bytes: worker.bytes,
                accepted: false,
                errors: [`HTTP ${outcome.status}`, ...outcome.errors],
              } satisfies VersionCheck);
        }),
      { concurrency: "unbounded" },
    );
    for (const check of checks)
      yield* Console.log(
        check.accepted
          ? `${check.worker}: Cloudflare accepted version ${check.version} in ${check.seconds}s (not deployed).`
          : `${check.worker}: Cloudflare refused the upload: ${check.errors.join("; ")}`,
      );
    if (changed.length === 0)
      yield* Console.log(`No Worker differs from what ${request.stage} serves; nothing to upload.`);
    const refused = checks.filter((check) => !check.accepted);
    if (refused.length > 0)
      return yield* new VersionsRefused({
        message: `Cloudflare refused ${refused.map((check) => check.worker).join(", ")}; a deploy of this tree would fail.`,
      });
    return checks;
  });
