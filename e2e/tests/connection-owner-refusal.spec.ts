import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Outcomes = Schema.Struct({
  create: Schema.Struct({ outcome: Schema.String, connectionOwner: Schema.NullOr(Schema.String) }),
  complete: Schema.Struct({
    outcome: Schema.String,
    callerAccounts: Schema.Number,
    callerAccountsWithAppHosts: Schema.Number,
    connectionState: Schema.NullOr(Schema.String),
  }),
});

layer(TestLive, { excludeTestServices: true })("Account connection owners", (it) => {
  it.effect(scenarios.accountConnectionOwnerRefusal.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner,
          evidence = yield* Evidence;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/sdk/scripts/connection-owner-fixture.ts"], {
            env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
            extendEnv: false,
          }),
        );
        const results = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Outcomes))(
          output.trim().split("\n").at(-1) ?? "",
        );
        yield* evidence.json("connection-owner-outcomes.json", results);
        expect(
          results.create,
          "a connection one owner starts for another owner's app is refused as no such app",
        ).toEqual({ outcome: "AppNotFound", connectionOwner: null });
        expect(
          results.complete,
          "completing a connection that would link one owner's account to another owner's app is refused, and no account is kept",
        ).toEqual({
          outcome: "AccountConnectionRefused",
          callerAccounts: 0,
          callerAccountsWithAppHosts: 0,
          connectionState: "pending",
        });
      }),
    ),
  );
});
