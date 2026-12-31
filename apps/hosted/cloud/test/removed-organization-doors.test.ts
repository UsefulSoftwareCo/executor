import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  doors,
  formatsFound,
  savedDeliveriesSentTo,
  signInCompletedAfter,
} from "../testing/removed-organization-doors.ts";
import declarations from "./removed-organization-doors.verifies.ts";

tests(declarations, {
  "nothing-is-received": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const subscriptions of ["executor_webhooks", "executor_event_subscriptions"] as const)
          expect(yield* doors(subscriptions)).toEqual({
            removed: { status: 410, read: false },
            live: { status: 202, read: true },
            unknown: { status: 202, read: true },
            unread: {
              fails: { status: 202, read: true },
              dies: { status: 202, read: true },
              hangs: { status: 202, read: true },
            },
            handled: ["to_live", "to_nobody", "to_live", "to_live", "to_live"],
            burst: { statuses: [202], handled: 444 },
          });
      }),
    { runs: 1 },
  ),
  "no-saved-delivery-is-sent": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* savedDeliveriesSentTo(["removed", "live"])).toEqual({
          answers: [
            { kind: "answered", status: 410 },
            { kind: "answered", status: 202 },
          ],
          handled: ["live"],
        });
      }),
    { runs: 1 },
  ),
  "no-sign-in-completes": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* signInCompletedAfter("nothing")).toEqual({ status: 302, signedIn: true });
        expect(yield* signInCompletedAfter("removal")).toEqual({ status: 403, signedIn: false });
        expect(yield* signInCompletedAfter("unread")).toEqual({ status: 422, signedIn: false });
      }),
    { runs: 1 },
  ),
  "no-address-names-an-app": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const owner of [(id: string) => id, (id: string) => `organization:${id}`])
          expect(yield* formatsFound(owner)).toEqual({
            "live today old": "today",
            "live today new": "today",
            "live hosted old": "apps-host",
            "live hosted new": "apps-host",
            "removed today old": null,
            "removed today new": null,
            "removed hosted old": null,
            "removed hosted new": null,
          });
      }),
    { runs: 1 },
  ),
});
