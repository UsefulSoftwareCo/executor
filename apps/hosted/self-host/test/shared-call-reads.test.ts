import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Fiber, Schema } from "effect";
import {
  callRecord,
  cloudConnections,
  hosted,
  lineOfReads,
  many,
  one,
  only,
  outcomeOf,
  pass,
  readMillis,
  readsWithSilentOnes,
  successes,
  times,
  together,
  twoWaves,
  watchedLine,
  without,
  type AppId,
  type Host,
  type SharedReads,
  type SignIn,
} from "../testing/shared-call-reads.ts";
import declarations from "./shared-call-reads.verifies.ts";

const Event = Schema.Union([
  Schema.Struct({
    does: Schema.Literals(["asks", "asks", "asks", "asks", "asks then leaves"]),
    key: Schema.Literals(["a", "a", "a", "b", "c"]),
  }),
  Schema.Struct({
    does: Schema.Literals(["change", "database fails", "database works", "reads take"]),
    millis: Schema.Literals([28, 1_500, 6_000]),
  }),
  Schema.Struct({ does: Schema.Literal("pass"), millis: Schema.Literals([10, 28, 1_100]) }),
]);

const Round = Schema.Struct({
  change: Schema.Literals([
    "nothing",
    "links",
    "links a",
    "links b",
    "links a b",
    "links b a",
    "pins none",
    "pins a",
    "pins b",
    "pins b a",
    "needs one",
    "needs many",
    "hides",
    "shares",
  ]),
  calls: Schema.Literals([1, 6, 9, 14]),
  slugs: Schema.Literals(["notes", "notes", "notes journal"]),
  tool: Schema.Literals(["find", "find", "find", "fnd"]),
});

tests(declarations, {
  "waiting-calls-share-one-read": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.appWith(one, host.a);
        const client = yield* host.ready({}, watchedLine().reads);
        const earlier = (yield* host.recorded(client)).length;
        const hundred = yield* host.counting(host.program(client, together(100)));
        expect(successes(hundred.result.answer)).toBe(100);
        expect(hundred.ran).toBe(100);
        expect(hundred.batches).toBeLessThanOrEqual(cloudConnections + 2);
        expect(hundred.shared).toBeGreaterThan(90);
        expect(without(callRecord, hundred.result.statements).length).toBeLessThan(60);
        const records = (yield* host.recorded(client)).slice(earlier);
        expect(new Set(records.map(({ id }) => id)).size).toBe(100);
        expect(new Set(records.map(({ status }) => status))).toEqual(new Set(["succeeded"]));

        const unshared = yield* host.ready({}, undefined);
        for (const by of ["call", "execute"] as const) {
          const today = yield* host.ask(unshared, by, "notes.find");
          const answered = yield* host.counting(host.ask(client, by, "notes.find"));
          expect(answered.result.statements, by).toEqual(today.statements);
          expect(answered.result.answer, by).toBe(today.answer);
          expect(answered.batches, by).toBe(1);
        }

        const fresh = yield* host.signIn({}, watchedLine().reads);
        const cold = yield* host.counting(host.program(fresh, together(60)));
        expect(successes(cold.result.answer)).toBe(60);
        expect(cold.batches).toBeLessThan(20);
      }),
    { runs: 1, setup: hosted },
  ),
  "other-calls-do-not-share": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const { a, b } = host;
        const app = yield* host.appWith(many, a, b);
        yield* host.addApp("journal");
        const line = watchedLine();
        const ready = (asks: SignIn) => host.ready(asks, line.reads);
        const base = yield* ready({});
        const callers = {
          base,
          "another session": yield* host.anotherSession(base),
          "another member": yield* ready({ person: "ada" }),
          "another grant": yield* ready({}),
          "both pins": yield* ready({ policy: only([a, b], app) }),
          "both pins, another order": yield* ready({ policy: only([b, a], app) }),
          "one pin": yield* ready({ policy: only([a], app) }),
          "the other pin": yield* ready({ policy: only([b], app) }),
          "another approval mode": yield* ready({ mode: "browser" }),
        };
        yield* host.ask(callers["another session"], "call", "notes.find");
        yield* host.ask(base, "call", "journal.find");
        const groups = [
          ...Object.values(callers).map((client) => host.ask(client, "call", ...times(3))),
          host.ask(base, "call", ...times(3, "journal.find")),
        ];
        const asked = yield* host.counting(
          Effect.gen(function* () {
            yield* line.fill;
            const arrived = line.arrivals(3 * groups.length);
            const fibers = yield* Effect.forEach(groups, host.start);
            yield* arrived;
            yield* line.free(cloudConnections);
            return yield* Effect.forEach(fibers, Fiber.join);
          }),
        );
        expect(asked.result.map(({ answer }) => successes(answer))).toEqual(groups.map(() => 3));
        expect(asked.batches).toBe(groups.length);
        expect(asked.shared).toBe(2 * groups.length);

        const selections = [undefined, [], [a], [b], [a, b], [b, a]];
        const keys = selections.map((accounts) => host.readsOf(app, accounts));
        expect(new Set(keys).size).toBe(selections.length);
      }),
    { runs: 1, setup: hosted },
  ),
  "a-waiting-call-sees-what-changed": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b } = host;
        const nothing = { runs: 5, change: () => Effect.void };
        const cases: Readonly<
          Record<
            string,
            {
              readonly runs: number;
              readonly change: (app: AppId, client: string) => Effect.Effect<void>;
              readonly pins?: ReadonlyArray<string>;
            }
          >
        > = {
          nothing,
          "nothing, with a pin": { ...nothing, pins: [a] },
          "the person leaves": { runs: 0, change: () => Effect.asVoid(host.leaveOrganization) },
          "the app is hidden": {
            runs: 0,
            change: (app) => Effect.asVoid(host.share(app, "private")),
          },
          "the connection ends": { runs: 0, change: (_app, client) => host.endGrant(client) },
          "the connection loses the app": {
            runs: 0,
            change: (_app, client) => host.grantTo(client, only(undefined)),
          },
          "the account is unlinked": { runs: 0, change: (app) => host.make(host.links(app, {})) },
          "the pin moves to another account": {
            runs: 0,
            change: (app, client) => host.grantTo(client, only([b], app)),
            pins: [a],
          },
        };
        for (const [what, { runs, change, pins }] of Object.entries(cases)) {
          yield* host.clear;
          const app = yield* host.appWith(one, a);
          const line = watchedLine();
          const client = yield* host.ready(
            pins === undefined ? {} : { policy: only(pins, app) },
            line.reads,
          );
          const asked = yield* host
            .counting(twoWaves(host, client, line, change(app, client)))
            .pipe(
              Effect.ensuring(what === "the person leaves" ? host.joinOrganization : Effect.void),
            );
          expect(successes(asked.result.first.answer), what).toBe(5);
          expect(asked.ran, what).toBe(5 + runs);
          expect(asked.shared, what).toBeGreaterThanOrEqual(runs === 0 ? 4 : 8);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "others-go-on-without-one": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.appWith(one, host.a);
        const line = watchedLine;
        const waiting = (
          during: (line: ReturnType<typeof watchedLine>, fibers: Waiting) => Effect.Effect<void>,
          breaks: (
            firstReadRuns: () => boolean,
          ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> = () => (work) =>
            work,
        ) =>
          Effect.gen(function* () {
            const own = line();
            const client = yield* host.ready({}, own.reads);
            yield* own.fill;
            const fibers: Waiting = [];
            for (const _ of times(7)) {
              const arrived = own.arrivals(1);
              fibers.push(yield* host.start(host.ask(client, "call", "notes.find")));
              yield* arrived;
            }
            yield* during(own, fibers);
            const exits = yield* breaks(own.firstReadRuns)(
              Effect.andThen(own.free(cloudConnections), Effect.forEach(fibers, Fiber.await)),
            );
            return exits.map((exit) =>
              Exit.isSuccess(exit) ? successes(exit.value.answer) === 1 : "left",
            );
          });
        type Waiting = Array<Fiber.Fiber<Effect.Success<ReturnType<Host["ask"]>>>>;
        const leaves = (fibers: Waiting, index: number) => {
          const fiber = fibers[index];
          return fiber === undefined ? Effect.void : Effect.asVoid(Fiber.interrupt(fiber));
        };
        const ran = true;

        expect(yield* waiting((_line, fibers) => leaves(fibers, 3))).toEqual([
          ran,
          ran,
          ran,
          "left",
          ran,
          ran,
          ran,
        ]);
        expect(yield* waiting((_line, fibers) => leaves(fibers, 0))).toEqual([
          "left",
          ran,
          ran,
          ran,
          ran,
          ran,
          ran,
        ]);
        expect(
          yield* waiting((own, fibers) =>
            Effect.sync(() =>
              own.afterNextRead(Effect.andThen(host.start(leaves(fibers, 0)), Effect.never)),
            ),
          ),
        ).toEqual(["left", ran, ran, ran, ran, ran, ran]);

        const failed = yield* host.counting(
          waiting(
            () => Effect.void,
            (firstReadRuns) => (work) => host.whileAppsFail(work, firstReadRuns),
          ),
        );
        expect(failed.result).toEqual(times(7).map(() => ran));
        expect(failed.missed).toBe(7);
        const lost = yield* waiting(
          () => Effect.void,
          (firstReadRuns) => (work) => host.whileConnectionsBreak(firstReadRuns, work),
        );
        expect(lost.slice(1)).toEqual(times(6).map(() => ran));
      }),
    { runs: 1, setup: hosted },
  ),
  "keys-are-read-for-each-call": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const tokenReads = (statements: ReadonlyArray<string>) =>
          statements.filter((text) => /from apikey k /u.test(text)).length;
        yield* host.clear;
        yield* host.appWith(one, host.a);
        yield* host.addApp("journal");
        const line = watchedLine();
        const client = yield* host.ready({ key: true }, line.reads);
        expect(yield* host.keyUsed(client)).toBe(true);
        const shared = yield* host.counting(host.program(client, together(30)));
        const unshared = yield* host.ready({ key: true }, undefined);
        const today = yield* host.counting(host.program(unshared, together(30)));
        expect(successes(shared.result.answer)).toBe(30);
        expect([shared.shared, shared.batches]).toEqual([0, today.batches]);
        expect(tokenReads(shared.result.statements)).toBe(tokenReads(today.result.statements));
        expect(without(callRecord, shared.result.statements).toSorted()).toEqual(
          without(callRecord, today.result.statements).toSorted(),
        );

        yield* line.fill;
        const deleted = yield* host.whileToolsDo(
          { write: host.endKey(client) },
          host.program(
            client,
            `await tools.notes.find({});
await tools.journal.write({});
return await Promise.allSettled(Array.from({ length: 12 }, () => tools.notes.find({})));`,
          ),
        );
        expect(deleted.ran.filter((ran) => ran.endsWith(".find"))).toHaveLength(1);
        yield* line.free(cloudConnections);
      }),
    { runs: 1, setup: hosted },
  ),
  "a-line-keeps-to-its-connections": property(
    { events: Schema.Array(Event).check(Schema.isBetweenLength(6, 50)) },
    ({ events }, { reached }) =>
      Effect.gen(function* () {
        const { world, ask } = lineOfReads();
        let verySlow = false;
        const asked = [];
        for (const event of events) {
          if ("key" in event) {
            const { running, failed } = world;
            const fiber = yield* ask(event.key);
            if (running >= cloudConnections) reached("waited");
            else if (!failed) expect(world.running).toBe(running + 1);
            if (event.does === "asks then leaves") {
              yield* pass(10);
              yield* Fiber.interrupt(fiber);
            } else asked.push({ fiber, key: event.key, changes: world.changes });
          } else if (event.does === "pass") yield* pass(event.millis);
          else if (event.does === "change") world.changes += 1;
          else if (event.does === "reads take") {
            world.lasts = event.millis;
            verySlow ||= event.millis > 5_000;
          } else world.failing = event.does === "database fails";
        }
        world.failing = false;
        world.lasts = readMillis;
        yield* pass(7_000 * (events.length + 2));
        if (!verySlow) expect(world.most).toBeLessThanOrEqual(cloudConnections);
        for (const { fiber, key, changes } of asked) {
          expect(fiber.pollUnsafe()).toBeDefined();
          const exit = yield* Fiber.await(fiber);
          if (Exit.isFailure(exit)) {
            expect(world.failed).toBe(true);
            continue;
          }
          expect(exit.value.key).toBe(key);
          expect(exit.value.changes).toBeGreaterThanOrEqual(changes);
        }
        expect(world.running).toBe(0);

        const none = undefined;
        const one = yield* readsWithSilentOnes(2, 6, [1]);
        yield* pass(990);
        expect(yield* one.answers).toEqual([none, none, none, none, none, none]);
        yield* pass(10 + 2 * readMillis);
        expect(yield* one.answers).toEqual([none, "read 2", ...times(4, "read 3")]);
        expect(one.reads()).toBe(3);
        expect(one.marks()).toEqual([none, ...times(5, "late")]);
        yield* one.end;

        const more = yield* readsWithSilentOnes(3, 5, [1, 2, 4]);
        yield* pass(1_000 + readMillis + 4_990);
        expect(yield* more.answers).toEqual([none, none, "read 3", none, none]);
        yield* pass(10 + readMillis);
        expect(yield* more.answers).toEqual([none, none, "read 3", none, "read 5"]);
        yield* more.end;
      }),
    { runs: 150, mustReach: ["waited"] },
  ),
  "whatever-changes-the-answers-are-the-same": property(
    {
      needs: Schema.Literals(["one", "many"]),
      links: Schema.Literals(["a", "a b", "b a"]),
      pins: Schema.Literals(["none", "none", "a", "a b", "b a"]),
      rounds: Schema.Array(Round).check(Schema.isBetweenLength(2, 5)),
    },
    ({ needs, links, pins, rounds }, { setup: host, reached }) =>
      Effect.gen(function* () {
        const ids = (names: string) =>
          names
            .split(" ")
            .filter((name) => name !== "")
            .map((name) => (name === "a" ? host.a : host.b));
        const slots = { one, many };
        const answered = (line: SharedReads | undefined) =>
          Effect.gen(function* () {
            yield* host.clear;
            const app = yield* host.appWith(slots[needs], ...ids(links));
            const journal = yield* host.addApp("journal");
            const switches = yield* host.addApp("switch");
            const policyOf = (to: string) =>
              only(to === "none" ? undefined : ids(to), app, journal, switches);
            const client = yield* host.ready({ policy: policyOf(pins) }, line);
            const become = (change: typeof Round.Type.change) => {
              const [what, ...names] = change.split(" ");
              const to = names.join(" ");
              if (what === "links") return host.make(host.links(app, { service: ids(to) }));
              if (what === "pins") return host.grantTo(client, policyOf(to));
              if (what === "needs")
                return host.make(host.deploy(app, to === "one" ? slots.one : slots.many));
              return what === "nothing"
                ? Effect.void
                : host.share(app, what === "hides" ? "private" : "everyone");
            };
            const changes = rounds.map(({ change }) => become(change));
            const code = [
              "const out = [];",
              "const said = (call) => call.then((value) => value.app, (error) => error.message);",
              "const sideBySide = (count, slugs, tool) => Promise.all(Array.from({ length: count },",
              "  (_, index) => said(tools[slugs[index % slugs.length]][tool]({}))));",
              ...rounds.map(
                ({ calls, slugs, tool }) =>
                  `await said(tools.switch.write({}));
out.push(await sideBySide(${calls}, ${JSON.stringify(slugs.split(" "))}, "${tool}"));`,
              ),
              "return out;",
            ].join("\n");
            const asked = yield* host.counting(
              host.whileToolsDo(
                {
                  write: Effect.suspend(() => Effect.asVoid(changes.shift() ?? Effect.void)),
                },
                host.program(client, code),
              ),
            );
            const named = (text: string) =>
              text
                .replaceAll(app, "notes")
                .replaceAll(journal, "journal")
                .replaceAll(switches, "switch");
            if (asked.shared > 0) reached("shared");
            if (rounds.some(({ calls, slugs }) => calls > 6 && slugs !== "notes"))
              reached("two apps side by side");
            if (/Unknown tool|AccountRequired|AccountsChanged/u.test(asked.result.answer))
              reached("refused");
            if (new Set(asked.result.used.map(({ user }) => user["service"]?.join())).size > 2)
              reached("other accounts later");
            return {
              ...outcomeOf(named(asked.result.answer)),
              ran: asked.result.ran.map(named).toSorted(),
              used: asked.result.used.map((used) => JSON.stringify(used)).toSorted(),
            };
          });
        const shared = yield* answered(watchedLine().reads);
        const today = yield* answered(undefined);
        expect(shared.ran).toEqual(today.ran);
        expect(shared.used).toEqual(today.used);
        expect(shared.program).toEqual(today.program);
        expect(shared.calls).toEqual(today.calls);
      }),
    {
      runs: 30,
      setup: hosted,
      mustReach: ["shared", "refused", "two apps side by side", "other accounts later"],
    },
  ),
});
