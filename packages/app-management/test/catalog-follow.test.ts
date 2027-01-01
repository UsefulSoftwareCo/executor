import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  deskFiles,
  neverDeployed,
  withCatalogFollowHost,
  type CatalogFollowTestHost,
  type DeskSource,
} from "../testing/catalog-follow.ts";
import declarations from "./catalog-follow.verifies.ts";

const installed: DeskSource = { answer: "installed" };
const release: DeskSource = { answer: "release" };

const breaking = {
  label: { label: "API token" },
  field: { fields: ["token", "region"] },
  host: { hosts: ["desk.example", "files.desk.example"] },
  slot: { slot: "support" },
  scope: { scope: "app" },
  cardinality: { cardinality: "one" },
  storage: { sql: true },
} as const satisfies Record<string, Partial<DeskSource>>;

tests(declarations, {
  "follow-keeps-linked-accounts": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          for (const [change, difference] of Object.entries(breaking)) {
            const app = yield* host.install(installed, { name: change });
            const account = yield* host.connect(app);
            expect(yield* host.call(app, account), change).toBe("installed");

            const next = { ...release, ...difference };
            for (const mode of ["report", "apply"] as const)
              expect(yield* host.follow(app, next, { from: [installed], mode }), change).toBe(
                change === "storage" ? "stores-data" : "requirements-changed",
              );

            expect((yield* host.current(app)).activeVersion, change).toBe(app.activeVersion);
            expect(yield* host.versions(app), change).toHaveLength(1);
            expect(yield* host.main(app), change).toEqual(deskFiles(installed));
            expect(yield* host.call(app, account), change).toBe("installed");
          }
        }),
      ),
    { runs: 1 },
  ),
  "follow-moves-untouched-copies": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          const { format: _, ...app } = yield* host.install(installed);
          const account = yield* host.connect(app);
          expect(yield* host.follow(app, release, { from: [installed] })).toBe("followed");

          const moved = yield* host.current(app);
          expect(moved.activeVersion).not.toBe(app.activeVersion);
          expect({ ...moved, activeVersion: null, repository: null }).toEqual({
            ...app,
            activeVersion: null,
            repository: null,
          });
          expect(yield* host.call(app, account)).toBe("release");
          expect(yield* host.main(app)).toEqual(deskFiles(release));
          expect(yield* host.follow(app, release, { from: [installed] })).toBe("current");

          const later: DeskSource = { answer: "later" };
          expect(yield* host.follow(app, later, { from: [installed, release] })).toBe("followed");
          expect(yield* host.call(app, account)).toBe("later");

          const interrupted = yield* host.install(installed, { name: "Interrupted" });
          yield* host.save(interrupted, release, "Update from the app catalog");
          expect(yield* host.recover(interrupted, release)).toBe("not-live");
          expect(yield* host.main(interrupted)).toEqual(deskFiles(release));
          yield* host.save(interrupted, installed);
          yield* host.save(interrupted, release, `Update from the app catalog (${neverDeployed})`);
          expect(yield* host.recover(interrupted, release)).toBe("not-live");
          expect(yield* host.main(interrupted)).toEqual(deskFiles(installed));
          expect(yield* host.recover(interrupted, release)).toBe("not-live");
          expect(yield* host.follow(interrupted, release, { from: [installed] })).toBe("followed");
          expect(yield* host.answer(interrupted)).toBe("release");
          expect(yield* host.main(interrupted)).toEqual(deskFiles(release));
          const live = (yield* host.current(interrupted)).activeVersion ?? undefined;
          expect(yield* host.recover(interrupted, release, live)).toBe("went-live");
          expect(yield* host.main(interrupted)).toEqual(deskFiles(release));
        }),
      ),
    { runs: 1 },
  ),
  "follow-needs-the-saved-source": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          const reviewed: DeskSource = { answer: "reviewed" };
          const edited: DeskSource = { answer: "edited" };
          const from = [installed, reviewed];

          const direct = yield* host.install(installed, { name: "Direct" });
          yield* host.deploy(direct, reviewed);
          expect(yield* host.follow(direct, release, { from })).toBe("source-differs");
          expect(yield* host.answer(direct)).toBe("reviewed");
          expect(yield* host.main(direct)).toEqual(deskFiles(installed));

          const saved = yield* host.install(installed, { name: "Saved" });
          yield* host.save(saved, edited);
          expect(yield* host.follow(saved, release, { from })).toBe("source-differs");
          expect(yield* host.answer(saved)).toBe("installed");
          expect(yield* host.main(saved)).toEqual(deskFiles(edited));

          const savedMeanwhile = yield* host.install(installed, { name: "Saved meanwhile" });
          yield* host.duringBuild(host.save(savedMeanwhile, edited));
          expect(yield* host.follow(savedMeanwhile, release, { from })).toBe("source-differs");
          expect(yield* host.answer(savedMeanwhile)).toBe("installed");
          expect(yield* host.main(savedMeanwhile)).toEqual(deskFiles(edited));

          const deployedMeanwhile = yield* host.install(installed, { name: "Deployed meanwhile" });
          yield* host.duringBuild(host.deploy(deployedMeanwhile, edited));
          expect(yield* host.follow(deployedMeanwhile, release, { from })).toBe("conflict");
          expect(yield* host.answer(deployedMeanwhile)).toBe("edited");
          expect(yield* host.main(deployedMeanwhile)).toEqual(deskFiles(installed));

          const savedLast = yield* host.install(installed, { name: "Saved at the last moment" });
          yield* host.beforeUpdateIsSaved(host.save(savedLast, edited));
          expect(yield* host.follow(savedLast, release, { from })).toBe("source-differs");
          expect(yield* host.answer(savedLast)).toBe("installed");
          expect(yield* host.main(savedLast)).toEqual(deskFiles(edited));

          const deployedLast = yield* host.install(installed, {
            name: "Deployed at the last moment",
          });
          yield* host.beforeGoingLive(host.deploy(deployedLast, edited));
          expect(yield* host.follow(deployedLast, release, { from })).toBe("conflict");
          expect(yield* host.answer(deployedLast)).toBe("edited");
          expect(yield* host.main(deployedLast)).toEqual(deskFiles(installed));

          const editedOnTop = yield* host.install(installed, { name: "Edited on top" });
          yield* host.beforeGoingLive(
            host.save(editedOnTop, edited).pipe(Effect.andThen(host.deploy(editedOnTop, edited))),
          );
          expect(yield* host.follow(editedOnTop, release, { from })).toBe("conflict");
          expect(yield* host.answer(editedOnTop)).toBe("edited");
          expect(yield* host.main(editedOnTop)).toEqual(deskFiles(edited));

          const stopped = yield* host.install(installed, { name: "Stopped before going live" });
          yield* host.save(stopped, release, `Update from the app catalog (${neverDeployed})`);
          yield* host.deploy(stopped, edited);
          expect(yield* host.recover(stopped, release)).toBe("not-live");
          expect(yield* host.answer(stopped)).toBe("edited");
          expect(yield* host.main(stopped)).toEqual(deskFiles(installed));

          const unreadable = yield* host.install(installed, { name: "Unreadable" });
          expect(yield* host.withSourceUnreadable(host.follow(unreadable, release, { from }))).toBe(
            "failed",
          );
          expect(yield* host.answer(unreadable)).toBe("installed");
        }),
      ),
    { runs: 1 },
  ),
  "follow-respects-the-choice": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          const from = [installed];
          const app = yield* host
            .install(installed, { name: "Chosen" })
            .pipe(Effect.flatMap(host.current));
          const kept = yield* host.allowUpdates(app, false);
          expect(kept).toEqual({ ...app, copiedFrom: { ...app.copiedFrom, updates: false } });
          for (const mode of ["report", "apply"] as const)
            expect(yield* host.follow(app, release, { from, mode })).toBe("turned-off");
          expect(yield* host.answer(app)).toBe("installed");
          expect(yield* host.main(app)).toEqual(deskFiles(installed));

          expect(yield* host.allowUpdates(app, true)).toEqual(app);
          expect(yield* host.follow(app, release, { from })).toBe("followed");
          expect(yield* host.answer(app)).toBe("release");

          const meanwhile = yield* host.install(installed, { name: "Chosen meanwhile" });
          yield* host.duringBuild(host.allowUpdates(meanwhile, false));
          expect(yield* host.follow(meanwhile, release, { from })).toBe("turned-off");
          expect(yield* host.answer(meanwhile)).toBe("installed");
          expect(yield* host.main(meanwhile)).toEqual(deskFiles(installed));

          const last = yield* host.install(installed, { name: "Chosen at the last moment" });
          yield* host.beforeGoingLive(host.allowUpdates(last, false));
          expect(yield* host.follow(last, release, { from })).toBe("turned-off");
          expect(yield* host.answer(last)).toBe("installed");
          expect(yield* host.main(last)).toEqual(deskFiles(installed));
        }),
      ),
    { runs: 1 },
  ),
  "follow-says-who-gets-updates": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          const edited: DeskSource = { answer: "edited" };
          const record = { current: release, follows: [installed], holds: [edited] };
          const says = (
            name: string,
            app: Parameters<CatalogFollowTestHost["updates"]>[0],
            expected: string | undefined,
          ) =>
            host
              .updates(app, record)
              .pipe(Effect.map((state) => expect(state, name).toBe(expected)));

          const fresh = yield* host.install(release, { name: "Fresh", opened: false });
          yield* says("just installed", fresh, "on");
          const older = yield* host.install(installed, { name: "Older" });
          yield* says("an earlier version", older, "on");
          yield* says("the current version", yield* host.install(release, { name: "Now" }), "on");
          yield* says("a held version", yield* host.install(edited, { name: "Held" }), "on");
          yield* host.allowUpdates(older, false);
          yield* says("turned off", older, "off");

          const saved = yield* host.install(installed, { name: "Saved" });
          yield* host.save(saved, edited);
          yield* says("an edit that is not deployed", saved, "edited");
          const changed = yield* host.install(installed, { name: "Changed" });
          yield* host.save(changed, { answer: "mine" });
          yield* host.deploy(changed, { answer: "mine" });
          yield* says("an edit that is live", changed, "edited");

          const wentBack = yield* host.install(installed, { name: "Went back" });
          expect(yield* host.follow(wentBack, release, { from: [installed] })).toBe("followed");
          yield* says("an updated app", wentBack, "on");
          yield* host.activate(wentBack);
          yield* says("someone went back", wentBack, "older-version");
          const editedLater = yield* host.install(installed, { name: "Edited later" });
          expect(yield* host.follow(editedLater, release, { from: [installed] })).toBe("followed");
          yield* host.deploy(editedLater, { answer: "mine" });
          yield* says("an edit on top of an update", editedLater, "edited");
          for (const [name, source] of Object.entries({
            Unopened: edited,
            "Unopened too": { answer: "mine" },
          })) {
            const unopened = yield* host.install(installed, { name, opened: false });
            yield* host.deploy(unopened, source);
            yield* says("an edit of an app nobody opened", unopened, "edited");
          }
          const failed = yield* host.install(installed, { name: "Failed" });
          expect(yield* host.follow(failed, release, { from: [installed] })).toBe("followed");
          yield* host.save(failed, { answer: "later" }, "Update from the app catalog");
          yield* host.save(
            failed,
            release,
            "Undo an update from the app catalog that did not go live",
          );

          const busy = yield* host.install(installed, { name: "Busy" });
          yield* host.start(busy, "schedule");
          yield* says("a schedule", busy, "background-work");
          const unknown = yield* host.install({ answer: "ancient" }, { name: "Unknown" });
          yield* says("a version the catalog does not know", unknown, "unknown-version");

          const unrecorded = { current: { answer: "newer" }, follows: [], holds: [] };
          expect(yield* host.updates(older, unrecorded), "no record for this version").toBe("off");
          expect(yield* host.updates(changed, unrecorded), "edited, no record").toBe("edited");
          expect(yield* host.updates(failed, unrecorded), "an update was undone").toBe("on");
          expect(yield* host.updates(older, undefined), "gone from the catalog").toBe(undefined);

          const elsewhere = { reference: "https://other.example/apps/desk.json" };
          yield* says(
            "not from a catalog",
            yield* host.write(installed, "Written here"),
            undefined,
          );
          yield* says(
            "another catalog",
            yield* host.install(installed, { name: "Elsewhere", ...elsewhere }),
            undefined,
          );
          yield* says(
            "another app's address",
            yield* host.install(installed, { name: "Renamed", package: "@executor.sh/other" }),
            undefined,
          );
          yield* says(
            "the built-in app",
            yield* host.install(installed, { name: "Built in", package: "@executor.sh/executor" }),
            undefined,
          );
        }),
      ),
    { runs: 1 },
  ),
  "follow-leaves-other-apps": property(
    {},
    () =>
      withCatalogFollowHost((host) =>
        Effect.gen(function* () {
          const from = [installed];
          const edited: DeskSource = { answer: "edited" };
          const left = (
            name: string,
            outcome: string,
            app: Effect.Success<ReturnType<typeof host.install>>,
            options: Partial<Parameters<typeof host.follow>[2]> = {},
          ) =>
            Effect.gen(function* () {
              const before = yield* host.current(app);
              const main = yield* host.main(app);
              const versions = (yield* host.versions(app)).length;
              expect(yield* host.follow(app, release, { from, ...options }), name).toBe(outcome);
              expect((yield* host.current(app)).activeVersion, name).toBe(before.activeVersion);
              expect((yield* host.versions(app)).length, name).toBe(versions);
              expect(yield* host.main(app), name).toEqual(main);
            });

          const deployed = yield* host.install(installed, { name: "Deployed" });
          yield* host.deploy(deployed, edited);
          yield* left("an edited version runs", "edited", deployed);

          const undone = yield* host.install(installed, { name: "Undone" });
          expect(yield* host.follow(undone, release, { from })).toBe("followed");
          yield* host.activate(undone);
          yield* host.save(undone, installed);
          yield* left("someone went back", "version-chosen", undone);

          const unreviewed = yield* host.install(edited, { name: "Unreviewed" });
          yield* left("the release was not reviewed against it", "unknown-version", unreviewed);

          for (const [name, options] of Object.entries({
            Elsewhere: { reference: "https://other.example/apps/desk.json" },
            Lookalike: { reference: "https://catalog.example.other.example/apps/desk.json" },
            Copy: { reference: "app:app_parent" },
            Renamed: { package: "@executor.sh/other" },
          }))
            yield* left(name, "not-catalog", yield* host.install(installed, { name, ...options }));
          const written = yield* host.write(installed, "Written here");
          expect(written.copiedFrom).toBe(null);
          yield* left("same files, but not from the catalog", "not-catalog", written);
          const builtIn = "@executor.sh/executor";
          yield* left(
            "the built-in app",
            "not-catalog",
            yield* host.install(installed, { name: "Built in", package: builtIn }),
            { package: builtIn },
          );

          for (const work of ["schedule", "webhook", "workflow"] as const) {
            const busy = yield* host.install(installed, { name: `Has a ${work}` });
            yield* host.start(busy, work);
            yield* left(`has a ${work}`, "background-work", busy);
          }

          const stores = yield* host.install({ ...installed, sql: true }, { name: "Stores data" });
          yield* left("stores data", "stores-data", stores, {
            from: [{ ...installed, sql: true }],
          });

          const reported = yield* host.install(installed, { name: "Reported" });
          yield* left("a report", "would-follow", reported, { mode: "report" });
        }),
      ),
    { runs: 1 },
  ),
});
