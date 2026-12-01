import { expect, layer } from "@effect/vitest";
import { Effect, Option, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { methodsApp } from "../support/echo-app.ts";
import { appsManifest } from "../support/apps-release.ts";
import { dnsAnswers, tlsAnswers } from "../support/address-probe.ts";
import { Evidence } from "../support/evidence.ts";

const ORGANISATIONS = 5;
const WAIT_MS = 12 * 60_000;
const POLL_MS = 2_000;

const Address = Schema.Struct({
  url: Schema.String,
  status: Schema.Literals(["ready", "pending", "failed"]),
  reason: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});
const Deployed = Schema.Struct({ id: Schema.String, address: Address });
const Facts = Schema.Struct({ address: Address });
const Created = Schema.Struct({ id: Schema.String });

const appAnswers = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(new URL("/open", url).href);
    return response.status === 207;
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.provide(FetchHttpClient.layer),
    Effect.orElseSucceed(() => false),
  );

layer(HostedLive, { excludeTestServices: true })("Cloud app address readiness", (it) => {
  it.effect(
    scenarios.cloudAppsAddressReady.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            evidence = yield* Evidence;
          const one = (index: number) =>
            Effect.gen(function* () {
              const suffix = randomUUID().slice(0, 8);
              const creating = Date.now();
              const organization = yield* body(
                Created,
                yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
                  name: `Address ${index} ${suffix}`,
                  slug: `address-${index}-${suffix}`,
                  keepCurrentActiveOrganization: true,
                }),
              );
              const prefix = `/api/organizations/${organization.id}`;
              yield* Effect.addFinalizer(() =>
                Effect.ignore(
                  api.request(actors.member, "DELETE", `/api/organizations/${organization.id}`),
                ),
              );
              const started = Date.now();
              const deployed = yield* api.request(actors.member, "POST", `${prefix}/apps/deploy`, {
                name: `No page ${suffix}`,
                files: methodsApp(`no-page-${index}`),
              });
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              const app = yield* body(Deployed, deployed);
              const deployedAt = Date.now();
              yield* Effect.addFinalizer(() =>
                Effect.ignore(api.request(actors.member, "DELETE", `${prefix}/apps/${app.id}`)),
              );
              const hostname = new URL(app.address.url).hostname;
              const seconds = (at: number | undefined) =>
                at === undefined ? null : Math.round((at - deployedAt) / 100) / 10;
              const seen: {
                dns?: number;
                tls?: number;
                ready?: number;
                failed?: number;
                answered?: number;
                answeredWhilePending?: boolean;
              } = {};
              const statuses: Array<{ at: number | null; status: string }> = [];
              const tick = Effect.gen(function* () {
                const response = yield* api.request(
                  actors.member,
                  "GET",
                  `${prefix}/apps/${app.id}/host`,
                );
                const facts = yield* body(Facts, response).pipe(Effect.option);
                const status = Option.match(facts, {
                  onNone: () =>
                    `answered ${response.status}: ${JSON.stringify(response.body).slice(0, 200)}`,
                  onSome: (found) => found.address.status,
                });
                const now = Date.now();
                if (statuses.at(-1)?.status !== status) statuses.push({ at: seconds(now), status });
                if (status === "ready") seen.ready ??= now;
                if (status === "failed") seen.failed ??= now;
                if (seen.dns === undefined && (yield* dnsAnswers(hostname))) seen.dns = Date.now();
                if (seen.tls === undefined && (yield* tlsAnswers(hostname))) seen.tls = Date.now();
                if (seen.answered === undefined && (yield* appAnswers(app.address.url))) {
                  seen.answered = Date.now();
                  if (status !== "ready") seen.answeredWhilePending = true;
                }
                return (
                  seen.failed !== undefined ||
                  (seen.answered !== undefined && seen.ready !== undefined)
                );
              });
              yield* tick.pipe(
                Effect.repeat({
                  schedule: Schedule.spaced(`${POLL_MS} millis`),
                  until: (done) => done,
                }),
                Effect.timeout(`${WAIT_MS} millis`),
                Effect.ignore,
              );
              const iso = (at: number | undefined) =>
                at === undefined ? null : new Date(at).toISOString();
              return {
                organization: organization.id,
                at: {
                  creating: iso(creating),
                  deployStarted: iso(started),
                  deployed: iso(deployedAt),
                  dns: iso(seen.dns),
                  tls: iso(seen.tls),
                  ready: iso(seen.ready),
                  failed: iso(seen.failed),
                  firstAnswer: iso(seen.answered),
                },
                hostname,
                deployAnswer: app.address.status,
                deploySeconds: Math.round((deployedAt - started) / 100) / 10,
                statuses,
                secondsFromDeploy: {
                  dns: seconds(seen.dns),
                  tls: seconds(seen.tls),
                  ready: seconds(seen.ready),
                  failed: seconds(seen.failed),
                  firstAnswer: seconds(seen.answered),
                },
                readyToFirstAnswer:
                  seen.ready === undefined || seen.answered === undefined
                    ? null
                    : Math.round((seen.answered - seen.ready) / 100) / 10,
                answeredWhilePending: seen.answeredWhilePending === true,
              };
            });
          const results = yield* Effect.forEach(
            Array.from({ length: ORGANISATIONS }, (_, index) => index + 1),
            one,
            { concurrency: "unbounded" },
          );
          yield* evidence.json("address-readiness.json", results);
          yield* Effect.logInfo(`address-readiness ${JSON.stringify(results)}`);
          for (const result of results) {
            expect(["pending", "ready"], result.hostname).toContain(result.deployAnswer);
            expect(result.secondsFromDeploy.failed, result.hostname).toBeNull();
            expect(
              result.secondsFromDeploy.ready,
              `${result.hostname} became ready`,
            ).not.toBeNull();
            expect(
              result.secondsFromDeploy.firstAnswer,
              `${result.hostname} answered from outside once ready`,
            ).not.toBeNull();
            if (result.deployAnswer === "ready")
              expect(result.secondsFromDeploy.firstAnswer, result.hostname).not.toBeNull();
          }
        }),
      ),
    WAIT_MS + 5 * 60_000,
  );

  it.effect(scenarios.cloudAppsAddressTooLong.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence;
        const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
        const slug = `too-long-address-${suffix}-${"x".repeat(45 - 18 - suffix.length)}`;
        expect(slug.length).toBe(45);
        const organization = yield* body(
          Created,
          yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
            name: `Too long ${suffix}`,
            slug,
            keepCurrentActiveOrganization: true,
          }),
        );
        const prefix = `/api/organizations/${organization.id}`;
        yield* Effect.addFinalizer(() =>
          Effect.ignore(
            api.request(actors.member, "DELETE", `/api/organizations/${organization.id}`),
          ),
        );
        const deployed = yield* api.request(actors.member, "POST", `${prefix}/apps/deploy`, {
          name: `Too long ${suffix}`,
          files: methodsApp(`too-long-${suffix}`),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.member, "DELETE", `${prefix}/apps/${app.id}`)),
        );
        const facts = yield* body(
          Facts,
          yield* api.request(actors.member, "GET", `${prefix}/apps/${app.id}/host`),
        );
        const today = yield* api.request(actors.member, "POST", `${prefix}/apps/deploy`, {
          name: `Today too long ${suffix}`,
          files: [
            {
              path: "index.ts",
              content: `import { defineApp, router } from "apps";\nexport default defineApp({}, async () => ({ tools: router({}) }));\n`,
            },
            appsManifest,
          ],
        });
        expect(today.status, JSON.stringify(today.body)).toBe(200);
        const todays = yield* body(Schema.Struct({ id: Schema.String }), today);
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.member, "DELETE", `${prefix}/apps/${todays.id}`)),
        );
        yield* evidence.json("address-too-long.json", {
          slug,
          deployAddress: app.address,
          factsAddress: facts.address,
          todaysDeployKeys: Object.keys(today.body as object),
        });
        for (const address of [app.address, facts.address]) {
          expect(address.status).toBe("failed");
          expect(address.reason).toBe("too_long");
          expect(address.message).toContain("Rename the app or its organization");
        }
        expect(Object.keys(today.body as object)).not.toContain("address");
      }),
    ),
  );
});
