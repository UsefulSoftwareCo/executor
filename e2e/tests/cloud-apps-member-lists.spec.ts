import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { memberUpstreamApp, memberUpstreamPath } from "../support/member-upstream-app.ts";

const Created = Schema.Struct({ id: Schema.String });
const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Facts = Schema.Struct({
  address: Schema.Struct({
    url: Schema.String,
    status: Schema.Literals(["ready", "pending", "failed"]),
  }),
});
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Searched = Schema.Struct({ items: Schema.Array(Schema.Struct({ path: Schema.String })) });
const Described = Schema.Struct({ items: Schema.Array(Schema.Struct({ path: Schema.String })) });
const Answered = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Union([
      Schema.Struct({
        ok: Schema.Literal(true),
        value: Schema.Struct({ tool: Schema.String, member: Schema.String }),
      }),
      Schema.Struct({
        ok: Schema.Literal(false),
        error: Schema.Struct({ message: Schema.String }),
      }),
    ]),
  }),
});

const TOOLS = 6;
const ADDRESS_WAIT = "10 minutes";

layer(HostedLive, { excludeTestServices: true })("Cloud member tool lists", (it) => {
  it.effect(
    scenarios.cloudAppsMemberListsTwoOrganisations.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const cleanups: Array<Effect.Effect<unknown, unknown>> = [];
          yield* Effect.addFinalizer(() =>
            Effect.forEach(cleanups.reverse(), (cleanup) => Effect.ignore(cleanup), {
              discard: true,
            }),
          );
          const organisation = (name: string) =>
            Effect.gen(function* () {
              const created = yield* body(
                Created,
                yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
                  name: `${name} ${suffix}`,
                  slug: `${name.toLowerCase().replaceAll(" ", "-")}-${suffix}`,
                  keepCurrentActiveOrganization: true,
                }),
              );
              cleanups.push(
                api.request(actors.member, "DELETE", `/api/organizations/${created.id}`),
              );
              return created.id;
            });
          const deployIn = (
            actor: Session,
            organization: string,
            name: string,
            files: ReadonlyArray<unknown>,
          ) =>
            Effect.gen(function* () {
              const prefix = `/api/organizations/${organization}`;
              const deployed = yield* api.request(actor, "POST", `${prefix}/apps/deploy`, {
                name: `${name} ${suffix}`,
                files,
              });
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              const app = yield* body(Deployed, deployed);
              cleanups.push(api.request(actor, "DELETE", `${prefix}/apps/${app.id}`));
              return app;
            });
          const linkKey = (actor: Session, organization: string, app: string, value: string) =>
            Effect.gen(function* () {
              const connection = yield* body(
                Schema.Struct({ connection: Schema.String }),
                yield* api.request(
                  actor,
                  "POST",
                  `/dashboard/api/apps-host/apps/${app}/accounts/work/connections`,
                ),
              );
              const linked = yield* api.request(
                actor,
                "POST",
                `/api/organizations/${organization}/connections/${connection.connection}/submit`,
                { method: "key", label: "Work", fields: { api_key: value } },
              );
              expect(linked.status, JSON.stringify(linked.body)).toBe(200);
            });
          const agentIn = (actor: Session, organization: string, label: string) =>
            Effect.gen(function* () {
              const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
                name: `Cloud member lists ${label}`,
              });
              expect(issued.status, JSON.stringify(issued.body)).toBe(200);
              const key = yield* body(Token, issued);
              cleanups.push(
                api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id }),
              );
              const client = yield* mcp.connect(key.key, `cloud-member-lists-${label}`, {
                organization,
                mode: "model",
              });
              const send = (step: string, name: string, args: unknown) =>
                client.use(`${label}: ${step}`, (client, signal) =>
                  client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                    signal,
                  }),
                );
              return <A>(step: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
                Effect.gen(function* () {
                  let result = yield* send(step, name, args);
                  for (let round = 1; round <= 5; round++) {
                    const pending = Schema.decodeUnknownOption(
                      Schema.Struct({
                        status: Schema.Literal("approval-required"),
                        requestId: Schema.String,
                      }),
                    )(result.structuredContent);
                    if (pending._tag === "None") break;
                    result = yield* send(`${step}: approve`, "resume", {
                      requestId: pending.value.requestId,
                      response: { action: "accept", content: {} },
                    });
                  }
                  yield* evidence.json(
                    `${label}-${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                    result.structuredContent ?? result.content,
                  );
                  return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent);
                });
            });

          const alphaKey = `alpha-${randomUUID()}`;
          const betaKey = `beta-${randomUUID()}`;
          const alphaTools = Array.from({ length: TOOLS }, (_, index) => `alpha_${index}`);
          const betaTools = Array.from({ length: TOOLS }, (_, index) => `beta_${index}`);
          const upstreamOrganisation = yield* organisation("Member upstream");
          const upstream = yield* deployIn(
            actors.member,
            upstreamOrganisation,
            "Upstream",
            memberUpstreamApp("member-upstream", {
              [alphaKey]: { label: "alpha", tools: alphaTools },
              [betaKey]: { label: "beta", tools: betaTools },
            }),
          );
          const facts = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(
                actors.member,
                "GET",
                `/api/organizations/${upstreamOrganisation}/apps/${upstream.id}/host`,
              ),
            );
            if (found.address.status === "failed")
              return yield* Effect.die(new Error("The upstream app's address failed"));
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error("The upstream app's address is not ready"));
            return found;
          }).pipe(Effect.retry(Schedule.spaced("5 seconds")), Effect.timeout(ADDRESS_WAIT));
          const upstreamUrl = new URL(memberUpstreamPath, facts.address.url).href;
          const initialised = yield* Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient;
            const response = yield* client.execute(
              HttpClientRequest.post(upstreamUrl).pipe(
                HttpClientRequest.setHeaders({
                  accept: "application/json, text/event-stream",
                  "x-member-key": alphaKey,
                }),
                HttpClientRequest.bodyText(
                  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
                  "application/json",
                ),
              ),
            );
            if (response.status !== 200)
              return yield* Effect.fail(new Error(`The upstream answered ${response.status}`));
            return response.status;
          }).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 24 }),
          );
          expect(initialised).toBe(200);

          const organisationA = actors.organization.id;
          const organisationB = yield* organisation("Member lists B");
          const files = [memberToolsManifest, memberToolsApp(upstreamUrl)];
          const proxyA = yield* deployIn(actors.owner, organisationA, "Proxy A", files);
          const proxyB = yield* deployIn(actors.member, organisationB, "Proxy B", files);
          yield* linkKey(actors.owner, organisationA, proxyA.id, alphaKey);
          yield* linkKey(actors.member, organisationB, proxyB.id, betaKey);
          const a = yield* agentIn(actors.owner, organisationA, "a");
          const b = yield* agentIn(actors.member, organisationB, "b");
          const pathIn = (slug: string, name: string) => `tools[${JSON.stringify(slug)}].${name}`;
          const expected = (slug: string, tools: ReadonlyArray<string>) =>
            ["ping", ...tools.map((tool) => `work.${tool}`)]
              .map((name) => pathIn(slug, name))
              .toSorted();
          const searched = (agent: typeof a, step: string, slug: string) =>
            Effect.map(
              agent(step, "search", { namespace: slug, query: "", limit: 100 }, Searched),
              (found) => found.items.map((item) => item.path).toSorted(),
            );

          expect(yield* searched(a, "Organisation A's member searches", proxyA.slug)).toEqual(
            expected(proxyA.slug, alphaTools),
          );
          expect(yield* searched(b, "Organisation B's member searches", proxyB.slug)).toEqual(
            expected(proxyB.slug, betaTools),
          );
          const everything = yield* a(
            "Organisation A's member searches everything for beta",
            "search",
            { query: "beta", limit: 100 },
            Searched,
          );
          expect(
            everything.items.filter((item) => item.path.includes("beta_")),
            "nothing of B's list reaches A's search",
          ).toEqual([]);
          const described = yield* a(
            "Organisation A's member describes B's tool",
            "describe",
            { paths: [pathIn(proxyA.slug, `work.${betaTools[0]}`)] },
            Described,
          );
          expect(described.items, "A cannot describe B's tool").toEqual([]);
          const aCallsB = yield* a(
            "Organisation A's member calls B's tool",
            "call",
            { calls: { path: pathIn(proxyA.slug, `work.${betaTools[0]}`), input: {} } },
            Answered,
          );
          expect(aCallsB.execution.value.ok, "B's tool is not A's to call").toBe(false);
          if (!aCallsB.execution.value.ok)
            expect(aCallsB.execution.value.error.message).toContain(
              `Unknown tool: ${betaTools[0]}`,
            );
          const aCalls = yield* a(
            "Organisation A's member calls their own tool",
            "call",
            { calls: { path: pathIn(proxyA.slug, `work.${alphaTools[0]}`), input: {} } },
            Answered,
          );
          const bCalls = yield* b(
            "Organisation B's member calls their own tool",
            "call",
            { calls: { path: pathIn(proxyB.slug, `work.${betaTools[0]}`), input: {} } },
            Answered,
          );
          yield* evidence.json("two-organisations.json", {
            upstream: { organisation: upstreamOrganisation, app: upstream.id, url: upstreamUrl },
            a: { organisation: organisationA, app: proxyA.id, call: aCalls.execution.value },
            b: { organisation: organisationB, app: proxyB.id, call: bCalls.execution.value },
            aCallsB: aCallsB.execution.value,
          });
          expect(aCalls.execution.value).toEqual({
            ok: true,
            value: { tool: alphaTools[0], member: "alpha" },
          });
          expect(bCalls.execution.value).toEqual({
            ok: true,
            value: { tool: betaTools[0], member: "beta" },
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    25 * 60_000,
  );
});
