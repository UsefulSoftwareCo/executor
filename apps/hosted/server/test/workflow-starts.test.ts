import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { workflowStarts } from "../testing/workflow-starts.ts";
import declarations from "./workflow-starts.verifies.ts";

tests(declarations, {
  "starts-overlap": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowStarts;
        yield* host.connect;
        expect(yield* host.together(["one", "two"])).toEqual({
          atCommit: 2,
          starts: ["done", "done"],
          runs: 2,
        });
      }),
    { runs: 1 },
  ),
  "changes-and-starts-take-turns": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowStarts;
        yield* host.connect;
        const kept = { start: "done", saved: 1 };
        expect(yield* host.startFirst("remove account", "a")).toEqual({
          ...kept,
          change: "AccountWorkflowsActive",
        });
        yield* host.end("a");
        expect(yield* host.changeFirst("remove account", "b")).toEqual({
          start: "AccountNotFound",
          change: "done",
          saved: 0,
        });
        yield* host.connect;
        expect(yield* host.startFirst("remove app", "c")).toEqual({
          ...kept,
          change: "AppWorkflowsActive",
        });
        yield* host.end("c");
        expect(yield* host.changeFirst("activate", "d")).toEqual({
          start: "WorkflowFailure: conflict",
          change: "done",
          saved: 0,
        });
        expect(yield* host.changeFirst("activate back", "d")).toEqual({
          start: "WorkflowFailure: conflict",
          change: "done",
          saved: 0,
        });
        expect(yield* host.changeFirst("older server: activate", "e")).toEqual({
          start: "WorkflowFailure: conflict",
          change: "done",
          saved: 0,
        });
        expect(yield* host.changeFirst("remove app", "f")).toEqual({
          start: "AppNotFound",
          change: "done",
          saved: 0,
        });
      }),
    { runs: 1 },
  ),
  "app-changes-keep-their-place": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowStarts;
        yield* host.connect;
        expect(yield* host.startsNeverPause("activate", ["a", "b"], false)).toEqual({
          change: "done",
          starts: ["done", "WorkflowFailure: conflict"],
        });
      }),
    { runs: 1 },
  ),
  "overlapping-starts-leave-a-gap": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowStarts;
        yield* host.connect;
        expect(yield* host.startsNeverPause("older server: activate", ["a", "b"], true)).toEqual({
          change: "done",
          starts: ["done", "WorkflowFailure: conflict"],
        });
      }),
    { runs: 1 },
  ),
  "beside-an-older-server": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowStarts;
        yield* host.connect;
        expect(yield* host.together(["a", "c"])).toEqual({
          atCommit: 2,
          starts: ["done", "done"],
          runs: 2,
        });
        expect(yield* host.changeFirst("older server: start b", "b")).toEqual({
          start: "done",
          change: "done",
          saved: 1,
        });
      }),
    { runs: 1 },
  ),
  "one-run-per-key": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowStarts;
        yield* host.connect;
        expect(yield* host.together(["same", "same"])).toEqual({
          atCommit: 1,
          starts: ["done", "done"],
          runs: 1,
        });
      }),
    { runs: 1 },
  ),
});
