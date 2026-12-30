import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ProviderError } from "apps/contracts";
import { Effect, Schema } from "effect";
import { AppId, VersionId } from "../src/contracts/shared.ts";
import { AppProviderFailed, routerFailure } from "../src/contracts/tools.ts";
import declarations from "./stated-rate-limits.verifies.ts";

const limits = [
  "Rate Limit Exceeded",
  "User Rate Limit Exceeded. Rate of requests for user exceed configured project quota.",
  "User-rate limit exceeded.  Retry after 2026-12-23T17:20:00.000Z",
  "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute per user' of service 'gmail.googleapis.com'.",
  "API rate limit exceeded for user ID 1.",
  "You have exceeded a secondary rate limit. Please wait a few minutes.",
] as const;
const refusals = [
  "Daily Limit Exceeded",
  "The domain administrators have disabled Gmail apps.",
  "Request had insufficient authentication scopes.",
  "Your plan does not include a higher rate limit exceeded.",
  "Quota exceeded for quota metric 'Storage' and limit 'Storage per project'.",
] as const;
const identity = { app: AppId.make("app_mail"), version: VersionId.make("dpl_mail") };

tests(declarations, {
  "said-to-be-rate-limits": property(
    {
      message: Schema.Literals([...limits, ...refusals]),
      status: Schema.Literals([403, 403, 400]),
      reason: Schema.Literals(["rejected", "rejected", "forbidden"]),
    },
    ({ message, status, reason }) =>
      Effect.sync(() => {
        const failure = routerFailure(
          identity,
          new ProviderError({ reason, status, upstream: { code: status, message } }),
        );
        if (!Schema.is(AppProviderFailed)(failure)) throw new Error("not a service failure");
        const limited =
          status === 403 && reason === "rejected" && limits.some((limit) => limit === message);
        expect(failure.reason).toBe(limited ? "rate_limited" : reason);
        expect(failure.retryable).toBe(limited);
        expect(failure.message).toContain(message);
        if (limited) expect(failure.recovery.instructions).toContain("run fewer calls at once");
      }),
    { runs: 120 },
  ),
});
