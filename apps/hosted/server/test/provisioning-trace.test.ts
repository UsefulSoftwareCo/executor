import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cause, Effect, Exit, Schema } from "effect";
import { provisioningFailed } from "../src/implementation/provisioning.ts";
import { another, executorAppDatabase, executorAppHost } from "../testing/executor-app-links.ts";
import { provisionSpans, services, warningsDuring } from "../testing/provisioning-trace.ts";
import declarations from "./provisioning-trace.verifies.ts";

const ready = services(Effect.void);
const passed = { failed: false, waiting: undefined, failure: undefined };

tests(declarations, {
  "waiting-is-not-a-failure": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.teamInstalled(false);
        const early = yield* provisionSpans(host.memberJob("cleo", ready));
        expect(Exit.isFailure(early.value.exit)).toBe(true);
        expect(early.value.job).toEqual({ status: "queued", attempts: 1 });
        expect(early.spans).toEqual([{ failed: false, waiting: true, failure: undefined }]);

        yield* host.teamInstalled(true);
        const later = yield* provisionSpans(host.memberJob("cleo", ready));
        expect(later.value.exit).toEqual(Exit.void);
        expect(later.value.job).toEqual({ status: "succeeded", attempts: 2 });
        expect(later.spans).toEqual([passed]);
        expect((yield* host.links).linked).toEqual(["ada", "bob", "cleo"]);
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "a-self-hosted-server-warns-only-of-failures": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.teamInstalled(false);
        yield* host.memberJob("cleo", ready);
        const waiting = yield* warningsDuring(host.drain(ready));
        expect(waiting.value).toEqual([{ status: "queued", attempts: 2 }]);
        expect(waiting.warnings).toEqual([]);

        yield* host.teamInstalled(true);
        const failing = services(Effect.fail(provisioningFailed({ _tag: "BillingUnavailable" })));
        yield* host.billingJob(failing);
        const failed = yield* warningsDuring(host.drain(failing));
        expect(failed.value).toEqual([
          { status: "queued", attempts: 2 },
          { status: "succeeded", attempts: 3 },
        ]);
        const said = { job: "job-billing", reason: "BillingUnavailable" };
        expect(failed.warnings).toEqual([
          ["Provisioning step failed", said],
          ["Provisioning attempt failed", said],
        ]);
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "a-failure-says-its-kind": property(
    {
      kind: Schema.Literals(["BillingUnavailable", "SqlError", "no kind", "Ada's kind"]),
      crash: Schema.Boolean,
    },
    ({ kind, crash }) =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        const cause = kind === "no kind" ? new Error("Ada Lovelace") : { _tag: kind, name: "Ada" };
        const failing = services(
          crash ? Effect.die(cause) : Effect.fail(provisioningFailed(cause)),
        );
        const { value, spans } = yield* provisionSpans(host.billingJob(failing));
        const reason = kind === "no kind" || kind === "Ada's kind" ? "Unknown" : kind;
        const thrown = Exit.isFailure(value.exit) ? Cause.squash(value.exit.cause) : undefined;
        if (crash) expect(thrown).toBe(cause);
        else expect(thrown).toMatchObject({ _tag: "ProvisioningFailed", reason });
        expect(value.job).toEqual({ status: "queued", attempts: 1 });
        expect(spans).toEqual([{ failed: true, waiting: undefined, failure: reason }]);
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 10 },
  ),
  "a-shared-account-needs-no-key": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.activate("bob", another);
        yield* host.shareAccount;
        const before = yield* host.links;
        const bob = yield* host.use("bob");
        const { value, spans } = yield* provisionSpans(host.memberJob("cleo", ready));
        expect(value.exit).toEqual(Exit.void);
        expect(value.job).toEqual({ status: "succeeded", attempts: 1 });
        expect(spans).toEqual([passed]);
        expect(before.linked).toEqual([null]);
        expect(yield* host.links).toEqual(before);
        expect(bob).toEqual({ canUse: true, own: [], shared: ["chosen"] });
        expect(yield* host.use("cleo")).toEqual(bob);
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
});
