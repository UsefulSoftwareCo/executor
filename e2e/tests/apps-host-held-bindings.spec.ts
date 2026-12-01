import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Full = Schema.NullOr(Schema.Struct({ bytes: Schema.Number, limit: Schema.Number }));
const Health = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Struct({ databaseFull: Full }),
});
const Deployed = Schema.Struct({ ok: Schema.Literal(true) });
const Handover = Schema.Struct({
  first: Deployed,
  second: Deployed,
  before: Health,
  afterDeploy: Health,
  afterRelease: Health,
});

const Rows = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      errorTag: Schema.NullOr(Schema.String),
    }),
  ),
});
const Restarted = Schema.Struct({ deployed: Deployed, calls: Rows });

const run = (scenario: string) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* processes.string(
      ChildProcess.make("node", ["packages/apps-host/testing/held-host.ts", scenario]),
    );
    return output.trim().split("\n").at(-1) ?? "";
  });

layer(NodeServices.layer, { excludeTestServices: true })(
  "The app host with its control plane held",
  (it) => {
    it.effect(
      "a full app's cleanup held at its event hand-over while a deploy brings the database under the limit marks nothing full once it resumes",
      () =>
        Effect.gen(function* () {
          const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Handover))(
            yield* run("cleanup-handover"),
          );
          expect(seen.before.value.databaseFull, "the first version is full").toMatchObject({
            bytes: 5000,
            limit: 1000,
          });
          expect(
            seen.afterDeploy.value.databaseFull,
            "the new version's database is under the limit once it is deployed",
          ).toBeNull();
          expect(
            seen.afterRelease.value.databaseFull,
            "the earlier version's cleanup, resumed after the deploy, does not mark the new version full",
          ).toBeNull();
        }),
    );

    it.effect(
      "an alarm held at its event hand-over while the app's settings restart its copy ends without a crashed wake or a failed status check",
      () =>
        Effect.gen(function* () {
          const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Restarted))(
            yield* run("restart-under-alarm"),
          );
          expect(
            seen.calls.value
              .filter(
                (row) =>
                  (row.kind === "wake" && row.outcome === "crashed") ||
                  row.name === "status check failed",
              )
              .map((row) => `${row.kind} ${row.name} ${row.outcome} ${row.errorTag}`),
            "the alarm that resumes after the restart reaches the restarted copy, so no wake crashes and no status check fails",
          ).toEqual([]);
        }),
    );

    it.effect(
      "an earlier deployment's late record leaves the later deployment's events held until the later one is recorded",
      () =>
        Effect.gen(function* () {
          const seen = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                beforeLaterRecorded: Schema.Number,
                afterLaterRecorded: Schema.Number,
              }),
            ),
          )(yield* run("late-earlier-notification"));
          expect(
            seen.beforeLaterRecorded,
            "the earlier deployment's record does not release the later deployment's events",
          ).toBe(0);
          expect(
            seen.afterLaterRecorded,
            "once the later deployment is recorded its events are handed over",
          ).toBeGreaterThan(0);
        }),
    );

    it.effect(
      "a candidate whose copy answers another build is refused before it migrates, and the version kept running and its database state stay as they were",
      () =>
        Effect.gen(function* () {
          const seen = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                candidate: Schema.Struct({ ok: Schema.Boolean }),
                running: Schema.Struct({ build: Schema.String }),
                health: Health,
                calls: Schema.Struct({
                  ok: Schema.Literal(true),
                  value: Schema.Array(
                    Schema.Struct({ kind: Schema.String, version: Schema.NullOr(Schema.String) }),
                  ),
                }),
              }),
            ),
          )(yield* run("wrong-build-candidate"));
          expect(seen.candidate.ok, "the candidate is refused").toBe(false);
          expect(seen.running.build, "the earlier version keeps running").toBe("bld_kept");
          expect(
            seen.calls.value.filter(
              (row) => row.kind === "migrate" && row.version === "bld_candidate",
            ),
            "the candidate's migrations never ran",
          ).toEqual([]);
          expect(
            seen.health.value.databaseFull,
            "the candidate's reported database size is not applied",
          ).toBeNull();
        }),
    );

    it.effect(
      "a quiet app whose event hand-over was refused keeps its retry when its copy is let go as idle, and the event is handed over on that retry",
      () =>
        Effect.gen(function* () {
          const seen = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ handedOver: Schema.Number })),
          )(yield* run("idle-keeps-outbox-retry"));
          expect(
            seen.handedOver,
            "the refused hand-over and the retry after the copy was let go: the event is not left in the outbox",
          ).toBe(2);
        }),
    );

    it.effect(
      "a full app whose cleanup fails and whose stored wake is overdue tries the cleanup once in the next seconds, not at alarm speed",
      () =>
        Effect.gen(function* () {
          const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Restarted))(
            yield* run("failed-cleanup-paced"),
          );
          expect(
            seen.calls.value.filter((row) => row.name === "database cleanup failed").length,
            "a failed cleanup waits for its retry deadline before it tries again",
          ).toBe(1);
        }),
    );
  },
);
