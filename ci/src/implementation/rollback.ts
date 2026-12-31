import { Clock, Console, Effect, Option } from "effect";
import { DeployRefused, type DeployRecord, type RollbackRequest } from "../contracts/deploy.ts";
import { activateVersion, activeVersion } from "./cloudflare.ts";
import { probe } from "./probe.ts";
import { latestServing, previousServing, servingRecordFor, writeRecord } from "./records.ts";
import { isoNow, makePhases, runUrl } from "./run.ts";
import { deployments } from "./worker-plan.ts";

export const nextSteps = (from: string) =>
  `Revert ${from} on the deploy branch next: the next deploy ships whatever the branch holds. If ${from} itself is fine and only a setting was wrong, correct the setting and start the deploy workflow by hand instead: a run that a push started may leave Workers on the older version, because alchemy's state still describes ${from}.`;

export const rollbackTo = (target: DeployRecord, from: string) =>
  Effect.gen(function* () {
    const startedAtMillis = yield* Clock.currentTimeMillis;
    const phases = yield* makePhases;
    const moves = yield* phases.timed("rollback")(
      Effect.forEach(
        Object.entries(target.workers),
        ([id, worker]) =>
          Effect.gen(function* () {
            if (worker.script === undefined || worker.version === undefined) return [];
            if ((yield* activeVersion(worker.script)) === worker.version) return [];
            yield* activateVersion(
              worker.script,
              worker.version,
              `rollback ${from} -> ${target.commit}`,
            );
            return [id];
          }),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((moved) => moved.flat())),
    );
    const served = yield* phases.timed("probe")(
      probe(target.stage, deployments(target.workers), {
        timeoutSeconds: 120,
        since: startedAtMillis,
      }),
    );
    const record: DeployRecord = {
      ...target,
      outcome: "rolled-back",
      landedAt: null,
      startedAt: new Date(startedAtMillis).toISOString(),
      servingAt: new Date(served.servingAt).toISOString(),
      finishedAt: yield* isoNow,
      phases: yield* phases.all,
      alchemy: null,
      probe: served.result,
      objects: null,
      failure: null,
      rollbackOf: from,
      supersededBy: null,
      runUrl: yield* runUrl,
    };
    yield* phases.timed("record")(writeRecord(record));
    yield* Console.log(
      `Rolled ${target.stage} back from ${from} to ${target.commit}: ${moves.length} Workers re-activated (${moves.join(", ") || "none"}), serving after ${served.result.servingAfterSeconds}s. ` +
        nextSteps(from),
    );
    return { record: { ...record, phases: yield* phases.all }, moved: moves };
  });

export const rollback = (request: RollbackRequest) =>
  Effect.gen(function* () {
    const current = yield* latestServing(request.stage);
    if (Option.isNone(current))
      return yield* new DeployRefused({
        message: `${request.stage} has no deploy record to roll back from.`,
      });
    const target =
      request.to === null
        ? yield* previousServing(request.stage)
        : yield* servingRecordFor(request.stage, request.to);
    if (Option.isNone(target))
      return yield* new DeployRefused({
        message: `${request.stage} has no earlier serving record${request.to === null ? "" : ` for ${request.to}`}.`,
      });
    return (yield* rollbackTo(target.value, current.value.commit)).record;
  });
