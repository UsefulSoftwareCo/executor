import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { memberUpstreamApp, memberUpstreamPath } from "../support/member-upstream-app.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Facts = Schema.Struct({
  address: Schema.Struct({
    url: Schema.String,
    status: Schema.Literals(["ready", "pending", "failed"]),
  }),
});
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
  remaining: Schema.Number,
  unavailableApps: Schema.optional(
    Schema.Array(Schema.Struct({ app: Schema.String, reason: Schema.String })),
  ),
});
const Answered = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ tool: Schema.String, member: Schema.String }),
    }),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Cloud member list shows what fits", (it) => {
  it.effect(
    scenarios.cloudAppsMemberListShowsWhatFits.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const organization = actors.organization.id;
          const prefix = `/api/organizations/${organization}`;
          const suffix = randomUUID().slice(0, 8);
          const cleanups: Array<Effect.Effect<unknown, unknown>> = [];
          yield* Effect.addFinalizer(() =>
            Effect.forEach(cleanups.reverse(), (cleanup) => Effect.ignore(cleanup), {
              discard: true,
            }),
          );
          const deploy = (actor: Session, name: string, files: ReadonlyArray<unknown>) =>
            Effect.gen(function* () {
              const deployed = yield* api.request(actor, "POST", `${prefix}/apps/deploy`, {
                name: `${name} ${suffix}`,
                files,
              });
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              const app = yield* body(Deployed, deployed);
              cleanups.push(api.request(actor, "DELETE", `${prefix}/apps/${app.id}`));
              return app;
            });
          const seat = `fits-${randomUUID()}`;
          const upstream = yield* deploy(
            actors.owner,
            "Fits upstream",
            memberUpstreamApp("fits-upstream", {
              [seat]: { label: "Fits", tools: [], generated: 10_000 },
            }),
          );
          const facts = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${upstream.id}/host`),
            );
            if (found.address.status !== "ready")
              return yield* Effect.fail(
                new Error(`The upstream's address is ${found.address.status}`),
              );
            return found;
          }).pipe(Effect.retry(Schedule.spaced("5 seconds")), Effect.timeout("10 minutes"));
          const proxy = yield* deploy(actors.owner, "Fits", [
            memberToolsManifest,
            memberToolsApp(new URL(memberUpstreamPath, facts.address.url).href),
          ]);
          const connection = yield* body(
            Schema.Struct({ connection: Schema.String }),
            yield* api.request(
              actors.owner,
              "POST",
              `/dashboard/api/apps-host/apps/${proxy.id}/accounts/work/connections`,
            ),
          );
          const submitted = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/connections/${connection.connection}/submit`,
            { method: "key", label: "Fits", fields: { api_key: seat } },
          );
          expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: `Cloud list fits ${suffix}`,
          });
          const key = yield* body(Token, issued);
          cleanups.push(
            api.request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id }),
          );
          const client = yield* mcp.connect(key.key, "cloud-list-fits", {
            organization,
            mode: "model",
          });
          const send = (label: string, name: string, args: Record<string, unknown>) =>
            Effect.gen(function* () {
              let result = yield* client.use(label, (client, signal) =>
                client.callTool({ name, arguments: args }, undefined, {
                  signal,
                  timeout: 300_000,
                }),
              );
              for (let round = 1; round <= 5; round++) {
                const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
                if (pending._tag === "None") break;
                result = yield* client.use(`${label}: approve`, (client, signal) =>
                  client.callTool(
                    {
                      name: "resume",
                      arguments: {
                        requestId: pending.value.requestId,
                        response: { action: "accept", content: {} },
                      },
                    },
                    undefined,
                    { signal, timeout: 300_000 },
                  ),
                );
              }
              yield* evidence.json(
                `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                result.structuredContent ?? result.content,
              );
              return result;
            });
          const last = "tool_9999";
          const path = `tools[${JSON.stringify(proxy.slug)}].work.${last}`;
          const page = yield* Effect.gen(function* () {
            const searched = yield* send("Search a list over the tool cap", "search", {
              namespace: proxy.slug,
              query: "",
              limit: 100,
            });
            const decoded = yield* Schema.decodeUnknownEffect(Page)(searched.structuredContent);
            if (decoded.items.length + decoded.remaining === 0)
              return yield* Effect.fail(new Error("The member's list is still being listed"));
            return decoded;
          }).pipe(Effect.retry(Schedule.spaced("30 seconds")), Effect.timeout("6 minutes"));
          expect(page.items.length + page.remaining, "search holds the first 10,000").toBe(10_000);
          const reasons = (page.unavailableApps ?? [])
            .filter((entry) => entry.app === proxy.id)
            .map((entry) => entry.reason);
          expect(reasons.length).toBe(1);
          expect(reasons[0]).toContain(
            "has 10,001 tools; search holds the first 10,000, so 1 is not shown. They can still be called by name.",
          );
          const named = yield* Schema.decodeUnknownEffect(Page)(
            (yield* send("Search for the tool not held", "search", {
              namespace: proxy.slug,
              query: last,
              limit: 5,
            })).structuredContent,
          );
          expect(
            named.items.map((item) => item.path),
            "the 10,001st tool is not in search",
          ).not.toContain(path);
          const called = yield* Schema.decodeUnknownEffect(Answered)(
            (yield* send("Call the tool not held by name", "call", {
              calls: { path, input: {} },
            })).structuredContent,
          );
          expect(
            called.execution.value.value,
            "the call by name answered from the upstream",
          ).toEqual({ tool: last, member: "Fits" });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    30 * 60_000,
  );
});
