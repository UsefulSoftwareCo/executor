import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { deskFiles, withCatalogFollowHost, type DeskSource } from "../testing/catalog-follow.ts";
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
          const app = yield* host.install(installed);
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
          expect(
            yield* host.follow(interrupted, release, { from: [installed], interrupted: true }),
          ).toBe("followed");
          expect(yield* host.answer(interrupted)).toBe("release");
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
          yield* host.save(stopped, release, "Update from the app catalog");
          yield* host.deploy(stopped, edited);
          expect(yield* host.follow(stopped, release, { from, interrupted: true })).toBe(
            "not-followed",
          );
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
          yield* left("an edited version runs", "not-followed", deployed);

          const undone = yield* host.install(installed, { name: "Undone" });
          expect(yield* host.follow(undone, release, { from })).toBe("followed");
          yield* host.activate(undone);
          yield* host.save(undone, installed);
          yield* left("someone went back", "version-chosen", undone);

          const unreviewed = yield* host.install(edited, { name: "Unreviewed" });
          yield* left("the release was not reviewed against it", "not-followed", unreviewed);

          for (const [name, options] of Object.entries({
            Elsewhere: { reference: "https://other.example/apps/desk.json" },
            Lookalike: { reference: "https://catalog.example.other.example/apps/desk.json" },
            Copy: { reference: "app:app_parent" },
            Renamed: { package: "@executor.sh/other" },
          }))
            yield* left(name, "not-catalog", yield* host.install(installed, { name, ...options }));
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
