// #region test
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./accounts.ts";

it.effect("a member who has not linked Gmail is told where to link it", () =>
  Effect.gen(function* () {
    const inbox = yield* Testing.make(app, {
      // u1 has linked Gmail (this token is what the app gets); u2 has not.
      tokens: { "gmail:u1": "test-token-u1", slack: "xoxb-test" },
      settings: { SIGNING_SECRET: "test-secret" },
    });
    const call = yield* inbox.callTool("inbox_size", {}, { as: "u2" });
    expect(call.isError).toBe(true);
    expect(call.text).toContain("gmail");
  }).pipe(Effect.scoped),
);
// #endregion test
