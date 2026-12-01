import { expect } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { hostProcesses, openFiles, processGroupPids } from "./host-processes.ts";
import { openFilesFromWindows } from "./local-workflow-engines.ts";
import { serverProcessFile } from "./managed-server.ts";

const wakeBook = "executor-apps-host-wakes";

export const appsHostWorkerd = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { processGroup } = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
    )(yield* fs.readFileString(`${directory}/${serverProcessFile}`));
    const ours = yield* processGroupPids(processGroup);
    const workerds = (yield* hostProcesses).filter(
      (entry) => entry.command === "workerd" && ours.has(String(entry.pid)),
    );
    const found: Array<number> = [];
    if (process.platform === "win32") {
      const store = path.join(directory, "data", "apps-host");
      const books = (yield* fs.readDirectory(store, { recursive: true }))
        .filter((name) => name.includes(wakeBook))
        .map((name) => path.join(store, name));
      const holders = yield* openFilesFromWindows(books);
      for (const entry of workerds) if (holders.has(String(entry.pid))) found.push(entry.pid);
    } else {
      const store = `${directory}/data/apps-host/`;
      for (const entry of workerds) {
        const files = yield* openFiles(entry.pid);
        if (files.some((file) => file.includes(store) && file.includes(wakeBook)))
          found.push(entry.pid);
      }
    }
    expect(found, "one workerd holds the app host's wake book").toHaveLength(1);
    return found[0]!;
  });
