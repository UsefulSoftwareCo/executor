import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  day,
  deskFiles,
  owner,
  withCatalogUpdatesHost,
  type DeskSource,
} from "../testing/catalog-updates.ts";
import declarations from "./catalog-updates.verifies.ts";

const installed: DeskSource = { answer: "installed" };
const release: DeskSource = { answer: "release" };
const edited: DeskSource = { answer: "edited" };
const published = { release, from: [installed] };

tests(declarations, {
  "updates-need-the-control": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install(installed);
          yield* host.publish(published);
          const stays = (name: string, status: string) =>
            Effect.gen(function* () {
              expect(yield* host.tick, name).toMatchObject({ status, handled: 0 });
              expect(yield* host.answer(app), name).toBe("installed");
            });
          yield* stays("no control", "off");
          yield* host.control({ mode: "stop" });
          yield* stays("stopped", "off");
          yield* host.control({ percent: 0 });
          yield* stays("nobody chosen", "ran");
          yield* host.control({ organizations: ["organization:other"] });
          yield* stays("another organization", "ran");
          for (const named of [
            { organizations: ["organization:other"] },
            { apps: [host.unknownApp] },
          ]) {
            yield* host.control({ ...named, percent: 100 });
            yield* stays("named apps and a share of all apps", "refused");
          }
          yield* host.controlText("{");
          yield* stays("not a control", "refused");
          yield* host.control({ most: 0 });
          yield* stays("none allowed", "ran");
          yield* host.control({});
          yield* host.controlReadable(false);
          yield* stays("unreadable control", "off");
          yield* host.controlReadable(true);

          yield* host.control({ step: "report", mode: "report" });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 1 });
          expect(yield* host.answer(app)).toBe("installed");
          yield* host.control({ organizations: [owner] });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 1, failed: 0 });
          expect(yield* host.answer(app)).toBe("release");
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 0 });

          const dropped = yield* host.install(installed, { name: "Dropped" });
          yield* host.control({ step: "dropped", apps: [dropped.id] });
          yield* host.duringBuild(host.control({ step: "dropped", apps: [host.unknownApp] }));
          expect(yield* host.tick).toMatchObject({ status: "stopped" });
          expect(yield* host.answer(dropped)).toBe("installed");
          yield* host.control({ step: "taken over", apps: [dropped.id] });
          yield* host.duringBuild(host.takeOver);
          expect(yield* host.tick).toMatchObject({ status: "stopped" });
          expect(yield* host.answer(dropped)).toBe("installed");
          expect(yield* host.tick).toMatchObject({ status: "off" });
          yield* host.letGo;
          yield* host.remove(dropped);

          const stopped = yield* host.install(installed, { name: "Stopped" });
          yield* host.control({ step: "stopped" });
          yield* host.duringBuild(host.control({ mode: "stop" }));
          expect(yield* host.tick).toMatchObject({ status: "stopped" });
          expect(yield* host.answer(stopped)).toBe("installed");
          expect(yield* host.main(stopped)).toEqual(deskFiles(installed));
          yield* host.control({ step: "stopped" });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 1 });
          expect(yield* host.answer(stopped)).toBe("release");
        }),
      ),
    { runs: 1 },
  ),
  "updates-need-a-valid-list": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install(installed);
          yield* host.control({});
          const refused = (reason: string) =>
            Effect.gen(function* () {
              expect(yield* host.tick, reason).toMatchObject({ status: "refused", reason });
              expect(yield* host.answer(app), reason).toBe("installed");
            });
          yield* host.publish(published, "nobody");
          yield* refused("unsigned");
          yield* host.publish(published, "stranger");
          yield* refused("wrong-signature");
          yield* host.publish(published);
          const ours = host.files.list;
          host.files.list = ours.replace(/[0-9a-f]{64}/u, "0".repeat(64));
          expect(host.files.list).not.toBe(ours);
          yield* refused("wrong-signature");
          yield* host.publish({ ...published, signedAgo: 8 * day });
          yield* refused("expired");
          yield* host.publish({ ...published, signedAgo: -day });
          yield* refused("not-yet-valid");

          yield* host.publish({ ...published, from: [edited] });
          expect(yield* host.tick).toMatchObject({ status: "ran" });
          yield* host.publish({ ...published, signedAgo: day });
          yield* refused("older");

          yield* host.publish(published);
          host.files.updates = host.files.updates.replace('"holds":[]', '"holds":[ ]');
          expect(yield* Effect.flip(host.tick)).toMatchObject({ reason: "record-differs" });
          expect(yield* host.answer(app)).toBe("installed");
          yield* host.publish(published);
          host.files.source = host.files.source.replace("release", "another");
          expect(yield* Effect.flip(host.tick)).toMatchObject({ reason: "source-differs" });
          expect(yield* host.answer(app)).toBe("installed");

          yield* host.publish({ ...published, releasedAgo: day - 60 * 60 * 1000 });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 0 });
          expect(yield* host.answer(app)).toBe("installed");
          yield* host.publish({ ...published, releasedAgo: day + 60 * 60 * 1000 });
          yield* host.control({ step: "after the wait" });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 1 });
          expect(yield* host.answer(app)).toBe("release");
        }),
      ),
    { runs: 1 },
  ),
  "updates-halt-and-go-back": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          const names = ["One", "Two", "Three", "Four"];
          const apps = yield* Effect.forEach(names, (name) => host.install(installed, { name }));
          const answers = Effect.forEach(apps, host.answer);
          yield* host.publish(published);

          yield* host.control({ step: "one app", most: 1 });
          yield* host.tick;
          yield* host.tick;
          expect((yield* answers).toSorted()).toEqual([
            "installed",
            "installed",
            "installed",
            "release",
          ]);

          yield* host.control({ step: "failing", failures: 2 });
          yield* host.withSourceUnreadable(
            Effect.gen(function* () {
              expect(yield* host.tick).toMatchObject({ status: "halted", failed: 2 });
              expect(yield* host.tick).toMatchObject({ status: "halted", handled: 0 });
            }),
          );
          expect((yield* answers).filter((answer) => answer === "release")).toHaveLength(1);

          yield* host.control({ step: "all" });
          yield* host.tick;
          expect(yield* answers).toEqual(names.map(() => "release"));

          const next: DeskSource = { answer: "next" };
          const limited = yield* Effect.forEach(["Five", "Six", "Seven"], (name) =>
            host.install(installed, { name }),
          );
          const two = { step: "two apps", apps: limited.map(({ id }) => id), most: 2 };
          yield* host.control({ ...two, pace: 1 });
          yield* host.tick;
          yield* host.publish({ release: next, from: [installed] });
          yield* host.control(two);
          yield* host.tick;
          yield* host.tick;
          expect((yield* Effect.forEach(limited, host.answer)).toSorted()).toEqual([
            "installed",
            "next",
            "release",
          ]);
          yield* Effect.forEach(limited, host.remove);
          yield* host.publish(published);

          const [first, second, third] = apps;
          if (first === undefined || second === undefined || third === undefined)
            return yield* Effect.die("Four apps were installed");
          yield* host.save(second, edited);
          yield* host.control({
            step: "back",
            mode: "put-back",
            apps: [first.id, second.id, host.unknownApp],
          });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 2, failed: 0 });
          expect(yield* host.answer(first)).toBe("installed");
          expect(yield* host.main(first)).toEqual(deskFiles(installed));
          expect(yield* host.answer(second)).toBe("release");
          expect(yield* host.main(second)).toEqual(deskFiles(edited));
          expect(yield* host.answer(third)).toBe("release");
          expect(yield* host.tick).toMatchObject({ handled: 0 });

          yield* host.control({ step: "all again" });
          yield* host.tick;
          expect(yield* host.answer(first)).toBe("installed");

          yield* host.control({ step: "third stays", mode: "put-back", apps: [third.id] });
          yield* host.duringSourceRead(host.control({ mode: "stop" }));
          expect(yield* host.tick).toMatchObject({ status: "stopped" });
          expect(yield* host.answer(third)).toBe("release");
          expect(yield* host.main(third)).toEqual(deskFiles(release));
          yield* host.control({ step: "third back", mode: "put-back", apps: [third.id] });
          yield* host.save(
            third,
            installed,
            `Go back to the version before an update from the app catalog (${(yield* host.current(third)).activeVersion})`,
          );
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          expect(yield* host.answer(third)).toBe("installed");
          expect(yield* host.main(third)).toEqual(deskFiles(installed));
        }),
      ),
    { runs: 1 },
  ),
  "updates-settle-what-was-interrupted": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          const cut = Effect.die("The server went away");
          const next: DeskSource = { answer: "next" };
          const state = (app: Effect.Success<ReturnType<typeof host.install>>) =>
            Effect.all([host.answer(app), host.main(app)]);
          const runs = (source: DeskSource) => [source.answer, deskFiles(source)];
          const allRun = (
            app: Effect.Success<ReturnType<typeof host.install>>,
            source: DeskSource,
          ) =>
            Effect.gen(function* () {
              expect(yield* state(app)).toEqual(runs(source));
            });

          yield* host.publish(published);
          const saved = yield* host.install(installed, { name: "Saved, not live" });
          yield* host.control({ step: "saved", apps: [saved.id] });
          yield* host.beforeGoingLive(cut);
          yield* Effect.exit(host.tick);
          expect(yield* state(saved)).toEqual(["installed", deskFiles(release)]);
          yield* host.control({ step: "looking", mode: "report", apps: [saved.id] });
          yield* host.tick;
          expect(yield* state(saved)).toEqual(["installed", deskFiles(release)]);
          yield* host.publish({ release: next, from: [release], releasedAgo: 60 * 1000 });
          yield* host.control({ step: "other apps", apps: [host.unknownApp] });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 0 });
          expect(yield* state(saved)).toEqual(["installed", deskFiles(release)]);
          yield* host.control({ step: "settle", mode: "put-back", apps: [saved.id] });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 1, failed: 0 });
          yield* allRun(saved, installed);
          yield* host.publish({ release: next, from: [release, installed] });
          yield* host.control({ step: "saved again", apps: [saved.id] });
          yield* host.tick;
          yield* allRun(saved, next);

          yield* host.publish(published);
          const names = ["Live", "Another", "Third"];
          const apps = yield* Effect.forEach(names, (name) => host.install(installed, { name }));
          const step = { step: "one app", apps: apps.map(({ id }) => id), most: 1 };
          yield* host.control(step);
          yield* host.afterGoingLive(cut);
          yield* Effect.exit(host.tick);
          const live = yield* Effect.filter(apps, (app) =>
            Effect.map(host.answer(app), (answer) => answer === "release"),
          );
          expect(live).toHaveLength(1);
          yield* host.tick;
          yield* host.tick;
          expect((yield* Effect.forEach(apps, host.answer)).toSorted()).toEqual([
            "installed",
            "installed",
            "release",
          ]);
          expect(yield* host.recordedIn("one app")).toEqual([
            { item: live[0]?.id, outcome: "followed" },
          ]);
          yield* host.control({ step: "back", mode: "put-back", apps: live.map(({ id }) => id) });
          yield* host.tick;
          for (const app of live) yield* allRun(app, installed);

          const twice = yield* host.install(installed, { name: "Cut short the second time" });
          yield* host.control({ step: "first time", apps: [twice.id] });
          yield* host.tick;
          yield* allRun(twice, release);
          yield* host.publish({ release: next, from: [release] });
          yield* host.control({ step: "second time", apps: [twice.id] });
          yield* host.beforeGoingLive(cut);
          yield* Effect.exit(host.tick);
          expect(yield* state(twice)).toEqual(["release", deskFiles(next)]);
          yield* host.control({ step: "settle the second", mode: "put-back", apps: [twice.id] });
          yield* host.nextSourceReadFails;
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 1 });
          expect(yield* state(twice)).toEqual(["release", deskFiles(next)]);
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          yield* allRun(twice, release);
          expect(yield* host.tick).toMatchObject({ handled: 0 });
          yield* allRun(twice, release);
          yield* host.control({ step: "undo the first", mode: "put-back", apps: [twice.id] });
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          yield* allRun(twice, installed);
          yield* host.publish(published);

          const back = { mode: "put-back" } as const;
          const late = yield* host.install(installed, { name: "Back, but answered late" });
          const theirChoice = yield* host.install(installed, { name: "Put back by its owner" });
          const elsewhere = yield* host.install(installed, { name: "Changed while going back" });
          const unknown = yield* host.install(installed, { name: "Changed while unreadable" });
          const ids = [late.id, theirChoice.id, elsewhere.id, unknown.id];
          yield* host.control({ step: "four more", apps: ids });
          yield* host.tick;
          const unreadableMeanwhile = host.control({
            ...back,
            step: "unreadable meanwhile",
            apps: [unknown.id],
          });
          yield* unreadableMeanwhile;
          yield* host.beforeGoingBack(
            host.deploy(unknown, edited).pipe(Effect.andThen(host.nextAppReadFails)),
          );
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 1 });
          expect(yield* state(unknown)).toEqual(["edited", deskFiles(installed)]);
          yield* host.duringSourceRead(host.control({ mode: "stop" }));
          expect(yield* host.tick).toMatchObject({ status: "stopped" });
          expect(yield* state(unknown)).toEqual(["edited", deskFiles(installed)]);
          yield* unreadableMeanwhile;
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          expect(yield* state(unknown)).toEqual(["edited", deskFiles(release)]);
          yield* host.control({ ...back, step: "answered late", apps: [late.id] });
          yield* host.goingBackAnswersLate;
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          yield* allRun(late, installed);
          yield* host.control({ ...back, step: "by its owner", apps: [theirChoice.id] });
          yield* host.beforeGoingBack(host.activate(theirChoice));
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          yield* allRun(theirChoice, installed);
          yield* host.control({ ...back, step: "changed meanwhile", apps: [elsewhere.id] });
          yield* host.beforeGoingBack(host.deploy(elsewhere, edited));
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 1 });
          expect(yield* state(elsewhere)).toEqual(["edited", deskFiles(release)]);
          yield* host.tick;
          expect(yield* state(elsewhere)).toEqual(["edited", deskFiles(release)]);

          const kept = yield* host.install(installed, { name: "Edited after it was cut short" });
          yield* host.control({ step: "kept", apps: [kept.id] });
          yield* host.beforeGoingLive(cut);
          yield* Effect.exit(host.tick);
          yield* host.save(kept, edited);
          yield* host.tick;
          expect(yield* state(kept)).toEqual(["installed", deskFiles(edited)]);

          const theirs = yield* host.install(installed, { name: "Deployed by its owner" });
          yield* host.control({ step: "theirs", apps: [theirs.id] });
          yield* host.duringBuild(
            host.save(theirs, release).pipe(Effect.andThen(host.deploy(theirs, release))),
          );
          yield* host.tick;
          yield* allRun(theirs, release);
          yield* host.control({ step: "not ours", mode: "put-back", apps: [theirs.id] });
          expect(yield* host.tick).toMatchObject({ handled: 0 });
          yield* allRun(theirs, release);

          const unreadable = yield* host.install(installed, { name: "Unreadable" });
          yield* host.control({ step: "unreadable", apps: [unreadable.id], failures: 100 });
          yield* host.beforeGoingLive(cut);
          yield* Effect.exit(host.tick);
          const tries = yield* host.withSourceUnreadable(
            Effect.all(Array.from({ length: 12 }, () => host.tick)),
          );
          expect(tries.at(0)).toMatchObject({ handled: 1, failed: 1 });
          expect(tries.at(-1)).toMatchObject({ handled: 0, failed: 1 });
          expect(yield* host.tick).toMatchObject({ handled: 0, failed: 1 });
          yield* host.control({ step: "settled", mode: "put-back", apps: [unreadable.id] });
          expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
          yield* allRun(unreadable, installed);

          const never = yield* host.install(installed, { name: "Never finishes" });
          yield* host.control({ step: "never", apps: [never.id], failures: 100 });
          const interrupted = host
            .beforeGoingLive(cut)
            .pipe(Effect.andThen(Effect.exit(host.tick)));
          yield* Effect.all(Array.from({ length: 7 }, () => interrupted));
          yield* allRun(never, installed);
          expect(yield* host.recordedIn("never")).toEqual([{ item: never.id, outcome: "failed" }]);
        }),
      ),
    { runs: 1 },
  ),
  "updates-look-again": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          yield* host.publish(published);
          yield* host.control({});
          const unopened = yield* host.install(installed, { name: "Unopened", opened: false });
          const off = yield* host.install(installed, { name: "Off" });
          yield* host.allowUpdates(off, false);
          const meanwhile = yield* host.install(installed, { name: "Off meanwhile" });
          yield* host.control({ apps: [meanwhile.id] });
          yield* host.duringBuild(host.allowUpdates(meanwhile, false));
          yield* host.tick;
          yield* host.control({});
          const changed = yield* host.install(installed, { name: "Changed" });
          yield* host.save(changed, edited);
          yield* host.tick;
          for (const app of [unopened, off, meanwhile, changed])
            expect(yield* host.answer(app), app.name).toBe("installed");

          yield* host.main(unopened);
          yield* host.allowUpdates(off, true);
          yield* host.allowUpdates(meanwhile, true);
          yield* host.save(changed, installed);
          yield* host.anHourPasses;
          yield* host.tick;
          for (const app of [unopened, off, meanwhile])
            expect(yield* host.answer(app), app.name).toBe("release");
          expect(yield* host.answer(changed)).toBe("installed");
          expect(yield* host.tick).toMatchObject({ handled: 0 });
          yield* host.aDayPasses;
          yield* host.tick;
          expect(yield* host.answer(changed)).toBe("release");
        }),
      ),
    { runs: 1 },
  ),
  "updates-note-every-skip": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          const held: DeskSource = { answer: "held" };
          const off = yield* host.install(installed, { name: "Off" });
          yield* host.allowUpdates(off, false);
          const unopened = yield* host.install(installed, { name: "Unopened", opened: false });
          const current = yield* host.install(release, { name: "Current" });
          const heldBack = yield* host.install(held, { name: "Held" });
          const unknown = yield* host.install({ answer: "older" }, { name: "Unknown" });
          const deployed = yield* host.install(installed, { name: "Edited" });
          yield* host.deploy(deployed, edited);
          const saved = yield* host.install({ answer: "oldest" }, { name: "Only saved" });
          yield* host.save(saved, edited);
          const follows = yield* host.install(installed, { name: "Follows" });
          yield* host.install(installed, {
            name: "Elsewhere",
            reference: "https://other.example/apps/desk.json",
          });
          const notes = (step: string) =>
            host
              .recordedIn(step)
              .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.item, row.outcome]))));
          const answers = (reasons: ReadonlyArray<string>) =>
            new Map(
              [off, unopened, current, heldBack, unknown, deployed, saved, follows].map(
                ({ id }, index) => [id, reasons[index]],
              ),
            );
          const waiting = Array.from({ length: 6 }, () => "waiting");
          const judged = ["current", "held", "unknown-version", "edited", "edited", "followed"];

          yield* host.publish({ ...published, holds: [held], releasedAgo: 60 * 1000 });
          yield* host.control({ step: "first" });
          expect(yield* host.tick).toMatchObject({ status: "ran", handled: 0 });
          expect(yield* notes("first")).toEqual(answers(["turned-off", "unopened", ...waiting]));

          yield* host.publish({ ...published, holds: [held] });
          yield* host.tick;
          expect(yield* notes("first")).toEqual(answers(["turned-off", "unopened", ...judged]));

          yield* host.control({ step: "second" });
          expect(yield* host.tick).toMatchObject({ handled: 0 });
          expect(yield* notes("second")).toEqual(
            answers(["turned-off", "unopened", ...judged.map((outcome) => `earlier ${outcome}`)]),
          );

          yield* host.allowUpdates(follows, false);
          yield* host.control({ step: "first", pace: 99 });
          yield* host.tick;
          expect((yield* notes("first")).get(follows.id)).toBe("followed");

          const unread = yield* host.install({ answer: "older" }, { name: "Unreadable" });
          yield* host.control({ step: "third", apps: [unread.id] });
          yield* host.withSourceUnreadable(
            Effect.gen(function* () {
              expect(yield* host.tick).toMatchObject({ handled: 1, failed: 0 });
            }),
          );
          expect(yield* notes("third")).toEqual(new Map([[unread.id, "not-followed"]]));
        }),
      ),
    { runs: 1 },
  ),
  "updates-rest-when-done": property(
    {},
    () =>
      withCatalogUpdatesHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install(installed);
          const rests = Effect.gen(function* () {
            expect(yield* host.tick).toMatchObject({ status: "ran", looked: 0, handled: 0 });
          });
          yield* host.publish(published);
          yield* host.control({});
          expect(yield* host.tick).toMatchObject({ handled: 1 });
          expect(yield* host.tick).toMatchObject({ looked: 1, handled: 0 });
          yield* rests;

          const next: DeskSource = { answer: "next" };
          yield* host.publish({ release: next, from: [release] });
          expect(yield* host.tick).toMatchObject({ handled: 1 });
          expect(yield* host.answer(app)).toBe("next");
          yield* host.tick;
          yield* rests;

          const another = yield* host.install(release, { name: "Another" });
          yield* rests;
          yield* host.anHourPasses;
          expect(yield* host.tick).toMatchObject({ handled: 1 });
          expect(yield* host.answer(another)).toBe("next");
          yield* host.tick;
          yield* rests;

          const third = yield* host.install(release, { name: "Third" });
          yield* host.control({ step: "nobody more", most: 0 });
          expect(yield* host.tick).toMatchObject({ reason: "the step is complete", handled: 0 });
          yield* rests;
          yield* host.control({ step: "one more", most: 1 });
          expect(yield* host.tick).toMatchObject({ handled: 1 });
          expect(yield* host.answer(third)).toBe("next");
        }),
      ),
    { runs: 1 },
  ),
});
