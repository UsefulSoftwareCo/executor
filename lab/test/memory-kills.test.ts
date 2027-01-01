import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema } from "effect";
import {
  containerLoss,
  markMemoryKills,
  memoryKillsSince,
} from "../src/implementation/memory-kills.ts";
import declarations from "./memory-kills.verifies.ts";

const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }));
const events = (kills: number, groupKills: number) =>
  `low 0\nhigh 0\nmax 572\noom ${kills + 1}\noom_kill ${kills}\noom_group_kill ${groupKills}\nsock_throttled 0\n`;

tests(declarations, {
  "reads-the-runs-own-cgroup": property(
    {
      layout: Schema.Literals(["own", "root", "v1", "hidden"]),
      before: Count,
      during: Count,
      elsewhere: Count,
      groupKills: Count,
      lost: Schema.Boolean,
    },
    ({ layout, before, during, elsewhere, groupKills, lost }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "memory-kills-" });
        const proc = path.join(root, "proc");
        const cgroups = path.join(root, "cgroup");
        const cgroup = layout === "root" ? "/" : "/user.slice/session-33.scope";
        const own = path.join(cgroups, cgroup);
        const sibling = path.join(cgroups, "user.slice", "session-34.scope");
        for (const directory of [path.join(proc, "self"), own, sibling])
          yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(
          path.join(proc, "self", "cgroup"),
          layout === "v1"
            ? "5:memory:/user.slice\n1:name=systemd:/user.slice/session-33.scope\n"
            : `0::${cgroup}\n`,
        );
        const write = (inRun: number, outside: number) =>
          Effect.gen(function* () {
            if (layout === "own") {
              yield* fs.writeFileString(path.join(own, "memory.events"), events(inRun, groupKills));
              yield* fs.writeFileString(path.join(own, "memory.events.local"), events(0, 0));
            }
            yield* fs.writeFileString(path.join(sibling, "memory.events"), events(outside, 0));
            yield* fs.writeFileString(
              path.join(proc, "vmstat"),
              `nr_free_pages 4096\noom_kill ${inRun + outside}\n`,
            );
          });
        yield* write(before, 7);
        const mark = markMemoryKills(proc, cgroups);
        yield* write(before + during, 7 + elsewhere);
        const counted = layout === "own" ? during : during + elsewhere;
        const kills = memoryKillsSince(mark);
        expect(kills.count).toBe(counted);
        expect(kills.places).toEqual(
          counted === 0
            ? []
            : [
                layout === "own"
                  ? `${counted} in the run's own cgroup ${cgroup}, which holds every journey of the run`
                  : `${counted} anywhere on this machine, counted in ${path.join(proc, "vmstat")} because this run has no cgroup of its own to read`,
              ],
        );
        if (!lost) return;
        yield* fs.remove(
          layout === "own" ? path.join(own, "memory.events") : path.join(proc, "vmstat"),
        );
        expect(() => memoryKillsSince(mark)).toThrow("can no longer be read");
        if (layout !== "own" && process.platform === "linux")
          expect(() => markMemoryKills(proc, cgroups)).toThrow("none could be seen");
      }).pipe(Effect.provide(NodeServices.layer)),
  ),
  "a-container-lost-to-memory": property(
    {
      ExitCode: Schema.Literals([0, 1, 137, 143]),
      OOMKilled: Schema.Boolean,
      reachedLimit: Schema.Boolean,
    },
    ({ ExitCode, OOMKilled, reachedLimit }) =>
      Effect.sync(() => {
        const loss = containerLoss(
          { ExitCode, OOMKilled },
          { reachedLimit, dockerSentSigkill: false },
        );
        if (OOMKilled) expect(loss).toBe("flagged");
        else if (ExitCode === 137) expect(loss).toBe("suspected");
        else expect(loss).toBeUndefined();
      }),
  ),
  "only-the-runs-own-stop-explains-a-sigkill": property(
    { reachedLimit: Schema.Boolean, dockerSentSigkill: Schema.Boolean },
    ({ reachedLimit, dockerSentSigkill }) =>
      Effect.sync(() => {
        const loss = containerLoss(
          { ExitCode: 137, OOMKilled: false },
          { reachedLimit, dockerSentSigkill },
        );
        expect(loss).toBe(reachedLimit && dockerSentSigkill ? undefined : "suspected");
      }),
  ),
});
