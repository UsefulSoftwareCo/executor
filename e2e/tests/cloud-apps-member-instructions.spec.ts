import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { memberUpstreamApp, memberUpstreamPath } from "../support/member-upstream-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Facts = Schema.Struct({
  address: Schema.Struct({
    url: Schema.String,
    status: Schema.Literals(["ready", "pending", "failed"]),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Cloud member instructions", (it) => {
  it.effect(
    scenarios.cloudAppsMemberInstructions.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const manyKey = `many-${randomUUID()}`;
          const fewKey = `few-${randomUUID()}`;
          const upstream = yield* deploy(
            actors.owner,
            `Member upstream ${randomUUID().slice(0, 8)}`,
            memberUpstreamApp("member-upstream", {
              [manyKey]: {
                label: "many",
                tools: ["list_issues", "get_issue"],
                instructions: "Tools for the many member.",
              },
              [fewKey]: {
                label: "few",
                tools: ["list_events"],
                instructions: "Tools for the few member.",
              },
            }),
          );
          const facts = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${upstream.id}/host`),
            );
            if (found.address.status === "failed")
              return yield* Effect.die(new Error("The upstream app's address failed"));
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error("The upstream app's address is not ready"));
            return found;
          }).pipe(Effect.retry(Schedule.spaced("5 seconds")), Effect.timeout("10 minutes"));
          const upstreamUrl = new URL(memberUpstreamPath, facts.address.url).href;
          yield* Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient;
            const response = yield* client.execute(
              HttpClientRequest.post(upstreamUrl).pipe(
                HttpClientRequest.setHeaders({
                  accept: "application/json, text/event-stream",
                  "x-member-key": manyKey,
                }),
                HttpClientRequest.bodyText(
                  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
                  "application/json",
                ),
              ),
            );
            if (response.status !== 200)
              return yield* Effect.fail(new Error(`The upstream answered ${response.status}`));
          }).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 24 }),
          );

          const app = yield* deploy(
            actors.owner,
            `Member instructions ${randomUUID().slice(0, 8)}`,
            [memberToolsManifest, memberToolsApp(upstreamUrl)],
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", manyKey);
          yield* linkKey(actors.member, app.id, "work", fewKey);
          const told = (who: Effect.Success<ReturnType<typeof agent>>, step: string) =>
            Effect.andThen(
              who.raw(`${step}: list the app's tools first`, "search", {
                namespace: app.slug,
                query: "",
                limit: 50,
              }),
              Effect.map(who.raw(step, "skills", { app: app.slug, name: "tools" }), (result) =>
                JSON.stringify(result.structuredContent ?? result.content),
              ),
            );
          const a = yield* told(
            yield* agent(actors.owner, "linked-many"),
            "A reads the tools skill",
          );
          const b = yield* told(
            yield* agent(actors.member, "linked-few"),
            "B reads the tools skill",
          );
          const c = yield* told(yield* agent(actors.admin, "unlinked"), "C reads the tools skill");
          yield* evidence.json("member-instructions.json", { a, b, c });

          expect(a, "A's remote's section, under its prefix").toContain(
            "## work\\n\\nTools for the many member.",
          );
          expect(a, "nothing of B's remote").not.toContain("Tools for the few member.");
          expect(b, "B's remote's section, under its prefix").toContain(
            "## work\\n\\nTools for the few member.",
          );
          expect(b, "nothing of A's remote").not.toContain("Tools for the many member.");
          expect(c, "C linked nothing: no remote's section").not.toContain("## work");
          expect(c).not.toContain("Tools for the");
          expect(
            c,
            "the app declares no instructions of its own, so C has no tools skill",
          ).toContain("AppSkillNotFound");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
