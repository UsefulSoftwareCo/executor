import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { removalOfLongHistory } from "../testing/organization-history.ts";
import { organizationWithWebhooks } from "../testing/organization-removal.ts";
import { refusedRemovalInput, removalFrom } from "../testing/organization-removal-services.ts";
import { billingAfterWaiting } from "../testing/billing-cancelled-again.ts";
import declarations from "./organization-removal.verifies.ts";

tests(declarations, {
  "webhooks-removed-by-hand-count-as-finished": property(
    {},
    () =>
      Effect.gen(function* () {
        const { preview, remove, apps } = yield* organizationWithWebhooks([
          { status: "active", byHand: true },
          { status: "setup-required", byHand: true },
          { status: "disabled", byHand: false },
          { status: "stopped", byHand: false },
        ]);
        expect(yield* preview).toMatchObject({ apps: 2, webhooks: 3 });
        const removed = yield* Effect.exit(remove);
        expect({ removed: removed._tag, apps: yield* apps }).toEqual({
          removed: "Success",
          apps: 0,
        });
      }),
    { runs: 1 },
  ),
  "an-operator-can-have-nothing-sent": property(
    {},
    () =>
      Effect.gen(function* () {
        const organization = "org_here";
        expect(yield* removalFrom({ organization }, { liveWebhook: false })).toEqual({
          finished: "Success",
          sent: ["POST /revoke"],
          left: 0,
          elsewhere: "signed out",
        });
        expect(
          yield* removalFrom(
            { organization, services: "send-nothing" },
            { liveWebhook: true, stopsFirstAt: "purge-owner-store" },
          ),
        ).toEqual({ finished: "Success", sent: [], left: 0, elsewhere: "renewed" });
        for (const unknown of [{ services: "none" }, { service: "send-nothing" }])
          expect(yield* refusedRemovalInput({ organization, ...unknown })).toBe(true);
      }),
    { runs: 1 },
  ),
  "a-long-history-goes-in-groups": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(5_400);
        expect(removal).toMatchObject({
          finished: "Success",
          largestDeletes: {
            executor_scheduled_runs: 200,
            executor_workflow_runs: 200,
            hosted_tool_calls: 200,
            executor_deployments: 10,
          },
          atPurge: [2, 1, 0, 1],
          left: [0, 0, 0, 0],
          elsewhere: [10, 10, 10, 45],
        });
        expect(removal.turns).toBeGreaterThan(1);
      }),
    { runs: 1 },
  ),
  "the-search-index-goes-in-groups": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(450);
        expect(removal).toMatchObject({
          finished: "Success",
          largestDeletes: { executor_tool_search: 100, executor_tool_search_definitions: 200 },
          reads: {
            executor_tool_search: expect.arrayContaining(["executor_tool_search_listing"]),
            executor_tool_search_definitions: expect.arrayContaining([
              "executor_tool_search_definitions_listing",
            ]),
          },
          searchAtPurge: [0, 0],
          searchElsewhere: [10, 10],
        });
      }),
    { runs: 1 },
  ),
  "a-turn-goes-on-where-the-last-one-stopped": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(1_400);
        expect(removal.turns).toBeGreaterThan(2);
        expect(removal).toMatchObject({
          finished: "Success",
          atPurge: [2, 1, 0, 1],
          left: [0, 0, 0, 0],
          elsewhere: [10, 10, 10, 45],
        });
      }),
    { runs: 1 },
  ),
  "only-the-organizations-own-history-is-read": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(400);
        expect(removal).toMatchObject({
          finished: "Success",
          reads: {
            executor_scheduled_runs: ["Limit", "executor_scheduled_runs_owner"],
            hosted_tool_calls: ["Limit", "hosted_tool_calls_organization_started"],
          },
        });
      }),
    { runs: 1 },
  ),
  "the-record-goes-without-reading-every-call": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(400);
        expect(removal).toMatchObject({
          finished: "Success",
          fullReadsForRecord: 0,
          left: [0, 0, 0, 0],
          elsewhere: [10, 10, 10, 45],
        });
      }),
    { runs: 1 },
  ),
  "billing-ends-before-anything-is-cleared": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(400);
        expect(removal).toMatchObject({ finished: "Success", atCancellation: [402, 401, 400, 45] });
      }),
    { runs: 1 },
  ),
  "billing-cancelled-again-after-checkouts-end": property(
    {},
    () =>
      Effect.gen(function* () {
        const step = "cancel-billing-again";
        expect(yield* billingAfterWaiting("removed")).toEqual({
          events: ["waited", step, "cancelled"],
          ended: "Success",
        });
        expect(yield* billingAfterWaiting("restored")).toEqual({
          events: ["waited", step],
          ended: "Success",
        });
        expect(yield* billingAfterWaiting("unread")).toEqual({
          events: ["waited", step],
          ended: "Failure",
        });
      }),
    { runs: 1 },
  ),
  "a-large-vacuum-goes-first": property(
    {},
    () =>
      Effect.gen(function* () {
        const table = "hosted_tool_call_accounts";
        const large = yield* removalOfLongHistory(400, { table, pages: 200_000, minutes: 30 });
        expect(large).toMatchObject({
          finished: "Success",
          duringVacuum: [402, 401, 400, 45],
          left: [0, 0, 0, 0],
          elsewhere: [10, 10, 10, 45],
        });
        const small = yield* removalOfLongHistory(400, { table, pages: 1_000, minutes: 30 });
        expect(small).toMatchObject({
          finished: "Success",
          duringVacuum: [0, 0, 0, 0],
          atPurge: [2, 1, 0, 1],
        });
      }),
    { runs: 1 },
  ),
  "no-record-of-its-data-steps-stays": property(
    {},
    () =>
      Effect.gen(function* () {
        const removal = yield* removalOfLongHistory(400);
        expect(removal).toMatchObject({ finished: "Success" });
        expect(removal.stepRecords).toEqual({ "organization:org_elsewhere": 4 });
      }),
    { runs: 1 },
  ),
});
