import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import {
  AuthorizationPolicy,
  hintsDirectCall,
  permittedToolAppIds,
  selectsApp,
} from "@executor-js/authorization";
import { Effect, Schema } from "effect";
import declarations from "./direct-call-hint.verifies.ts";

tests(declarations, {
  "hints-only-listed-tool-apps": property(
    {
      policy: AuthorizationPolicy,
      pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 })),
    },
    ({ policy, pick }, { reached }) =>
      Effect.sync(() => {
        const granted = policy.tools.kind === "tools" ? policy.tools.apps : [];
        const app = granted[pick % Math.max(granted.length, 1)]?.app;
        if (app === undefined) return;
        const hinted = hintsDirectCall(policy, app);
        const listed = permittedToolAppIds(policy, [app]);
        if (hinted) {
          expect(listed === undefined || listed.includes(app)).toBe(true);
          reached("hinted");
        } else if (selectsApp(policy.tools, app) && listed !== undefined && !listed.includes(app))
          reached("events-only-refused");
      }),
    { runs: 500, mustReach: ["hinted", "events-only-refused"] },
  ),
});
