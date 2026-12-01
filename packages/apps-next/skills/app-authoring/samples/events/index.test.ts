import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

// #region events-test
it.effect("announces an opened issue once, for its repository", () =>
  Effect.gen(function* () {
    const issues = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
    });
    yield* issues.callTool(
      "open_issue",
      { repo: "acme/api", number: 7, title: "Broken" },
      { as: "u1" },
    );
    expect((yield* issues.events).map(({ name, id, data }) => ({ name, id, data }))).toEqual([
      {
        name: "issue.opened",
        id: "acme/api#7",
        data: { repo: "acme/api", number: 7, title: "Broken" },
      },
    ]);
  }).pipe(Effect.scoped),
);
// #endregion events-test
