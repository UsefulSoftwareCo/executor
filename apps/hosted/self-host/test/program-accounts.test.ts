import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  rememberedApps,
  type Accounts,
  type Policy,
  type Question,
  type Slots,
  type UsedAccounts,
} from "../testing/remembered-apps.ts";
import declarations from "./program-accounts.verifies.ts";

const one = { scope: "user", cardinality: "one" } as const;
const many = { scope: "user", cardinality: "many" } as const;
const team = { scope: "app", cardinality: "one" } as const;
const shapes = {
  one: { service: one },
  two: { service: one, other: one },
  many: { service: many },
  team: { service: one, team },
  mail: { mail: one },
} satisfies Readonly<Record<string, Slots>>;
const noAccount = "app";

interface State {
  readonly needs: keyof typeof shapes;
  readonly own: Accounts;
  readonly shared: Accounts;
  readonly pins: ReadonlyArray<string> | undefined;
}
const chosen = ({ needs, own, shared, pins }: State): UsedAccounts => {
  const pick = (scope: "user" | "app", links: Accounts) =>
    Object.fromEntries(
      Object.entries<Slots[string]>(shapes[needs])
        .filter(([, slot]) => slot.scope === scope)
        .map(([name, { cardinality }]) => {
          const allowed = (links[name] ?? []).filter(
            (id) => scope === "app" || pins === undefined || pins.includes(id),
          );
          return [name, cardinality === "one" ? allowed.slice(-1) : allowed.toSorted()];
        }),
    );
  return { app: pick("app", shared), user: pick("user", own) };
};
const inOrder = ({ app, user }: UsedAccounts): UsedAccounts => {
  const sorted = (scope: Accounts) =>
    Object.fromEntries(Object.entries(scope).map(([slot, ids]) => [slot, ids.toSorted()]));
  return { app: sorted(app), user: sorted(user) };
};
const lacksOne = (state: State) => {
  const { app, user } = chosen(state);
  return Object.entries<Slots[string]>(shapes[state.needs]).some(
    ([slot, { cardinality }]) =>
      cardinality === "one" && (app[slot] ?? user[slot] ?? []).length === 0,
  );
};
const same = (left: State, right: State) =>
  JSON.stringify(chosen(left)) === JSON.stringify(chosen(right));

type During = Question | "a tool";
const program = (calls: number) => `const out = [];
for (let call = 0; call < ${calls}; call += 1) {
  if (call > 0) await tools.journal.write({});
  try {
    await tools.notes.find({});
    out.push("ran");
  } catch (error) {
    out.push(error.message);
  }
}
return out;`;
const executionOf = (answer: string) =>
  (
    JSON.parse(answer) as {
      readonly structuredContent: {
        readonly execution: {
          readonly ok: boolean;
          readonly value: ReadonlyArray<string>;
          readonly toolCalls: ReadonlyArray<{ readonly name: string; readonly outcome: string }>;
          readonly error?: {
            readonly response: { readonly recovery: { readonly action: string } };
          };
        };
      };
    }
  ).structuredContent.execution;

const hosted = Effect.gen(function* () {
  const host = yield* rememberedApps;
  const [a, b, c] = [yield* host.ownAccount, yield* host.ownAccount, yield* host.ownAccount];
  const [t, u] = [yield* host.sharedAccount, yield* host.sharedAccount];
  const mail = yield* host.mailAccount;
  const start = (first: State, cloud = false, newFormat = false) =>
    Effect.gen(function* () {
      yield* host.clear;
      const journal = yield* host.addApp("journal");
      const app = yield* host.addApp("notes", { newFormat });
      let now = first;
      const policyOf = ({ pins }: State) =>
        ({
          kind: "tools",
          approval: "client",
          apps: [
            {
              app,
              tools: { kind: "all" },
              ...(pins === undefined
                ? {}
                : {
                    targets: pins.map((id) =>
                      id === noAccount ? { kind: "app" } : { kind: "account", id },
                    ),
                  }),
            },
            { app: journal, tools: { kind: "all" } },
          ],
        }) as unknown as Policy;
      const change = (next: State) => [
        ...host.links(app, next.own, next.shared),
        ...(next.needs === now.needs ? [] : host.deploy(app, shapes[next.needs])),
      ];
      yield* host.make([
        ...change(first),
        ...(newFormat ? [] : host.deploy(app, shapes[first.needs])),
      ]);
      const client = cloud
        ? yield* host.newCloudClient(policyOf(first))
        : host.newClient(policyOf(first));
      const become = (next: State) =>
        Effect.gen(function* () {
          host.regrant(client, policyOf(next));
          yield* host.make(change(next));
          now = next;
        });
      const ofApp = (asked: Effect.Success<ReturnType<typeof host.ask>>) =>
        asked.used.filter((_, index) => asked.ran[index]?.startsWith(`${app}.`)).map(inOrder);
      const whileItRuns = (
        during: During,
        changes: ReadonlyArray<Effect.Effect<void>>,
        code = program(changes.length + 1),
      ) =>
        Effect.gen(function* () {
          if (during === "a tool") {
            const left = [...changes];
            const next = Effect.suspend(() => left.shift() ?? Effect.void);
            const asked = yield* host.whileToolsDo({ write: next }, host.program(client, code));
            return { answer: asked.answer, used: ofApp(asked) };
          }
          return yield* host.whileAsking(
            "write",
            during,
            Effect.gen(function* () {
              let asked = yield* host.program(client, code);
              const used = [...ofApp(asked)];
              for (const next of changes) {
                yield* next;
                asked = yield* host.accept(client, asked.asked);
                used.push(...ofApp(asked));
              }
              return { answer: asked.answer, used };
            }),
          );
        });
      return {
        app,
        client,
        become,
        change,
        whileItRuns,
        next: Effect.map(host.ask(client, "execute", "notes.find"), ofApp),
        ask: (by: "call" | "execute", ...paths: ReadonlyArray<string>) =>
          Effect.map(host.ask(client, by, ...paths), (asked) => ({
            answer: asked.answer,
            used: ofApp(asked),
          })),
      };
    });
  return { ...host, a, b, c, t, u, mail, start };
});
type Host = Effect.Success<typeof hosted>;

const linked = (service: ReadonlyArray<string>, pins?: ReadonlyArray<string>): State => ({
  needs: "one",
  own: { service },
  shared: {},
  pins,
});
const switches = ({ a, b, t, u }: Host) => {
  const both = [a, b];
  const swapped = (service: string, other: string): State => ({
    needs: "two",
    own: { service: [service], other: [other] },
    shared: {},
    pins: both,
  });
  const shared = (id: string): State => ({
    needs: "team",
    own: { service: [a] },
    shared: { team: [id] },
    pins: [a],
  });
  const all = (ids: ReadonlyArray<string>): State => ({ ...linked(ids, both), needs: "many" });
  return {
    "a pin is added, for a newer account": [linked(both, [a]), linked(both, both)],
    "all pins are removed, with a newer account linked": [linked(both, [a]), linked(both)],
    "the connection gets its first pins": [linked(both), linked(both, [noAccount, a])],
    "a second pinned account is linked": [linked([a], both), linked(both, both)],
    "its account is unlinked, another pinned one is linked": [
      linked(both, both),
      linked([a], both),
    ],
    "accounts swap requirements": [swapped(a, b), swapped(b, a)],
    "the shared account is replaced": [shared(t), shared(u)],
    "one more of many accounts is linked": [all([a]), all(both)],
    "one of many accounts is unlinked": [all(both), all([a])],
    "a deploy adds a requirement": [{ ...swapped(a, b), needs: "one" }, swapped(a, b)],
    "a deploy drops a requirement": [swapped(a, b), { ...swapped(a, b), needs: "one" }],
  } satisfies Readonly<Record<string, readonly [State, State]>>;
};

const refused = expect.stringContaining("AppAccountsChanged");
const sideBySide = `const find = async () => {
  try {
    return await tools.notes.find({});
  } catch (error) {
    return error.message;
  }
};
return await Promise.all([find(), find(), find()]);`;
const neverTwoSets = (
  host: Host,
  ask: (run: Effect.Success<ReturnType<Host["start"]>>) => ReturnType<typeof run.ask>,
) =>
  Effect.gen(function* () {
    const cases = switches(host);
    for (const [before, after] of [
      cases["a second pinned account is linked"],
      cases["the shared account is replaced"],
    ])
      for (const cloud of [false, true]) {
        let split = 0;
        let requestEnded = false;
        for (const reads of Array.from({ length: 60 }, (_, index) => index + 1)) {
          if (requestEnded) break;
          const run = yield* host.start(before, cloud);
          const asked = yield* host.afterReads(reads, run.change(after), ask(run));
          requestEnded = !asked.changed;
          const sets = new Set(asked.used.map((used) => JSON.stringify(used)));
          expect(sets.size, `changed after ${reads} reads`).toBeLessThanOrEqual(1);
          if (asked.answer.includes("AppAccountsChanged")) split += 1;
        }
        expect(split).toBeGreaterThan(0);
        expect(requestEnded).toBe(true);
      }
  });

const Pins = Schema.Literals(["none", "none", "none", "a", "b", "a b", "b a", "app a", "app b"]);
const Links = Schema.Literals(["", "a", "a", "b", "b", "a b", "b a"]);
const Shared = Schema.Literals(["t", "u"]);
const Needs = Schema.Literals(["one", "two", "many", "team"]);
const Step = Schema.Union([
  Schema.Struct({ changes: Schema.Literal("nothing") }),
  Schema.Struct({ changes: Schema.Literals(["pins", "pins"]), to: Pins }),
  Schema.Struct({ changes: Schema.Literals(["service", "service", "other"]), to: Links }),
  Schema.Struct({ changes: Schema.Literal("team"), to: Shared }),
  Schema.Struct({ changes: Schema.Literal("needs"), to: Needs }),
]);

tests(declarations, {
  "other-accounts-are-refused": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        for (const [change, [before, after]] of Object.entries(switches(host)))
          for (const during of ["a tool", "approval", "input"] as const)
            for (const cloud of [false, true]) {
              if (cloud && during === "a tool" && before.pins !== after.pins) continue;
              const what = `${change}, during ${during}${cloud ? " on Cloud" : ""}`;
              const run = yield* host.start(before, cloud);
              const asked = yield* run.whileItRuns(during, [run.become(after)]);
              const [first, second] = executionOf(asked.answer).value;
              expect(first, what).toBe("ran");
              expect(second, what).toContain("AppAccountsChanged");
              expect(asked.used, what).toEqual([chosen(before)]);
              expect(yield* run.next, `${what}, the next request`).toEqual([chosen(after)]);
            }
      }),
    { runs: 1, setup: hosted },
  ),
  "the-same-accounts-go-on": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b, c, mail } = host;
        const kept: Readonly<Record<string, readonly [State, State]>> = {
          "another pin is removed": [linked([b, a], [a, b]), linked([b, a], [a])],
          "a pin is added, for an older account": [linked([b, a], [a]), linked([b, a], [a, b])],
          "the connection gets its first pins": [linked([a]), linked([a], [noAccount, a])],
          "an account without a pin is linked": [linked([a], [a]), linked([a, c], [a])],
        };
        for (const during of ["a tool", "approval", "input"] as const) {
          for (const [change, [before, after]] of Object.entries(kept)) {
            const run = yield* host.start(before);
            const asked = yield* run.whileItRuns(during, [run.become(after)]);
            expect(executionOf(asked.answer).value, change).toEqual(["ran", "ran"]);
            expect(asked.used, change).toEqual([chosen(before), chosen(before)]);
          }
          const run = yield* host.start(linked([a], [a]));
          const asked = yield* run.whileItRuns(during, [
            host.reconnect(a),
            host.rename(run.app, "renamed"),
            host.make(host.deploy(run.app, shapes.one)),
          ]);
          expect(executionOf(asked.answer).value).toEqual(["ran", "ran", "ran", "ran"]);
          expect(new Set(asked.used.map((used) => used.user["service"]?.join()))).toEqual(
            new Set([a]),
          );

          const signedIn: State = {
            needs: "mail",
            own: { mail: [mail] },
            shared: {},
            pins: [mail],
          };
          const renewing = yield* host.start(signedIn);
          const tokens = [host.renewedTokens()];
          const count = Effect.sync(() => {
            tokens.push(host.renewedTokens());
          });
          const renewed = yield* renewing.whileItRuns(during, [count, count]);
          yield* count;
          expect(executionOf(renewed.answer).value).toEqual(["ran", "ran", "ran"]);
          expect(renewed.used).toEqual([chosen(signedIn), chosen(signedIn), chosen(signedIn)]);
          expect(new Set(tokens).size).toBe(4);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "calls-side-by-side-use-one-set": property(
    {},
    (_, { setup: host }) => neverTwoSets(host, (run) => run.whileItRuns("a tool", [], sideBySide)),
    { runs: 1, setup: hosted },
  ),
  "a-call-request-uses-one-set": property(
    {},
    (_, { setup: host }) =>
      neverTwoSets(host, (run) => run.ask("call", "notes.find", "notes.find", "notes.find")),
    { runs: 1, setup: hosted },
  ),
  "a-refusal-keeps-the-first-accounts": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b } = host;
        const before = linked([a], [a, b]);
        const run = yield* host.start(before);
        const asked = yield* run.whileItRuns("approval", [
          run.become(linked([a, b], [a, b])),
          Effect.void,
          run.become(before),
        ]);
        expect(executionOf(asked.answer).value).toEqual(["ran", refused, refused, "ran"]);
        expect(asked.used).toEqual([chosen(before), chosen(before)]);
      }),
    { runs: 1, setup: hosted },
  ),
  "a-pinned-call-binds-the-rest": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b } = host;
        for (const [pinned, outcome] of [
          [linked([a], [noAccount, a]), "ran"],
          [linked([a, b], [noAccount, a, b]), refused],
        ] as const) {
          const run = yield* host.start(linked([a]));
          const asked = yield* run.whileItRuns("approval", [
            run.become(pinned),
            run.become(linked([a, b])),
          ]);
          expect(executionOf(asked.answer).value).toEqual(["ran", outcome, refused]);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "without-pins-each-call-uses-what-is-linked": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const changes = Object.entries(switches(host)).flatMap(([change, states]) => {
          const [before, after] = states.map((state): State => ({ ...state, pins: undefined }));
          return before === undefined || after === undefined || same(before, after)
            ? []
            : [{ change, before, after }];
        });
        expect(changes.length).toBeGreaterThan(5);
        for (const { change, before, after } of changes)
          for (const during of ["a tool", "approval", "input"] as const) {
            const run = yield* host.start(before);
            const asked = yield* run.whileItRuns(during, [run.become(after)]);
            expect(executionOf(asked.answer).value, change).toEqual(["ran", "ran"]);
            expect(asked.used, change).toEqual([chosen(before), chosen(after)]);
          }
      }),
    { runs: 1, setup: hosted },
  ),
  "programs-of-a-session-stay-apart": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b } = host;
        const [before, after] = [linked([a], [a, b]), linked([a, b], [a, b])];
        for (const cloud of [false, true]) {
          const run = yield* host.start(before, cloud);
          const inBetween: Array<UsedAccounts> = [];
          const asked = yield* run.whileItRuns("approval", [
            Effect.gen(function* () {
              yield* run.become(after);
              inBetween.push(...(yield* run.next));
            }),
          ]);
          expect(inBetween).toEqual([chosen(after)]);
          expect(executionOf(asked.answer).value).toEqual(["ran", refused]);
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "a-refusal-asks-for-what-is-left": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b } = host;
        const run = yield* host.start(linked([a], [a, b]));
        const { answer } = yield* run.whileItRuns(
          "approval",
          [run.become(linked([a, b], [a, b]))],
          "await tools.notes.find({}); await tools.journal.write({}); await tools.notes.write({});",
        );
        const { ok, toolCalls, error } = executionOf(answer);
        expect(ok).toBe(false);
        expect(toolCalls.map(({ name, outcome }) => `${name}: ${outcome}`)).toEqual([
          "notes.find: success",
          "journal.write: success",
          "notes.write: failure",
        ]);
        const action = error?.response.recovery.action;
        expect(action).toMatch(/^Ask the user before writing with the accounts linked now\./u);
        expect(action).toContain("Do what is left in a new execute or call.");
        expect(action).toContain("do not repeat calls marked success");
        expect(answer).not.toMatch(/(?:then|and) run (?:the program|execute) again/u);
        expect(answer).not.toContain("Retryable (unchanged call): yes");
      }),
    { runs: 1, setup: hosted },
  ),
  "new-format-apps-keep-the-allowed-accounts": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b } = host;
        const pinned = (pins?: ReadonlyArray<string>) => ({
          app: {},
          user: { pinned: (pins ?? []).toSorted() },
        });
        for (const [before, after, second] of [
          [[a], [b], refused],
          [[a], [a, b], refused],
          [[a], undefined, refused],
          [undefined, [a], refused],
          [[a, b], [b, a], refused],
          [[b, a], [b, a], "ran"],
          [undefined, undefined, "ran"],
        ] as const)
          for (const during of ["a tool", "approval"] as const) {
            const run = yield* host.start(linked([], before), false, true);
            const asked = yield* run.whileItRuns(during, [run.become(linked([], after))]);
            expect(executionOf(asked.answer).value).toEqual(["ran", second]);
            expect(asked.used).toEqual([
              pinned(before),
              ...(second === "ran" ? [pinned(after)] : []),
            ]);
            expect(yield* run.next).toEqual([pinned(after)]);
          }
        const run = yield* host.start(linked([a], [a]));
        const asked = yield* run.whileItRuns("approval", [host.reformat(run.app)]);
        expect(executionOf(asked.answer).value).toEqual(["ran", "ran"]);
        expect(asked.used).toEqual([chosen(linked([a], [a])), pinned([a])]);
      }),
    { runs: 1, setup: hosted },
  ),
  "whatever-changes-one-set-of-accounts": property(
    {
      cloud: Schema.Boolean,
      warm: Schema.Boolean,
      during: Schema.Literals(["a tool", "approval", "input"]),
      first: Schema.Struct({
        pins: Pins,
        service: Links,
        other: Links,
        team: Shared,
        needs: Needs,
      }),
      steps: Schema.Array(Step).check(Schema.isBetweenLength(1, 5)),
    },
    ({ cloud, warm, during, first, steps }, { setup: host, reached, trace }) =>
      Effect.gen(function* () {
        const ids = (names: string) =>
          names.split(" ").flatMap((name) => {
            const id = { a: host.a, b: host.b, t: host.t, u: host.u, app: noAccount }[name];
            return id === undefined ? [] : [id];
          });
        const stateOf = ({ pins, service, other, team, needs }: typeof first): State => ({
          needs,
          own: { service: ids(service), other: ids(other) },
          shared: { team: ids(team) },
          pins: pins === "none" ? undefined : ids(pins),
        });
        const settings = [first];
        for (const step of steps) {
          const before = settings.at(-1) ?? first;
          settings.push(
            step.changes === "nothing" ? before : { ...before, [step.changes]: step.to },
          );
        }
        const [start = stateOf(first), ...later] = settings.map(stateOf);
        const run = yield* host.start(start, cloud && during !== "a tool");
        if (warm) for (const by of ["call", "execute"] as const) yield* run.ask(by, "notes.find");
        const asked = yield* run.whileItRuns(during, later.map(run.become));
        const outcomes = executionOf(asked.answer).value;
        trace({ outcomes, used: asked.used });
        expect(outcomes).toHaveLength(settings.length);
        const used = [...asked.used];
        let kept: State | undefined;
        let bound = false;
        for (const [index, now] of [start, ...later].entries()) {
          const outcome = outcomes[index] ?? "";
          const isPinned = now.pins !== undefined;
          if (outcome === "ran") {
            expect(used.shift()).toEqual(chosen(now));
            bound ||= isPinned;
            if (kept !== undefined && !same(kept, now)) {
              expect(bound).toBe(false);
              reached("other accounts without pins");
            } else if (kept !== undefined && bound) reached("the same accounts under pins");
            kept ??= now;
          } else if (outcome.includes("AppAccountsChanged")) {
            bound ||= isPinned;
            expect(bound).toBe(true);
            expect(kept !== undefined && !same(kept, now)).toBe(true);
            reached(isPinned ? "refused under pins" : "refused after its pins were removed");
          } else {
            const allows = (ids: ReadonlyArray<string>) =>
              (ids.length === 0 ? [noAccount] : ids).every((id) => now.pins?.includes(id) ?? true);
            const allowed =
              allows(start.pins === undefined ? [] : Object.values(chosen(start).user).flat()) &&
              allows(Object.values(chosen(now).user).flat());
            expect(lacksOne(start) || lacksOne(now) || !allowed, outcome).toBe(true);
            reached("refused as before");
          }
        }
        expect(used).toEqual([]);
      }),
    {
      runs: 80,
      setup: hosted,
      mustReach: [
        "other accounts without pins",
        "the same accounts under pins",
        "refused under pins",
        "refused after its pins were removed",
        "refused as before",
      ],
    },
  ),
});
