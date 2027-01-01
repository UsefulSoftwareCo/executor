import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { repositoryRecovery } from "../testing/repository-recovery.ts";
import { onBun, readsBack, recovered, type Kept } from "../testing/stored-source.ts";
import declarations from "./stored-source.verifies.ts";

const sizes = [4, 5, 8, 14].map((mebibytes) => mebibytes * 1024 * 1024);
const same = ({ wanted }: Kept) => ({
  wanted,
  created: wanted,
  deployed: wanted,
  answered: wanted,
  called: wanted,
});

tests(declarations, {
  "large-files-read-exactly": property(
    {},
    () =>
      Effect.gen(function* () {
        const onNode = yield* Effect.forEach(sizes, readsBack);
        expect(onNode).toEqual(onNode.map(same));
        expect(yield* onBun(sizes)).toEqual(onNode);
      }),
    { runs: 1 },
  ),
  "only-saved-apps-get-repositories": property(
    {},
    () =>
      Effect.gen(function* () {
        const { before, after, code, refusedCommit } = yield* repositoryRecovery;
        const pending = { repository: null, committed: false };
        expect(before).toEqual([pending, pending]);
        expect(refusedCommit).toBe(true);
        expect(after).toEqual([{ repository: code, committed: true }, pending]);
      }),
    { runs: 1 },
  ),
  "one-unreadable-app-stops-no-other": property(
    {
      apps: Schema.Array(
        Schema.Literals(["readable", "crashes", "crashes and fails", "not a source", "missing"]),
      ),
    },
    ({ apps }) =>
      Effect.gen(function* () {
        expect(yield* recovered(apps)).toEqual({
          finished: true,
          saved: apps.flatMap((app, index) => (app === "readable" ? [index] : [])),
          reported: apps.filter((app) => app.startsWith("crashes")).length,
        });
        expect(yield* recovered(["is stopped"])).toEqual({
          finished: false,
          saved: [],
          reported: 0,
        });
        expect(yield* recovered(["crashes and is stopped"])).toEqual({
          finished: false,
          saved: [],
          reported: 1,
        });
      }),
  ),
});
