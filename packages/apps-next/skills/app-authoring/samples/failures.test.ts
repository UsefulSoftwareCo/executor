import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./failures.ts";

// #region failures-test
it.effect("an agent receives the failure's fields: which account to link", () =>
  Effect.gen(function* () {
    const repos = yield* Testing.make(app, {});
    const call = yield* repos.callTool("my_repos", {}, { as: "u1" });
    expect(call.isError).toBe(true);
    expect(JSON.parse(call.text ?? "")).toMatchObject({ _tag: "NotLinked", account: "github" });
  }).pipe(Effect.scoped),
);
// #endregion failures-test
