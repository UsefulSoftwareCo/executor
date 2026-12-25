import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { deliverToMembers } from "../../apps-next/testing/member-deliveries.ts";
import declarations from "./webhook-members.verifies.ts";

const accounts = ["asha/work", "asha/home", "ben/work", "cleo/work"] as const;
const Sent = Schema.Struct({
  account: Schema.Literals(accounts),
  event: Schema.Literals(["event-1", "event-2"]),
});

tests(declarations, {
  "each-member-gets-an-event-once": property(
    { sent: Schema.Array(Sent).check(Schema.isBetweenLength(1, 12)) },
    ({ sent }) =>
      Effect.gen(function* () {
        const reached = new Set<string>();
        const expected = sent.flatMap(({ account, event }) => {
          const member = account.slice(0, account.indexOf("/"));
          if (reached.has(`${member} ${event}`)) return [];
          reached.add(`${member} ${event}`);
          return [{ member, account, token: `token of ${account}`, event }];
        });
        const { handled, answers } = yield* Effect.promise(() => deliverToMembers(accounts, sent));
        expect(handled).toEqual(expected);
        expect(answers).toEqual(sent.map(() => 204));
      }),
    {
      runs: 10,
      regressions: {
        "two members whose webhooks cover one repository": {
          sent: [
            { account: "asha/work", event: "event-1" },
            { account: "ben/work", event: "event-1" },
          ],
        },
      },
    },
  ),
  "going-back-repeats-nothing": property(
    { sent: Schema.Array(Sent).check(Schema.isBetweenLength(1, 12)) },
    ({ sent }) =>
      Effect.gen(function* () {
        const { earlierBuild } = yield* Effect.promise(() => deliverToMembers(accounts, sent));
        expect(earlierBuild.length).toBe(new Set(sent.map(({ event }) => event)).size);
        expect(new Set(earlierBuild)).toEqual(new Set(["Handled"]));
      }),
    { runs: 5 },
  ),
});
