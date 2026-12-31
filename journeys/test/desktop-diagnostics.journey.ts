import { expect } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { exportFails, showFolder } from "../src/journeys/desktop-diagnostics.ts";
import { startLocally } from "./support/desktop.ts";

journey(showFolder, ({ desktop }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* startLocally(desktop);
    yield* desktop.checkpoint("help-menu", desktop.menu.at(["Help"]));
    yield* desktop.menu.choose(["Help", "Show diagnostics folder"]);
    const opened = yield* desktop.systemOpen;
    const folder = path.join(desktop.dataDirectory, "diagnostics");
    expect(opened).toBe(folder);
    expect(yield* fs.readDirectory(folder)).toContain("executor-desktop.jsonl");
  }),
);

journey(exportFails, ({ desktop }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* startLocally(desktop);
    yield* fs.chmod(desktop.downloads, 0o555);
    yield* desktop.menu.choose(["Help", "Export diagnostics…"]);
    const failed = yield* desktop.dialog;
    yield* desktop.checkpoint("failed", failed);
    yield* failed.answer("OK");
    expect(yield* fs.readDirectory(desktop.downloads)).toEqual([]);
    expect((yield* fs.readDirectory(desktop.home)).filter((name) => name.endsWith(".zip"))).toEqual(
      [],
    );
  }),
);
