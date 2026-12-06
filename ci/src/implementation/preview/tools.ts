import { createHash } from "node:crypto";
import { join } from "node:path";
import { Effect, FileSystem } from "effect";
import { HttpClient } from "effect/http";
import { type PinnedTool, PreviewFailed, pinnedTools } from "../../contracts/preview.ts";
import { toolsRoot } from "./layout.ts";
import { runChecked } from "./run.ts";

export const toolPath = (tool: PinnedTool) => {
  const pin = pinnedTools[tool];
  return join(toolsRoot(), `${tool}-${pin.version}`, pin.executable);
};

const install = (tool: PinnedTool) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const http = HttpClient.followRedirects(yield* HttpClient.HttpClient, 5);
    const pin = pinnedTools[tool];
    const failed = (detail: string) => new PreviewFailed({ step: `install ${tool}`, detail });
    const target = toolPath(tool);
    const directory = join(toolsRoot(), `${tool}-${pin.version}`);
    const staging = `${directory}.partial`;
    yield* fs.remove(staging, { recursive: true, force: true });
    yield* fs.makeDirectory(staging, { recursive: true });
    const response = yield* http.get(pin.url).pipe(Effect.mapError((e) => failed(e.message)));
    if (response.status !== 200) return yield* failed(`download answered ${response.status}`);
    const bytes = new Uint8Array(
      yield* response.arrayBuffer.pipe(Effect.mapError((e) => failed(e.message))),
    );
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== pin.sha256)
      return yield* failed(`checksum mismatch: expected ${pin.sha256}, got ${digest}`);
    if (pin.archive === "binary") {
      yield* fs.writeFile(join(staging, pin.executable), bytes, { mode: 0o755 });
    } else {
      const archive = join(staging, "download.tar.gz");
      yield* fs.writeFile(archive, bytes);
      yield* runChecked(`unpack ${tool}`, "tar", ["-xzf", archive, "-C", staging, pin.executable]);
      yield* fs.remove(archive);
      yield* fs.chmod(join(staging, pin.executable), 0o755);
    }
    yield* fs.remove(directory, { recursive: true, force: true });
    yield* fs.rename(staging, directory);
    return target;
  }).pipe(
    Effect.mapError((error) =>
      error instanceof PreviewFailed
        ? error
        : new PreviewFailed({ step: `install ${tool}`, detail: error.message }),
    ),
  );

export const ensureTool = (tool: PinnedTool) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const target = toolPath(tool);
    const present = yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false));
    if (present) return target;
    if (process.platform !== "linux" || process.arch !== "x64")
      return yield* new PreviewFailed({
        step: `install ${tool}`,
        detail: `only linux-x64 is pinned; this is ${process.platform}-${process.arch}`,
      });
    yield* Effect.logInfo(`Installing ${tool} ${pinnedTools[tool].version} to ${target}`);
    return yield* install(tool);
  });

export const toolInstalled = (tool: PinnedTool) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.exists(toolPath(tool)).pipe(Effect.orElseSucceed(() => false));
  });
