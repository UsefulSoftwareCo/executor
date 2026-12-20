import { Clock, Console, Effect, Option } from "effect";
import { DeployRefused, type DeployRecord, type RollbackRequest } from "../contracts/deploy.ts";
import { activateVersion, activeVersion } from "./cloudflare.ts";
import { probe } from "./probe.ts";
import { latestServing, previousServing, servingRecordFor, writeRecord } from "./records.ts";
import { isoNow, makePhases, runUrl } from "./run.ts";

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
      probe(
        target.stage,
        Object.fromEntries(
          Object.entries(target.workers).map(([id, worker]) => [id, worker.release]),
        ),
        { timeoutSeconds: 120, since: startedAtMillis },
      ),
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
        `Revert ${from} on the deploy branch next: alchemy's state still describes ${from}, and the next deploy from the branch ships whatever it holds.`,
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
