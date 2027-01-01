import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  everything,
  everyUnreadRule,
  rememberedApps,
  saysAlreadyAnswered,
  type ListedAgain,
} from "../testing/remembered-apps.ts";
import declarations from "./resumed-approvals.verifies.ts";

interface Connection {
  readonly automatic: boolean;
  readonly cloud: boolean;
  readonly restarted: boolean;
  readonly page?: true;
  readonly listed?: Partial<Omit<ListedAgain, "name">>;
  readonly switched?: true;
}
const hosted = Effect.gen(function* () {
  const host = yield* rememberedApps;
  const [first, second] = [yield* host.ownAccount, yield* host.ownAccount];
  const team = yield* host.sharedAccount;
  const waiting = (tool: string, connection: Connection) =>
    Effect.gen(function* () {
      yield* host.clear;
      const app = yield* host.addApp("notes", { newFormat: true, account: true });
      const link = (account: string) =>
        host.make(host.newLinks(app, { service: [account], team: [team] }));
      yield* link(first);
      if (connection.listed !== undefined)
        yield* host.listAgain(app, [{ readOnly: false, ...connection.listed, name: tool }]);
      const client = connection.cloud
        ? yield* host.newCloudClient()
        : connection.page === true
          ? host.newBrowserClient(everything)
          : host.newClient();
      if (connection.automatic) host.acceptApprovals(client);
      const called = yield* host.askOne(client, `notes.${tool}`);
      const question = called.asked?.startsWith("apr_")
        ? yield* host.whileItRuns(
            tool,
            connection.switched === true ? Effect.asVoid(link(second)) : Effect.void,
            host.accept(client, called.asked),
          )
        : called;
      expect(question.asked, question.answer).toEqual(expect.stringMatching(/^elc_/u));
      expect(question.rounds.map(({ answered }) => answered)).toEqual([false]);
      if (connection.restarted) yield* host.restart(client);
      return { app, client, question: question.asked, asked: question, link };
    });
  return { ...host, first, second, waiting };
});
type Host = Effect.Success<typeof hosted>;

const switches = [false, true];
const connections = switches.flatMap((automatic) =>
  switches.flatMap((cloud) => switches.map((restarted) => ({ automatic, cloud, restarted }))),
);
const ranOnce = (tool: string, account: string) => [
  expect.objectContaining({
    tool,
    answered: true,
    answers: { go: { action: "accept", content: {} } },
    service: account,
  }),
];
const asksFirst = (
  host: Host,
  { app, client, question }: Effect.Success<ReturnType<Host["waiting"]>>,
  expected: ReturnType<typeof ranOnce>,
  what: string,
) =>
  Effect.gen(function* () {
    const answered = yield* host.accept(client, question);
    expect(answered.asked, `${what}: ${answered.answer}`).toEqual(expect.stringMatching(/^apr_/u));
    expect(saysAlreadyAnswered(answered.answer), `${what}: ${answered.answer}`).toBe(true);
    expect(answered.rounds, what).toEqual([]);
    const decide = expected.length === 0 ? host.decline : host.accept;
    const decided = yield* Effect.all(
      [decide(client, answered.asked), decide(client, answered.asked)],
      { concurrency: "unbounded" },
    );
    const answers = decided.map(({ answer }) => answer).join(" and ");
    expect(host.roundsSince(answered), `${what}: ${answers}`).toEqual(expected);
    expect((yield* host.accept(client, answered.asked)).rounds, `${what}, again`).toEqual([]);
    expect(yield* host.settledActivity(app), `${what}, activity`).toEqual([
      expected.length === 0 ? "denied" : "succeeded",
    ]);
  });

type Waiting = Effect.Success<ReturnType<Host["waiting"]>>;
type Stopped = Effect.Success<ReturnType<Host["accept"]>>;
const answeredAfter =
  (change: (host: Host, call: Waiting) => Effect.Effect<unknown>) =>
  (host: Host, call: Waiting, request: string | undefined): Effect.Effect<Stopped> =>
    Effect.andThen(change(host, call), host.accept(call.client, request));
const stops: Record<
  string,
  {
    readonly approval?: true;
    readonly saved?: true;
    readonly run: (
      host: Host,
      call: Waiting,
      request: string | undefined,
    ) => Effect.Effect<Stopped>;
  }
> = {
  "the person declines the approval": {
    approval: true,
    run: (host, { client }, request) => host.decline(client, request),
  },
  "the approval cannot be stored": {
    approval: true,
    run: (host, { client }, request) =>
      host.whileFailing("update", "apps_host_approvals", host.accept(client, request)),
  },
  "the question cannot be removed": {
    saved: true,
    run: (host, { client }, request) =>
      host.whileFailing("delete", "apps_host_questions", host.accept(client, request)),
  },
  "the app's version cannot be read": {
    run: (host, { client }, request) =>
      host.whileUnreadable(/apps_host_active/u, host.accept(client, request)),
  },
  "its accounts cannot be read": {
    run: (host, { client }, request) =>
      host.whileUnreadable(/apps_host_account_links/u, host.accept(client, request)),
  },
  "access cannot be read": {
    run: (host, { client }, request) =>
      host.whileUnreadable(/hosted_app_access/u, host.accept(client, request)),
  },
  "the app is removed": { run: answeredAfter((host, { app }) => host.remove(app)) },
  "the app is no longer shared": {
    run: answeredAfter((host, { app }) => host.share(app, "private")),
  },
  "the person leaves the organization": {
    run: (host, call, request) =>
      answeredAfter(() => host.leaveOrganization)(host, call, request).pipe(
        Effect.ensuring(host.joinOrganization),
      ),
  },
  "the connection loses the app": {
    run: answeredAfter((host, { client }) =>
      Effect.sync(() =>
        host.regrant(client, { kind: "tools", approval: "client", apps: [] } as never),
      ),
    ),
  },
  "the tool is gone": { run: answeredAfter((host, { app }) => host.listAgain(app, [])) },
};

tests(declarations, {
  "approval-is-decided-when-the-call-is-sent": property(
    {},
    (_, { setup: host }) =>
      host.whileAsking(
        "find",
        "input",
        Effect.gen(function* () {
          for (const connection of connections)
            for (const { listed, asks } of [
              { listed: { readOnly: true }, asks: false },
              { listed: { readOnly: false }, asks: !connection.automatic },
              { listed: { readOnly: true, approval: "per-call" }, asks: true },
            ] as const)
              for (const approves of asks ? switches : [true]) {
                const what = JSON.stringify({ ...connection, ...listed, approves });
                const call = yield* host.waiting("find", connection);
                yield* host.listAgain(call.app, [{ name: "find", ...listed }]);
                const expected = approves ? ranOnce("find", host.first) : [];
                if (asks) yield* asksFirst(host, call, expected, what);
                else {
                  const answered = yield* host.accept(call.client, call.question);
                  expect(answered.rounds, `${what}: ${answered.answer}`).toEqual(expected);
                }
                const again = yield* host.accept(call.client, call.question);
                expect(again.rounds, `${what}, again: ${again.answer}`).toEqual([]);
                expect(again.answer, `${what}, again`).toMatch(/unavailable/u);
              }
          const reviewed = yield* host.waiting("find", {
            automatic: false,
            cloud: false,
            restarted: false,
            page: true,
          });
          const onPage = (request: string | undefined) =>
            Effect.andThen(
              host.approveOnPage(reviewed.client, request),
              host.collect(reviewed.client, request),
            );
          yield* host.listAgain(reviewed.app, [{ name: "find", readOnly: false }]);
          const asked = yield* onPage(reviewed.question);
          expect(asked.rounds, asked.answer).toEqual([]);
          const page = yield* host.openPage(reviewed.client, asked.asked);
          expect(saysAlreadyAnswered(page.text), page.text).toBe(true);
          const ran = yield* onPage(asked.asked);
          expect(ran.rounds, ran.answer).toEqual(ranOnce("find", host.first));
        }),
      ),
    { runs: 1, setup: hosted },
  ),
  "an-approval-covers-one-call": property(
    {},
    (_, { setup: host }) =>
      host.whileAsking(
        "write",
        "input",
        Effect.gen(function* () {
          const write: ListedAgain = { name: "write", readOnly: false };
          for (const cloud of switches)
            for (const restarted of switches)
              for (const change of [
                "nothing",
                "the definition",
                "the definition, without a revision",
                "the account",
                "the account, while it ran",
              ] as const) {
                const what = JSON.stringify({ cloud, restarted, change });
                const call = yield* host.waiting("write", {
                  automatic: false,
                  cloud,
                  restarted,
                  ...(change === "the account, while it ran" ? { switched: true } : {}),
                });
                if (change === "the definition")
                  yield* host.listAgain(call.app, [{ ...write, revision: "2" }]);
                if (change === "the definition, without a revision")
                  yield* host.listAgain(call.app, [{ ...write, description: "Deletes it all" }]);
                if (change === "the account") yield* call.link(host.second);
                const account = change.startsWith("the account") ? host.second : host.first;
                if (change !== "nothing") {
                  yield* asksFirst(host, call, ranOnce("write", account), what);
                  continue;
                }
                const answered = yield* host.accept(call.client, call.question);
                expect(answered.rounds, `${what}: ${answered.answer}`).toEqual(
                  ranOnce("write", account),
                );
              }
          for (const connection of connections) {
            const asks = { ...connection, listed: { approval: "per-call" } } as const;
            const what = JSON.stringify(asks);
            const same = yield* host.waiting("write", asks);
            const goesOn = yield* host.accept(same.client, same.question);
            expect(goesOn.rounds, `${what}: ${goesOn.answer}`).toEqual(
              ranOnce("write", host.first),
            );
            for (const reason of everyUnreadRule) {
              const unread = yield* host.waiting("write", asks);
              yield* host.whileRulesUnread(
                reason,
                asksFirst(host, unread, ranOnce("write", host.first), `${what}, ${reason}`),
              );
            }
          }
          for (const cloud of switches) {
            const call = yield* host.waiting("write", { automatic: true, cloud, restarted: false });
            const goesOn = yield* host.accept(call.client, call.question);
            expect(goesOn.rounds, goesOn.answer).toEqual(ranOnce("write", host.first));
            const asked = yield* host.waiting("write", {
              automatic: true,
              cloud,
              restarted: false,
            });
            yield* host.listAgain(asked.app, [{ ...write, approval: "per-call" }]);
            yield* asksFirst(host, asked, ranOnce("write", host.first), `automatic, ${cloud}`);
          }
        }),
      ),
    { runs: 1, setup: hosted },
  ),
  "an-answer-sends-a-call-on-once": property(
    {},
    (_, { setup: host }) =>
      host.whileAsking(
        "write",
        "input",
        Effect.gen(function* () {
          for (const cloud of switches)
            for (const restarted of switches) {
              const what = JSON.stringify({ cloud, restarted });
              const call = yield* host.waiting("write", { automatic: false, cloud, restarted });
              const kept = yield* host.whileFailing(
                "delete",
                "apps_host_questions",
                host.accept(call.client, call.question),
              );
              yield* host.restart(call.client);
              const again = yield* host.accept(call.client, call.question);
              yield* host.restart(call.client);
              const third = yield* host.accept(call.client, call.question);
              const answers = [kept, again, third].map(({ answer }) => answer).join(" then ");
              expect(
                [kept, again, third].flatMap(({ rounds }) => rounds),
                `${what}: ${answers}`,
              ).toEqual(ranOnce("write", host.first));
              expect(kept.rounds, `${what}: ${kept.answer}`).toEqual([]);
              const twice = yield* host.waiting("write", { automatic: false, cloud, restarted });
              const both = yield* Effect.all(
                [
                  host.accept(twice.client, twice.question),
                  host.accept(twice.client, twice.question),
                ],
                { concurrency: "unbounded" },
              );
              expect(
                host.roundsSince(twice.asked),
                `${what}, two answers at once: ${both.map(({ answer }) => answer).join(" and ")}`,
              ).toEqual(ranOnce("write", host.first));
            }
        }),
      ),
    { runs: 1, setup: hosted },
  ),
  "a-call-that-stops-after-its-question-says-so": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        for (const tool of ["write", "find"] as const)
          for (const cloud of switches)
            for (const restarted of switches)
              for (const approves of switches)
                for (const [name, stop] of Object.entries(stops)) {
                  if (stop.approval === true && !approves) continue;
                  if (stop.saved === true && approves && !restarted) continue;
                  const what = JSON.stringify({ tool, cloud, restarted, approves, name });
                  yield* host.whileAsking(
                    tool,
                    "input",
                    Effect.gen(function* () {
                      const call = yield* host.waiting(tool, {
                        automatic: false,
                        cloud,
                        restarted,
                      });
                      let request = call.question;
                      if (approves) {
                        yield* host.listAgain(call.app, [
                          {
                            name: tool,
                            readOnly: tool === "find",
                            approval: "per-call",
                            revision: "2",
                          },
                        ]);
                        request = (yield* host.accept(call.client, request)).asked;
                        expect(request, what).toEqual(expect.stringMatching(/^apr_/u));
                      }
                      const ended = yield* stop.run(host, call, request);
                      expect(ended.rounds, `${what}: ${ended.answer}`).toEqual([]);
                      if (tool === "write")
                        expect(ended.answer, what).toMatch(
                          /may (?:already )?have (?:changed data|made changes)/u,
                        );
                      else expect(ended.answer, what).not.toContain("may have changed data");
                      expect(ended.answer, what).not.toMatch(/safe to run the same call again/u);
                    }),
                  );
                }
      }),
    { runs: 1, setup: hosted },
  ),
});
