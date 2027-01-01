import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  rememberedApps,
  type Policy,
  type Question,
  type Round,
} from "../testing/remembered-apps.ts";
import declarations from "./answered-calls.verifies.ts";

const noAccount = "app";
const notLinked = "NotLinked";
interface State {
  readonly pins: ReadonlyArray<string> | undefined;
  readonly service: ReadonlyArray<string>;
  readonly team: string;
}
type Way = "call" | "execute" | "page" | "after a restart";
interface Asked {
  readonly waits: Question;
  readonly by: Way;
  readonly cloud: boolean;
  readonly approved?: true;
}
const waysOf = (waits: Question): ReadonlyArray<Asked> => [
  { waits, by: "call", cloud: false },
  { waits, by: "call", cloud: true },
  { waits, by: "execute", cloud: false },
  { waits, by: "execute", cloud: true },
  { waits, by: "page", cloud: false },
  ...(waits === "input"
    ? ([false, true] as const).map((cloud): Asked => ({ waits, by: "after a restart", cloud }))
    : []),
];
const approvedWays = waysOf("input")
  .filter(({ by }) => by !== "page")
  .map((way): Asked => ({ ...way, approved: true }));
const everyWay = [...waysOf("approval"), ...waysOf("input")];

const pinned = ({ pins }: State) => pins?.filter((id) => id !== noAccount);
const accountsOf = ({ service, team }: Round) => ({ service, team });
const offered = (state: State) => {
  const linked = state.service.length === 0 ? [notLinked] : state.service;
  const first = pinned(state)?.find((id) => state.service.includes(id));
  return pinned(state) === undefined ? linked : [first ?? notLinked];
};

const hosted = Effect.gen(function* () {
  const host = yield* rememberedApps;
  const [a, b, c] = [yield* host.ownAccount, yield* host.ownAccount, yield* host.ownAccount];
  const [t, u] = [yield* host.sharedAccount, yield* host.sharedAccount];
  const start = (first: State, { waits, by, cloud, approved }: Asked, newFormat = true) =>
    Effect.gen(function* () {
      yield* host.clear;
      const app = yield* host.addApp("notes", { newFormat, account: true });
      const policyOf = ({ pins }: State) =>
        ({
          kind: "tools",
          approval: by === "page" ? "browser" : "client",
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
          ],
        }) as unknown as Policy;
      const link = ({ service, team }: State) =>
        host.make(
          newFormat ? host.newLinks(app, { service, team: [team] }) : host.links(app, { service }),
        );
      yield* link(first);
      const client = cloud
        ? yield* host.newCloudClient(policyOf(first))
        : by === "page"
          ? host.newBrowserClient(policyOf(first))
          : host.newClient(policyOf(first));
      if (approved === true) host.acceptApprovals(client);
      const become = (next: State) =>
        Effect.gen(function* () {
          host.regrant(client, policyOf(next));
          yield* link(next);
        });
      const tool = waits === "approval" || approved === true ? "write" : "find";
      let waiting: string | undefined;
      const shown = Effect.map(
        Effect.suspend(() => host.openPage(client, waiting)),
        ({ status, text }) => (status === 200 ? (JSON.parse(text) as object) : { page: status }),
      );
      const answered = (meanwhile: Effect.Effect<void>) =>
        host.whileAsking(
          tool,
          waits,
          Effect.gen(function* () {
            const asked = yield* by === "execute"
              ? host.ask(client, "execute", `notes.${tool}`)
              : host.askOne(client, `notes.${tool}`);
            expect(asked.asked, asked.answer).toBeDefined();
            waiting = asked.asked;
            yield* meanwhile;
            if (by === "after a restart") yield* host.restart(client);
            const page = by === "page" ? yield* host.approveOnPage(client, asked.asked) : undefined;
            const before = asked.rounds.map(accountsOf);
            if (page !== undefined && page.status !== 200)
              return { before, after: [], ran: [], answer: `the page answered ${page.status}` };
            const done = yield* page === undefined
              ? host.accept(client, asked.asked)
              : host.collect(client, asked.asked);
            return {
              before,
              after: done.rounds.map(accountsOf),
              ran: done.used,
              answer: done.answer,
            };
          }),
        );
      const next = Effect.map(host.ask(client, "execute", "notes.find"), ({ rounds }) =>
        rounds.map(accountsOf),
      );
      return { app, become, answered, shown, next };
    });
  return { ...host, a, b, c, t, u, start };
});
type Host = Effect.Success<typeof hosted>;

const nameOf = ({ waits, by, cloud, approved }: Asked) =>
  `${waits}${approved === true ? " to an approved call" : ""}, ${by}${cloud ? ", joined as Cloud joins it" : ""}`;

const goesOn = (host: Host, ways: ReadonlyArray<Asked>) =>
  Effect.gen(function* () {
    const { a, b, c, t } = host;
    const both = { service: [a, b], team: t };
    for (const [change, account, first, then] of [
      ["one pin", a, { ...both, pins: [a] }, { ...both, pins: [a] }],
      ["the first of two pins", b, { ...both, pins: [b, a] }, { ...both, pins: [b, a] }],
      ["a pin beside no account", a, { ...both, pins: ["app", a] }, { ...both, pins: ["app", a] }],
      [
        "an account without a pin is linked",
        a,
        { ...both, pins: [a] },
        { ...both, pins: [a], service: [c, b, a] },
      ],
    ] as const)
      for (const way of ways) {
        const run = yield* host.start(first, way);
        const { before, after, answer } = yield* run.answered(run.become(then));
        const what = `${change}, ${nameOf(way)}: ${answer}`;
        expect(before, what).toEqual(way.waits === "input" ? [{ service: account, team: t }] : []);
        expect(after, what).toEqual([{ service: account, team: t }]);
      }
  });

const refuses = (
  host: Host,
  changes: Readonly<Record<string, readonly [State, State]>>,
  ways: ReadonlyArray<Asked>,
) =>
  Effect.gen(function* () {
    for (const [change, [first, then]] of Object.entries(changes))
      for (const way of ways) {
        const run = yield* host.start(first, way);
        const { after, answer } = yield* run.answered(run.become(then));
        const what = `${change}, ${nameOf(way)}: ${answer}`;
        expect(after, what).toEqual([]);
        expect(answer, what).toMatch(/changed|forbidden|the page answered 403/u);
        const next = yield* run.next;
        expect(next, what).toHaveLength(1);
        expect(offered(then), what).toContain(next[0]?.service);
      }
  });

const closed = { status: "unavailable" };
const open = expect.objectContaining({ status: "pending", appName: "notes" });

const Pins = Schema.Literals(["none", "a", "b", "a b", "a b", "b a", "app a", "app a b"]);
const Links = Schema.Literals(["", "a", "a", "b", "b", "a b", "b a", "a c"]);
const Setting = Schema.Struct({
  pins: Pins,
  service: Links,
  team: Schema.Literals(["t", "t", "u"]),
});

tests(declarations, {
  "an-approved-call-runs": property({}, (_, { setup: host }) => goesOn(host, waysOf("approval")), {
    runs: 1,
    setup: hosted,
  }),
  "an-answered-question-goes-on": property(
    {},
    (_, { setup: host }) => goesOn(host, waysOf("input")),
    { runs: 1, setup: hosted },
  ),
  "an-approved-calls-question-goes-on": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* goesOn(host, approvedWays);
        const { a, b, t } = host;
        const both = { service: [a, b], team: t };
        yield* refuses(
          host,
          {
            "the pin moves": [
              { ...both, pins: [a] },
              { ...both, pins: [b] },
            ],
          },
          approvedWays,
        );
      }),
    { runs: 1, setup: hosted },
  ),
  "changed-pins-are-refused": property(
    {},
    (_, { setup: host }) => {
      const { a, b, t } = host;
      const both = { service: [a, b], team: t };
      return refuses(
        host,
        {
          "the pin moves": [
            { ...both, pins: [a] },
            { ...both, pins: [b] },
          ],
          "the pin beside no account moves": [
            { ...both, pins: [noAccount, a] },
            { ...both, pins: [noAccount, b] },
          ],
          "the order changes": [
            { ...both, pins: [a, b] },
            { ...both, pins: [b, a] },
          ],
          "a pin is added": [
            { ...both, pins: [a] },
            { ...both, pins: [a, b] },
          ],
          "the pin in use is removed": [
            { ...both, pins: [a, b] },
            { ...both, pins: [b] },
          ],
          "all pins are removed": [
            { ...both, pins: [a] },
            { ...both, pins: undefined },
          ],
          "the connection gets its first pins": [
            { ...both, pins: undefined },
            { ...both, pins: [noAccount, a] },
          ],
        },
        everyWay,
      );
    },
    { runs: 1, setup: hosted },
  ),
  "a-restart-keeps-the-order-of-the-pins": property(
    {},
    (_, { setup: host }) => {
      const { a, b, t } = host;
      const both = { service: [a, b], team: t };
      return refuses(
        host,
        {
          "the order changes": [
            { ...both, pins: [a, b] },
            { ...both, pins: [b, a] },
          ],
          "the order changes beside no account": [
            { ...both, pins: [noAccount, b, a] },
            { ...both, pins: [noAccount, a, b] },
          ],
        },
        waysOf("input").filter(({ by }) => by === "after a restart"),
      );
    },
    { runs: 1, setup: hosted },
  ),
  "changed-links-are-refused": property(
    {},
    (_, { setup: host }) => {
      const { a, b, t, u } = host;
      const linked = (pins: ReadonlyArray<string>, service: ReadonlyArray<string>, team = t) => ({
        pins,
        service,
        team,
      });
      return refuses(
        host,
        {
          "its account is unlinked, another pinned one is linked": [
            linked([a, b], [a, b]),
            linked([a, b], [b]),
          ],
          "the same beside no account": [
            linked([noAccount, a, b], [a, b]),
            linked([noAccount, a, b], [b]),
          ],
          "its account is unlinked": [linked([a], [a]), linked([a], [])],
          "a pinned account that comes first is linked": [
            linked([a, b], [b]),
            linked([a, b], [a, b]),
          ],
          "the shared account is replaced": [linked([a], [a]), linked([a], [a], u)],
        },
        everyWay,
      );
    },
    { runs: 1, setup: hosted },
  ),
  "the-page-offers-only-what-can-run": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b, c, t, u } = host;
        const both: State = { pins: [a, b], service: [a, b], team: t };
        const without: State = { ...both, pins: undefined };
        for (const [change, first, then, offers] of [
          ["the pin moves", { ...both, pins: [a] }, { ...both, pins: [b] }, closed],
          ["the order changes", both, { ...both, pins: [b, a] }, closed],
          ["all pins are removed", both, without, closed],
          ["the first pins", without, { ...both, pins: [noAccount, a] }, closed],
          ["its account is unlinked", both, { ...both, service: [b] }, closed],
          ["the shared account is replaced", both, { ...both, team: u }, closed],
          ["nothing", both, both, open],
          ["an account without a pin is linked", both, { ...both, service: [c, a, b] }, open],
          ["another account, without pins", without, { ...without, service: [c] }, open],
        ] as const)
          for (const waits of ["approval", "input"] as const) {
            const what = `${change}, ${waits}`;
            const run = yield* host.start(first, { waits, by: "page", cloud: false });
            const { after, answer } = yield* run.answered(
              Effect.gen(function* () {
                expect(yield* run.shown, `before: ${what}`).toEqual(open);
                yield* run.become(then);
                expect(yield* run.shown, what).toEqual(offers);
                yield* run.become(first);
                expect(yield* run.shown, `changed back: ${what}`).toEqual(open);
              }),
            );
            expect(after, `${what}: ${answer}`).toHaveLength(1);
            expect(offered(first), what).toContain(after[0]?.service);
          }
      }),
    { runs: 1, setup: hosted },
  ),
  "lost-access-runs-nothing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, t } = host;
        for (const pins of [[a], [noAccount, a], undefined])
          for (const way of everyWay)
            for (const lost of ["the app", "the organization"] as const) {
              const run = yield* host.start({ pins, service: [a], team: t }, way);
              const { after, ran, answer } = yield* run
                .answered(
                  lost === "the app" ? host.share(run.app, "private") : host.leaveOrganization,
                )
                .pipe(
                  Effect.ensuring(
                    lost === "the app" ? Effect.void : Effect.ignore(host.joinOrganization),
                  ),
                );
              expect([after, ran], `lost ${lost}, ${nameOf(way)}: ${answer}`).toEqual([[], []]);
            }
      }),
    { runs: 1, setup: hosted },
  ),
  "other-calls-stay-as-they-were": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const { a, b, t, u } = host;
        for (const way of everyWay) {
          const run = yield* host.start({ pins: undefined, service: [a], team: t }, way);
          const { before, after, answer } = yield* run.answered(
            run.become({ pins: undefined, service: [b], team: u }),
          );
          const what = `${nameOf(way)}: ${answer}`;
          expect(before, what).toEqual(way.waits === "input" ? [{ service: a, team: t }] : []);
          expect(after, what).toEqual([{ service: b, team: u }]);
          if (way.by === "after a restart") continue;
          for (const pins of [[a, b], undefined]) {
            const kept = { pins, service: [a], team: t };
            const stored = yield* host.start(kept, way, false);
            const { ran, answer } = yield* stored.answered(Effect.void);
            expect(answer, nameOf(way)).toContain('"status":"completed"');
            expect(ran, `${nameOf(way)}: ${answer}`).toEqual(
              way.waits === "approval" ? [{ app: {}, user: { service: [a] } }] : [],
            );
          }
        }
      }),
    { runs: 1, setup: hosted },
  ),
  "whatever-changes-the-same-account-or-none": property(
    {
      way: Schema.Literals(everyWay.map((_, index) => index)),
      first: Setting,
      later: Setting,
      changes: Schema.Literals(["pins", "links", "links", "both", "nothing"]),
    },
    ({ way: index, first, later, changes }, { setup: host, reached, trace }) =>
      Effect.gen(function* () {
        const way = everyWay[index] ?? { waits: "approval", by: "call", cloud: false };
        const ids = (names: string) =>
          names.split(" ").flatMap((name) => {
            const id = { a: host.a, b: host.b, c: host.c, t: host.t, u: host.u, app: noAccount }[
              name
            ];
            return id === undefined ? [] : [id];
          });
        const stateOf = ({ pins, service, team }: typeof first): State => ({
          pins: pins === "none" ? undefined : ids(pins),
          service: ids(service),
          team: ids(team)[0] ?? "",
        });
        const before = stateOf(first);
        const other = stateOf(later);
        const after: State = {
          pins: changes === "pins" || changes === "both" ? other.pins : before.pins,
          ...(changes === "links" || changes === "both"
            ? { service: other.service, team: other.team }
            : { service: before.service, team: before.team }),
        };
        const run = yield* host.start(before, way);
        const answered = yield* run.answered(run.become(after));
        trace({ before, after, answered });
        const usable = ({ pins, service, team }: State) =>
          JSON.stringify([
            pins?.filter((id) => id !== noAccount),
            service.filter((id) => pins?.includes(id)).toSorted(),
            team,
          ]);
        if (before.pins === undefined && after.pins === undefined) {
          expect(answered.after).toHaveLength(1);
          expect(offered(after)).toContain(answered.after[0]?.service);
          reached("without pins");
        } else if (usable(before) === usable(after)) {
          const [service = ""] = offered(before);
          expect(answered.after).toEqual([{ service, team: before.team }]);
          expect(answered.before).toEqual(way.waits === "input" ? answered.after : []);
          reached("the same account");
        } else {
          expect(answered.after).toEqual([]);
          reached(
            JSON.stringify(pinned(before)) === JSON.stringify(pinned(after))
              ? "refused for its links"
              : "refused for its pins",
          );
        }
      }),
    {
      runs: 100,
      setup: hosted,
      mustReach: [
        "without pins",
        "the same account",
        "refused for its links",
        "refused for its pins",
      ],
    },
  ),
});
