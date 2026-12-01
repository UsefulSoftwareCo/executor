import { expect, layer } from "@effect/vitest";
import { randomUUID } from "node:crypto";
import { Effect, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { usesManifest, usesOfSource, usesSource } from "../support/uses-app.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Uses = Schema.Struct({
  uses: Schema.Array(
    Schema.Struct({
      app: Schema.String,
      hostCaller: Schema.NullOr(Schema.String),
      hostCall: Schema.NullOr(Schema.String),
      uses: Schema.Number,
    }),
  ),
});

layer(HostedLive, { excludeTestServices: true })("Self-host app account uses", (it) => {
  it.effect(scenarios.selfHostAppsAccountsUses.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, linkKey, setAudience, agent, userOf } =
          yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const owner = actors.owner;
        const ownerId = (yield* userOf(owner)).id;
        const app = yield* deploy(owner, `Uses ${randomUUID().slice(0, 8)}`, [
          { path: "index.ts", content: usesSource(service.origin, ownerId) },
          usesManifest,
        ]);
        yield* setAudience(app.id, { kind: "everyone" });
        const account = yield* linkKey(owner, app.id, "key", "uses-key-value");
        const checked = yield* api.request(
          owner,
          "POST",
          `/dashboard/api/apps-host/apps/${app.id}/accounts/key/check`,
          { account },
        );
        expect(checked.status, JSON.stringify(checked.body)).toBe(200);
        const { tool } = yield* agent(owner, "owner");
        yield* tool(
          "Use the key in a tool call",
          "call",
          { calls: { path: `tools[${JSON.stringify(app.slug)}].use_key`, input: {} } },
          Schema.Unknown,
        );
        const calls = (uses: typeof Uses.Type) =>
          uses.uses
            .filter((use) => use.app === app.id)
            .map(
              (use) =>
                `${use.hostCaller === null ? "-" : use.hostCaller === ownerId ? "owner" : use.hostCaller} ${use.hostCall ?? "-"}`,
            )
            .sort();
        const recorded = yield* Effect.flatMap(
          api.request(owner, "GET", `/dashboard/api/apps-host/accounts/${account}/uses`),
          (reply) => body(Uses, reply),
        ).pipe(
          Effect.flatMap((uses) =>
            calls(uses).length >= 4 ? Effect.succeed(uses) : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        yield* evidence.json("account-uses.json", recorded);
        expect(
          calls(recorded),
          "each use says what the call was: the link hook, the check Executor ran, the member's tool call with the member, and the app's own background work",
        ).toEqual([
          "- hook:linked:key",
          "- outside any call",
          "- profile:key",
          "owner tool:use_key",
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAccountsUsedByAnotherMember.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, linkKey, setAudience, agent, userOf } =
          yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const alice = actors.owner,
          bob = actors.member;
        const aliceId = (yield* userOf(alice)).id,
          bobId = (yield* userOf(bob)).id;
        const app = yield* deploy(alice, `Uses of ${randomUUID().slice(0, 8)}`, [
          { path: "index.ts", content: usesOfSource(service.origin) },
          usesManifest,
        ]);
        yield* setAudience(app.id, { kind: "everyone" });
        yield* linkKey(alice, app.id, "key", "alice-key-value");
        const bobAccount = yield* linkKey(bob, app.id, "key", "bob-key-value");
        const { tool } = yield* agent(alice, "alice");
        const used = yield* tool(
          "Alice's call uses Bob's link",
          "call",
          {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].use_of`,
              input: { userId: bobId },
            },
          },
          Schema.Unknown,
        );
        expect(
          JSON.stringify(used),
          "the app may use another member's link in a member's call",
        ).toContain(String("bob-key-value".length));
        const read = (actor: typeof bob) =>
          api.request(actor, "GET", `/dashboard/api/apps-host/accounts/${bobAccount}/uses`);
        const recorded = yield* Effect.flatMap(read(bob), (reply) => body(Uses, reply)).pipe(
          Effect.map((uses) => uses.uses.filter((use) => use.hostCall === "tool:use_of")),
          Effect.flatMap((uses) =>
            uses.length > 0 ? Effect.succeed(uses) : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        yield* evidence.json("bob-account-uses.json", recorded);
        expect(
          recorded.map((use) => ({
            app: use.app,
            hostCaller: use.hostCaller,
            hostCall: use.hostCall,
          })),
          "Bob, whose account it is, sees the use with Alice's tool call as where it came from",
        ).toEqual([{ app: app.id, hostCaller: aliceId, hostCall: "tool:use_of" }]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
