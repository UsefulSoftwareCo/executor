import { AppId, OwnerId, VersionId, type SourceFiles } from "@executor-js/sdk/core";
import { Array as Arr, Clock, Effect, Option, Schema } from "effect";
import { Hex } from "effect/encoding";
import { SqlClient } from "effect/sql";
import type {
  CatalogFollowOutcome,
  CatalogMove,
  CatalogMoveBegun,
} from "../contracts/catalog-follow.ts";
import {
  CatalogUpdatesControl,
  catalogUpdatesName,
  catalogUpdateWaitMs,
  type CatalogAppUpdates,
  type CatalogUpdatesSettings,
  type CatalogUpdatesTick,
} from "../contracts/catalog-updates.ts";
import {
  followCatalogRelease,
  recoverCatalogMove,
  undoCatalogMove,
  type CatalogFollowHost,
} from "./catalog-follow.ts";
import { readCatalogList, readCatalogSource, readCatalogUpdates } from "./catalog-update-list.ts";

const steps = "private_hosted_data_steps";
const items = "private_hosted_data_step_items";
const pageSize = 500;
const sourceCharactersKept = 16 * 1024 * 1024;
const attempts = 5;
const recoveries = 5;
const started = "started";
const open = "open";
const moves = "moves";
const settled = "settled";

const troubled: ReadonlyArray<string> = ["failed", "build-failed", "unfinished"];
const again: ReadonlyArray<string> = ["conflict", "failed", "unfinished", "stopped"];
const mayEnd: ReadonlyArray<string> = [
  "source-differs",
  "held",
  "edited",
  "unknown-version",
  "not-followed",
  "version-chosen",
  "background-work",
  "undeployed",
];
const lookAgainMs = 24 * 60 * 60 * 1000;
const withoutBuild: ReadonlyArray<string> = [
  "held",
  "edited",
  "unknown-version",
  "not-followed",
  "not-catalog",
  "current",
  "turned-off",
];
const restMs = 60 * 60 * 1000;
const skips = ["turned-off", "unopened", "not-listed", "waiting"] as const;
const earlier = "earlier ";
const mayNoteOver = (noted: string | undefined) =>
  noted === undefined || skips.some((skip) => skip === noted) || noted.startsWith(earlier);
const appsPerSpan = 100;

const Cursor = Schema.Array(Schema.Struct({ cursor: Schema.NullOr(Schema.String) }));
const Count = Schema.Array(Schema.Struct({ count: Schema.Number }));
const Listed = Schema.Array(
  Schema.Struct({
    id: AppId,
    owner: OwnerId,
    package: Schema.String,
    reference: Schema.String,
    off: Schema.Boolean,
    unopened: Schema.Boolean,
  }),
);
const Judged = Schema.Array(
  Schema.Struct({
    run: Schema.String,
    item: Schema.String,
    outcome: Schema.String,
    pass: Schema.Int,
  }),
);
const Opened = Schema.Array(
  Schema.Struct({ item: AppId, owner: OwnerId, outcome: Schema.String, pass: Schema.Int }),
);
const Item = Schema.Array(Schema.Struct({ outcome: Schema.String, pass: Schema.Int }));
const Noted = Schema.Array(Schema.Struct({ item: Schema.String }));
const Owned = Schema.Array(Schema.Struct({ id: AppId, owner: OwnerId }));

const movedOutcome = ({ from, to }: CatalogMove) => `followed ${from} ${to}`;
const moveOf = (outcome: string): CatalogMove | undefined => {
  const [word, from, to] = outcome.split(" ");
  return word === "followed" && from !== undefined && to !== undefined
    ? { from: VersionId.make(from), to: VersionId.make(to) }
    : undefined;
};

interface Begun extends CatalogMoveBegun {
  readonly run: string;
  readonly step: string;
}
const begunOutcome = ({ from, to, digest, run, step }: Begun) =>
  `${started} ${from} ${to} ${digest} ${run} ${step}`;
const begunOf = (outcome: string): Begun | undefined => {
  const [word, from, to, digest, run, ...step] = outcome.split(" ");
  return word === started &&
    from !== undefined &&
    to !== undefined &&
    digest !== undefined &&
    run !== undefined
    ? { from: VersionId.make(from), to: VersionId.make(to), digest, run, step: step.join(" ") }
    : undefined;
};

type Release =
  | { readonly updates: CatalogAppUpdates }
  | { readonly skip: Extract<(typeof skips)[number], "not-listed" | "waiting"> };

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => Hex.encode(new Uint8Array(digest))),
  );

const movedIn = (step: string) => `moved:${step}`;

const shareOf = (app: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${catalogUpdatesName}:${app}`)),
  ).pipe(Effect.map((digest) => (new DataView(digest).getUint32(0) / 2 ** 32) * 100));

const inStep = (
  control: CatalogUpdatesControl,
  app: { readonly id: string; readonly owner: string },
) =>
  control.organizations?.includes(app.owner) === true ||
  control.apps?.some((id) => id === app.id) === true
    ? Effect.succeed(true)
    : control.percent === undefined || control.percent === 0
      ? Effect.succeed(false)
      : Effect.map(shareOf(app.id), (share) => share < (control.percent ?? 0));

export const catalogUpdatesTick = (host: CatalogFollowHost, settings: CatalogUpdatesSettings) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    let looked = 0;
    let handled = 0;
    let failed = 0;
    const tick = (status: CatalogUpdatesTick["status"], reason?: string): CatalogUpdatesTick => ({
      status,
      ...(reason === undefined ? {} : { reason }),
      looked,
      handled,
      failed,
    });
    const readControl = settings.control.pipe(
      Effect.map(Option.getOrUndefined),
      Effect.catch((error) =>
        Effect.logError("Catalog updates stopped: the control cannot be read", error).pipe(
          Effect.as(undefined),
        ),
      ),
    );
    const text = yield* readControl;
    const found =
      text === undefined
        ? Option.none()
        : Schema.decodeUnknownOption(Schema.fromJsonString(CatalogUpdatesControl))(text);
    if (text !== undefined && Option.isNone(found)) {
      yield* Effect.logError("Catalog updates stopped: the control is not valid");
      return tick("refused", "control");
    }
    if (Option.isNone(found) || found.value.mode === "stop") return tick("off");
    const control = found.value;
    const step = `step:${control.mode}:${control.step}`;

    const keep = (run: string) =>
      sql`insert into ${sql(steps)} (name, run, mode)
        values (${catalogUpdatesName}, ${run}, 'apply') on conflict do nothing`;
    const cursorOf = (run: string) =>
      keep(run).pipe(
        Effect.andThen(
          sql`select cursor from ${sql(steps)} where name = ${catalogUpdatesName} and run = ${run}`,
        ),
        Effect.flatMap(Schema.decodeUnknownEffect(Cursor)),
        Effect.map((rows) => rows[0]?.cursor ?? null),
      );
    const setCursor = (run: string, cursor: string | null) =>
      sql`update ${sql(steps)} set cursor = ${cursor}
        where name = ${catalogUpdatesName} and run = ${run}`;
    const record = (
      app: { readonly id: string; readonly owner: string },
      entries: Arr.NonEmptyReadonlyArray<readonly [run: string, outcome: string, pass: number]>,
    ) =>
      sql`insert into ${sql(items)} ${sql.insert(
        Arr.map(entries, ([run, outcome, pass]) => ({
          name: catalogUpdatesName,
          run,
          item: app.id,
          owner: app.owner,
          outcome,
          pass,
        })),
      )}
        on conflict (name, run, item) do update set outcome = excluded.outcome, pass = excluded.pass`;
    const note = (
      notes: ReadonlyArray<{
        readonly app: { readonly id: string; readonly owner: string };
        readonly reason: string;
      }>,
    ) =>
      Effect.gen(function* () {
        if (!Arr.isReadonlyArrayNonEmpty(notes)) return;
        const written = yield* sql`insert into ${sql(items)} ${sql.insert(
          Arr.map(notes, ({ app, reason }) => ({
            name: catalogUpdatesName,
            run: step,
            item: app.id,
            owner: app.owner,
            outcome: reason,
            pass: 1,
          })),
        )}
          on conflict (name, run, item) do update set outcome = excluded.outcome
            where ${sql.in(`${items}.outcome`, [...skips])}
              or ${sql(`${items}.outcome`)} like ${`${earlier}%`}
          returning item`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Noted)));
        const kept = new Set(written.map(({ item }) => item));
        const now = notes.filter(({ app }) => kept.has(app.id));
        for (const [reason, noted] of Object.entries(Arr.groupBy(now, (each) => each.reason)))
          for (const some of Arr.chunksOf(noted, appsPerSpan))
            yield* Effect.void.pipe(
              Effect.withSpan("apps.catalog_updates.skipped", {
                attributes: {
                  "apps.catalog_updates.step": control.step,
                  "apps.catalog_updates.reason": reason,
                  "apps.catalog_updates.count": some.length,
                  "apps.catalog_updates.apps": some.map(({ app }) => app.id).join(" "),
                },
              }),
            );
      });
    const drop = (run: string, app: { readonly id: string }) =>
      sql`delete from ${sql(items)}
        where name = ${catalogUpdatesName} and run = ${run} and item = ${app.id}`;
    const outcomeIn = (run: string, app: string) =>
      sql`select outcome, pass from ${sql(items)}
        where name = ${catalogUpdatesName} and run = ${run} and item = ${app}`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Item)),
        Effect.map((rows) => rows[0]),
      );
    const tally = (run: string, outcomes: ReadonlyArray<string>) =>
      sql`select count(*)::integer as count from ${sql(items)}
        where name = ${catalogUpdatesName} and run = ${run}
          and ${sql.in("outcome", [...outcomes])}`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Count)),
        Effect.map((rows) => rows[0]?.count ?? 0),
      );
    const timeLeft = Clock.currentTimeMillis.pipe(Effect.map((now) => now < settings.deadline));

    const holder = crypto.randomUUID();
    const claimed = yield* keep("tick").pipe(
      Effect.andThen(
        sql`update ${sql(steps)} set lease_until = now() + interval '5 minutes', cursor = ${holder}
          where name = ${catalogUpdatesName} and run = 'tick'
            and (lease_until is null or lease_until < now()) returning name`,
      ),
    );
    if (claimed.length === 0) return tick("off", "another tick is running");
    const release = sql`update ${sql(steps)} set lease_until = null
      where name = ${catalogUpdatesName} and run = 'tick' and cursor = ${holder}`;
    const stillHolds = sql`update ${sql(steps)} set lease_until = now() + interval '5 minutes'
      where name = ${catalogUpdatesName} and run = 'tick' and cursor = ${holder}
      returning name`.pipe(Effect.map((rows) => rows.length > 0));
    const unchanged = readControl.pipe(
      Effect.flatMap((now) => (now === text ? stillHolds : Effect.succeed(false))),
    );

    const opened = sql`select item, owner, outcome, pass from ${sql(items)}
      where name = ${catalogUpdatesName} and run = ${open} order by item`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Opened)),
    );

    const work = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const end = (
        app: { readonly id: AppId; readonly owner: OwnerId },
        begun: Begun,
        result: string,
        pass: number,
      ) =>
        record(app, [
          [begun.run, mayEnd.includes(result) ? `${result} ${now}` : result, pass],
          [begun.step, result === "gave up" ? "failed" : result, 1],
          ...(result === "followed"
            ? ([
                [moves, movedOutcome(begun), pass],
                [movedIn(begun.step), result, 1],
              ] as const)
            : []),
        ]).pipe(Effect.andThen(drop(open, app)), Effect.andThen(setCursor("rest", null)));

      let unsettled = 0;
      for (const { item, owner, outcome, pass } of yield* opened) {
        const app = { id: item, owner };
        const begun = begunOf(outcome);
        const ours = control.mode !== "report" && (yield* inStep(control, app));
        const exhausted = control.mode === "apply" && pass >= attempts + recoveries;
        if (begun === undefined || !ours || exhausted) {
          if (begun === undefined || begun.step === step) unsettled += 1;
          if (ours) {
            failed += 1;
            yield* Effect.logError("A catalog update cannot be settled; look at this app", {
              app: item,
            });
          } else
            yield* Effect.logWarning("A catalog update outside this step is unfinished", {
              app: item,
            });
          continue;
        }
        if (!(yield* timeLeft)) return tick("ran");
        const found = yield* recoverCatalogMove(host, {
          owner,
          app: item,
          begun,
          mayContinue: unchanged,
        });
        if (found === "stopped") return tick("stopped");
        handled += 1;
        if (found === "unfinished") {
          yield* record(app, [[open, outcome, pass + 1]]);
          if (begun.step === step) unsettled += 1;
          failed += 1;
          continue;
        }
        const result =
          found === "went-live"
            ? "followed"
            : found === "removed"
              ? found
              : pass >= attempts
                ? "gave up"
                : "stopped";
        if (control.mode === "put-back" && found === "not-live")
          yield* record(app, [[step, settled, 1]]);
        yield* end(app, begun, result, pass);
        if (result === "gave up")
          yield* Effect.logError("A catalog update never finished; look at this app", {
            app: item,
          });
      }

      if (control.mode === "put-back") {
        const wanted = control.apps ?? [];
        if (wanted.length === 0) return tick("ran");
        for (const id of wanted) {
          const [app] =
            yield* sql`select id, owner from ${sql("executor_apps")} where id = ${id}`.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Owned)),
            );
          const last = yield* outcomeIn(moves, id);
          const move = last === undefined ? undefined : moveOf(last.outcome);
          if (app === undefined || move === undefined) continue;
          if ((yield* outcomeIn(open, id)) !== undefined) continue;
          if ((yield* outcomeIn(step, id))?.outcome === settled) continue;
          if (!(yield* timeLeft)) return tick("ran");
          if (!(yield* unchanged)) return tick("stopped");
          const undone = yield* undoCatalogMove(host, {
            owner: app.owner,
            app: app.id,
            move,
            mayContinue: unchanged,
          });
          if (undone === "stopped") return tick("stopped");
          handled += 1;
          if (undone === "failed") failed += 1;
          yield* record(app, [
            [step, undone, 1],
            ...(undone === "failed" ? [] : [[moves, undone, 1] as const]),
          ]);
        }
        return tick("ran");
      }

      const seen = Number((yield* cursorOf("list")) ?? "0");
      const listed = yield* readCatalogList({
        feed: settings.feed,
        keys: settings.keys,
        now,
        newestSeen: Number.isFinite(seen) ? seen : Number.POSITIVE_INFINITY,
      }).pipe(Effect.result);
      if (listed._tag === "Failure") {
        yield* Effect.logError("Catalog updates stopped: the update list was refused", {
          reason: listed.failure.reason,
        });
        return tick("refused", listed.failure.reason);
      }
      const list = listed.success;
      yield* setCursor("list", String(list.signedAt));

      const same = yield* sha256(JSON.stringify([text, list.apps]));
      const [until, over] = ((yield* cursorOf("rest")) ?? "").split(" ");
      if (over === same && now < Number(until)) return tick("ran", "nothing to do");
      const rest = setCursor("rest", `${now + restMs} ${same}`);

      const releases = new Map<string, Release>();
      const releaseOf = (id: string) =>
        Effect.gen(function* () {
          const known = releases.get(id);
          if (known !== undefined) return known;
          const updates = Option.getOrUndefined(yield* readCatalogUpdates(settings.feed, list, id));
          const release: Release =
            updates === undefined
              ? { skip: "not-listed" }
              : updates.releasedAt + catalogUpdateWaitMs > now
                ? { skip: "waiting" }
                : { updates };
          releases.set(id, release);
          return release;
        });

      const sources = new Map<string, SourceFiles>();
      const sizeOf = (files: SourceFiles) =>
        files.reduce((total, file) => total + ("content" in file ? file.content.length : 0), 0);
      let kept = 0;
      const sourceOf = (id: string, updates: CatalogAppUpdates) =>
        Effect.gen(function* () {
          const known = sources.get(id);
          if (known !== undefined) return known;
          const files = yield* readCatalogSource(settings.feed, updates, id);
          sources.set(id, files);
          kept += sizeOf(files);
          for (const [oldest, dropped] of sources) {
            if (kept <= sourceCharactersKept || oldest === id) break;
            sources.delete(oldest);
            kept -= sizeOf(dropped);
          }
          return files;
        });

      const walk = `walk:${step}`;
      let [cursor = "", worked] = ((yield* cursorOf(walk)) ?? "").split(" ");
      let builds = 0;
      let troubles = yield* tally(step, troubled);
      let changed = (yield* tally(movedIn(step), ["followed"])) + unsettled;
      const folder = new URL("apps/", settings.feedUrl).href;
      while (yield* timeLeft) {
        const rows = yield* sql`select id, owner, coalesce(copied_from->>'name', '') as package,
            coalesce(copied_from->>'reference', '') as reference,
            copied_from->>'updates' is not distinct from 'false' as off,
            repository is null as unopened
          from executor_apps where id > ${cursor} order by id limit ${pageSize}`.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Listed)),
        );
        const chosen: Array<{
          readonly app: (typeof rows)[number];
          readonly id: string;
          readonly updates: CatalogAppUpdates;
          readonly run: string;
        }> = [];
        const skipped: Array<{
          readonly app: (typeof rows)[number];
          readonly reason: (typeof skips)[number];
        }> = [];
        for (const app of rows) {
          if (!app.reference.startsWith(folder)) continue;
          const id = app.reference.slice(folder.length).replace(/\.json$/u, "");
          if (`@executor.sh/${id}` !== app.package) continue;
          if (!(yield* inStep(control, app))) continue;
          if (app.off || app.unopened) {
            skipped.push({ app, reason: app.off ? "turned-off" : "unopened" });
            continue;
          }
          const release = yield* releaseOf(id);
          if ("skip" in release) {
            skipped.push({ app, reason: release.skip });
            continue;
          }
          const { updates } = release;
          const judged = `${id}:${list.apps[id] ?? ""}`;
          chosen.push({
            app,
            id,
            updates,
            run: control.mode === "report" ? `report:${judged}` : judged,
          });
        }
        const judgedBefore = new Map(
          chosen.length + skipped.length === 0
            ? []
            : (yield* sql`select run, item, outcome, pass from ${sql(items)}
                where name = ${catalogUpdatesName}
                  and ${sql.in("run", [...new Set([open, step, ...chosen.map(({ run }) => run)])])}
                  and ${sql.in(
                    "item",
                    [...chosen, ...skipped].map(({ app }) => app.id),
                  )}`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Judged)))).map(
                (row) => [`${row.run} ${row.item}`, row] as const,
              ),
        );
        const due: Array<(typeof chosen)[number] & { readonly pass: number }> = [];
        const passedOver: Array<{ readonly app: (typeof rows)[number]; readonly reason: string }> =
          [...skipped];
        for (const each of chosen) {
          looked += 1;
          if (control.mode === "apply" && judgedBefore.has(`${open} ${each.app.id}`)) {
            passedOver.push({ app: each.app, reason: `${earlier}unfinished` });
            continue;
          }
          const before = judgedBefore.get(`${each.run} ${each.app.id}`);
          const [last = "", at] = before?.outcome.split(" ") ?? [];
          const retried = again.includes(last);
          if (
            before !== undefined &&
            last !== "turned-off" &&
            !(retried && before.pass < attempts) &&
            !(mayEnd.includes(last) && now - Number(at) >= lookAgainMs)
          )
            passedOver.push({ app: each.app, reason: `${earlier}${last}` });
          else due.push({ ...each, pass: before !== undefined && retried ? before.pass + 1 : 1 });
        }
        const notes = passedOver.filter(({ app, reason }) => {
          const noted = judgedBefore.get(`${step} ${app.id}`)?.outcome;
          return noted !== reason && mayNoteOver(noted);
        });
        if (notes.length > 0) {
          if (!(yield* unchanged)) return tick("stopped");
          yield* note(notes);
        }
        for (const { app, id, updates, run, pass } of due) {
          if (!(yield* timeLeft) || builds >= control.pace) return tick("ran");
          if (!(yield* unchanged)) return tick("stopped");
          if (troubles >= control.failures) {
            yield* Effect.logError("Catalog updates stopped: too many apps failed in this step", {
              step: control.step,
              failures: control.failures,
            });
            return tick("halted", "failures");
          }
          if (control.mode === "apply" && changed >= control.most) {
            yield* rest;
            return tick("ran", "the step is complete");
          }
          const files = yield* sourceOf(id, updates);
          let begun: Begun | undefined;
          const outcome: CatalogFollowOutcome = yield* followCatalogRelease(
            { ...host, feed: settings.feedUrl },
            {
              owner: app.owner,
              app: app.id,
              mode: control.mode === "apply" ? "apply" : "report",
              release: {
                package: updates.package,
                files,
                digest: updates.digest,
                follows: new Set(updates.follows),
                holds: new Set(updates.holds),
              },
              starting: (move) =>
                Effect.suspend(() => {
                  begun = { ...move, run, step };
                  return record(app, [
                    [open, begunOutcome(begun), pass],
                    [step, "unfinished", 1],
                  ]);
                }).pipe(Effect.asVoid),
              mayContinue: unchanged,
            },
          );
          const counted = outcome === "stopped" ? pass - 1 : pass;
          let result: string = outcome;
          if (begun === undefined)
            yield* record(app, [
              [run, mayEnd.includes(outcome) ? `${outcome} ${now}` : outcome, counted],
              [step, outcome, 1],
            ]);
          else {
            const found =
              outcome === "followed"
                ? "went-live"
                : yield* recoverCatalogMove(host, { owner: app.owner, app: app.id, begun });
            result =
              found === "went-live"
                ? "followed"
                : found === "removed"
                  ? found
                  : found === "not-live" && outcome !== "unfinished"
                    ? outcome
                    : found === "not-live"
                      ? "failed"
                      : "unfinished";
            if (result !== "unfinished") yield* end(app, begun, result, counted);
          }
          if (!withoutBuild.includes(outcome)) builds += 1;
          handled += 1;
          if (troubled.includes(result)) {
            failed += 1;
            troubles += 1;
          }
          if (["followed", "unfinished"].includes(result)) changed += 1;
          if (outcome === "stopped") return tick("stopped");
        }
        const full = rows.length === pageSize;
        cursor = full ? (rows.at(-1)?.id ?? "") : "";
        if (handled > 0) worked = "worked";
        yield* setCursor(walk, full && worked !== undefined ? `${cursor} ${worked}` : cursor);
        if (!full) {
          if (worked === undefined) yield* rest;
          return tick("ran");
        }
      }
      return tick("ran");
    });
    return yield* work.pipe(Effect.ensuring(Effect.ignore(release)));
  }).pipe(
    Effect.tap((tick) =>
      Effect.annotateCurrentSpan({
        "apps.catalog_updates.status": tick.status,
        ...(tick.reason === undefined ? {} : { "apps.catalog_updates.reason": tick.reason }),
        "apps.catalog_updates.handled": tick.handled,
        "apps.catalog_updates.failed": tick.failed,
      }),
    ),
    Effect.withSpan("apps.catalog_updates.tick"),
  );
