import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { consentTo } from "../support/mcp-connections.ts";
import { Target } from "../support/platform.ts";
import { targetHosts } from "../support/role-hosts.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { callersApartApp } from "../support/callers-apart-app.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { serverControl } from "../support/server-control.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { authorizeAnswer, sameLengthSlug } from "../support/authorize-answer.ts";
import { Api } from "../support/api.ts";

const appResource = (mcp: string, slug: string) => `${mcp}/mcp/apps/${slug}`;

layer(HostedLive, { excludeTestServices: true })("OAuth for an app's MCP URL", (it) => {
  it.effect(scenarios.selfHostAppsOAuthAppResourceOff.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const actors = yield* Actors;
        const mcp = targetHosts(yield* Target).mcp;
        const plain = yield* consentTo(actors.owner, `${mcp}/mcp`);
        expect(plain.refused, "authorize answers for Executor's own MCP URL").toBeNull();
        const named = yield* consentTo(
          actors.owner,
          appResource(mcp, `named-${randomUUID().slice(0, 8)}`),
        );
        expect(
          named.refused,
          "with new-format apps off, an app's MCP URL is no OAuth resource, as before the build",
        ).toBe("invalid_target");
        const signedOut = yield* authorizeAnswer(
          yield* (yield* Api).session(),
          appResource(mcp, `named-${randomUUID().slice(0, 8)}`),
          "named",
        );
        expect(
          signedOut.error,
          "before sign-in too, with new-format apps off, an app's MCP URL is no OAuth resource, as before the build",
        ).toBe("invalid_target");
      }),
    ),
  );

  it.effect(scenarios.selfHostAppsOAuthAppResourceOn.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const mcp = targetHosts(yield* Target).mcp;
        const unknown = yield* consentTo(
          actors.owner,
          appResource(mcp, `nobody-${randomUUID().slice(0, 8)}`),
        );
        expect(
          unknown.refused,
          "a slug that is no new-format app is no OAuth resource, and nothing is made for it",
        ).toBe("invalid_target");
        const app = yield* deploy(
          actors.owner,
          `OAuth resource ${randomUUID().slice(0, 8)}`,
          callersApartApp("oauth-resource"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const served = yield* consentTo(actors.owner, appResource(mcp, app.slug));
        expect(
          served.refused,
          "a deployed new-format app's MCP URL is an OAuth resource and reaches consent",
        ).toBeNull();
        const anonymous = yield* api.session();
        const nobody = sameLengthSlug(app.slug.length);
        const forServed = yield* authorizeAnswer(anonymous, appResource(mcp, app.slug), app.slug);
        const forNobody = yield* authorizeAnswer(anonymous, appResource(mcp, nobody), nobody);
        yield* (yield* Evidence).json("oauth-anonymous.json", { forServed, forNobody });
        expect(
          { status: forServed.status, body: forServed.body, headers: forServed.headers },
          "before sign-in, a served app's slug is answered exactly as an unknown slug of the same length, so an anonymous request learns nothing about which apps exist",
        ).toEqual({ status: forNobody.status, body: forNobody.body, headers: forNobody.headers });
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });
        yield* switchTo("false");
        const paused = yield* consentTo(actors.owner, appResource(mcp, app.slug));
        expect(
          paused.refused,
          "with new-format apps switched off again, the app's MCP URL is no OAuth resource, as before the build, though its resource was made while they were on",
        ).toBe("invalid_target");
        const replaced = yield* api.request(
          actors.owner,
          "POST",
          `${prefix}/apps/${app.id}/deploy`,
          {
            files: todaysFormatPing("today"),
          },
        );
        expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
        yield* switchTo("true");
        const today = yield* consentTo(actors.owner, appResource(mcp, app.slug));
        expect(
          today.refused,
          "once today's format is deployed into the app while new-format apps are off, its MCP URL is no new-format OAuth resource",
        ).toBe("invalid_target");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
