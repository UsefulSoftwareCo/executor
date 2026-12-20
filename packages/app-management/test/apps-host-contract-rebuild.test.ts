import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { appFiles, withContractRebuildHost } from "../testing/apps-host-contract-rebuild.ts";
import declarations from "./apps-host-contract-rebuild.verifies.ts";

const body = (label: string) => `export const app = ${JSON.stringify(label)};\n`;

tests(declarations, {
  "contract-rebuild-report-deploys-nothing": property(
    {},
    () =>
      withContractRebuildHost(
        (host) =>
          Effect.gen(function* () {
            const v1 = yield* host.deployed({
              name: "notes",
              files: appFiles("notes", body("notes")),
              description: { contractVersion: 1 },
              keep: true,
            });
            const unnamed = yield* host.deployed({
              name: "tasks",
              files: appFiles("tasks", body("tasks")),
              description: {},
              keep: true,
            });
            const v2 = yield* host.deployed({
              name: "board",
              files: appFiles("board", body("board")),
              description: { contractVersion: 2 },
              keep: true,
            });
            const lost = yield* host.deployed({
              name: "lost",
              files: appFiles("lost", body("lost")),
              description: { contractVersion: 1 },
              keep: false,
            });

            const report = yield* host.dataStep("report", "all");
            expect(report.outcomes).toEqual({
              [v1.app]: "rebuild",
              [unnamed.app]: "rebuild",
              [v2.app]: "current",
              [lost.app]: "source-missing",
            });
            expect(host.rebuilds).toEqual([]);
            for (const deployed of [v1, unnamed, v2, lost])
              expect((yield* host.active(deployed.app))?.deployment).toBe(deployed.deployment);
          }),
        { builtContract: 2 },
      ),
    { runs: 1 },
  ),
  "contract-rebuild-applies-once-from-kept-source": property(
    {},
    () =>
      withContractRebuildHost(
        (host) =>
          Effect.gen(function* () {
            const notesFiles = appFiles("notes", body("notes"));
            const tasksFiles = appFiles("tasks", body("tasks"));
            const v1 = yield* host.deployed({
              name: "notes",
              files: notesFiles,
              description: { contractVersion: 1 },
              keep: true,
            });
            const unnamed = yield* host.deployed({
              name: "tasks",
              files: tasksFiles,
              description: {},
              keep: true,
            });
            const v2 = yield* host.deployed({
              name: "board",
              files: appFiles("board", body("board")),
              description: { contractVersion: 2 },
              keep: true,
            });

            const unscoped = yield* host.dataStep("apply", "");
            expect(unscoped.outcomes).toEqual({
              [v1.app]: "out-of-scope",
              [unnamed.app]: "out-of-scope",
              [v2.app]: "current",
            });
            expect(host.rebuilds).toEqual([]);

            const applied = yield* host.dataStep("apply", "all");
            expect(applied.outcomes).toEqual({
              [v1.app]: "rebuilt",
              [unnamed.app]: "rebuilt",
              [v2.app]: "current",
            });
            expect(host.rebuilds.toSorted((a, b) => (a.app < b.app ? -1 : 1))).toEqual(
              [
                { app: v1.app, from: v1.deployment },
                { app: unnamed.app, from: unnamed.deployment },
              ].toSorted((a, b) => (a.app < b.app ? -1 : 1)),
            );
            const notes = yield* host.active(v1.app);
            expect(notes?.deployment).not.toBe(v1.deployment);
            expect(notes?.contractVersion).toBe(2);
            expect(notes?.files).toEqual(notesFiles);
            const tasks = yield* host.active(unnamed.app);
            expect(tasks?.deployment).not.toBe(unnamed.deployment);
            expect(tasks?.contractVersion).toBe(2);
            expect(tasks?.files).toEqual(tasksFiles);
            expect((yield* host.active(v2.app))?.deployment).toBe(v2.deployment);

            const again = yield* host.dataStep("apply", "organization:acme");
            expect(again.run).not.toBe(applied.run);
            expect(again.outcomes).toEqual({
              [v1.app]: "current",
              [unnamed.app]: "current",
              [v2.app]: "current",
            });
            expect(host.rebuilds).toHaveLength(2);
            expect((yield* host.active(v1.app))?.deployment).toBe(notes?.deployment);
          }),
        { builtContract: 2 },
      ),
    { runs: 1 },
  ),
});
