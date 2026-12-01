import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { Api } from "../support/api.ts";
import { newFormatPing, todaysFormatPing } from "../support/call-time-apps.ts";
import { HostedLive, TestLive, withCase, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const fields = (value: unknown, id: string): unknown => {
  const found = (candidate: unknown): Record<string, unknown> | undefined => {
    if (typeof candidate !== "object" || candidate === null) return undefined;
    if (Array.isArray(candidate)) {
      for (const item of candidate) {
        const inner = found(item);
        if (inner !== undefined) return inner;
      }
      return undefined;
    }
    const record = candidate as Record<string, unknown>;
    if (record.id === id) return record;
    for (const inner of Object.values(record)) {
      const deeper = found(inner);
      if (deeper !== undefined) return deeper;
    }
    return undefined;
  };
  const app = found(value);
  if (app === undefined) return { missing: true };
  return {
    keys: Object.keys(app).sort(),
    activeVersion: app.activeVersion,
    activeDeployment: app.activeDeployment,
    hostDeployment: app.hostDeployment,
  };
};

const todaysKeys = [
  "activeDeployment",
  "activeVersion",
  "code",
  "copiedFrom",
  "createdAt",
  "id",
  "name",
  "owner",
  "repository",
  "requirements",
  "slug",
];

type Shown = Record<
  string,
  {
    readonly newFormat: {
      readonly keys?: ReadonlyArray<string>;
      readonly activeVersion?: unknown;
      readonly hostDeployment?: unknown;
    };
    readonly today: { readonly keys?: ReadonlyArray<string>; readonly hostDeployment?: unknown };
  }
>;

const pinShown = (shown: Shown, deployRoad: string) => {
  const deployment = shown[deployRoad]?.newFormat.activeVersion;
  expect(typeof deployment, "the deploy answer names the new-format app's deployment").toBe(
    "string",
  );
  for (const [road, entry] of Object.entries(shown)) {
    expect(
      entry.newFormat.hostDeployment,
      `${road} says the new-format app is deployed and which deployment is active`,
    ).toBe(deployment);
    expect(entry.today.keys, `${road} shows a today's app exactly as before`).toEqual(todaysKeys);
    expect(
      entry.today.hostDeployment,
      `${road} gives a today's app no hostDeployment`,
    ).toBeUndefined();
  }
  for (const [road, entry] of Object.entries(shown))
    expect(
      entry.newFormat.activeVersion,
      road === deployRoad
        ? `${road}, a deploy answer, keeps the deployment in activeVersion, as its contract requires a version`
        : `${road} keeps a new-format app's activeVersion null: it is today's format's field`,
    ).toBe(road === deployRoad ? deployment : null);
};

layer(TestLive, { excludeTestServices: true })("Deployed apps shown on local", (it) => {
  it.effect(scenarios.localAppsDeployedShown.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const suffix = randomUUID().slice(0, 8);
        const deployOf = (name: string, files: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            const deployed = yield* send("POST", "/v1/apps/deploy", {
              owner: "local",
              name,
              files,
            });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const id = (deployed.body as { app: { id: string } }).app.id;
            yield* Effect.addFinalizer(() =>
              send("DELETE", `/v1/apps/${id}?owner=local`).pipe(Effect.ignore),
            );
            return { id, answer: deployed.body };
          });
        const newFormat = yield* deployOf(`Shown new ${suffix}`, newFormatPing("v0"));
        const today = yield* deployOf(`Shown today ${suffix}`, todaysFormatPing("today"));
        const roads = {
          "POST /v1/apps/deploy": (id: string) =>
            Effect.succeed(id === newFormat.id ? newFormat.answer : today.answer),
          "GET /v1/apps/:app": (id: string) =>
            Effect.map(send("GET", `/v1/apps/${id}?owner=local`), (response) => response.body),
          "GET /v1/apps": () =>
            Effect.map(send("GET", "/v1/apps?owner=local"), (response) => response.body),
          "GET /api/apps (the CLI's apps list)": () =>
            Effect.map(send("GET", "/api/apps"), (response) => response.body),
          "GET /dashboard/api/overview": () =>
            Effect.map(send("GET", "/dashboard/api/overview"), (response) => response.body),
          "GET /dashboard/api/apps/:app": (id: string) =>
            Effect.map(send("GET", `/dashboard/api/apps/${id}`), (response) => response.body),
        } as const;
        const shown: Record<string, unknown> = {};
        for (const [road, read] of Object.entries(roads))
          shown[road] = {
            newFormat: fields(yield* read(newFormat.id), newFormat.id),
            today: fields(yield* read(today.id), today.id),
          };
        yield* evidence.json("deployed-shown.json", shown);
        pinShown(shown as Shown, "POST /v1/apps/deploy");
        for (const scope of ["app", "user"] as const) {
          const list = (id: string) => send("GET", `/dashboard/api/apps/${id}/accounts/${scope}`);
          const newFormatLinks = yield* list(newFormat.id);
          expect(newFormatLinks.status, JSON.stringify(newFormatLinks.body)).toBe(200);
          expect(
            newFormatLinks.body,
            `a new-format app's ${scope} list answers in today's shape on local`,
          ).toEqual([]);
          const todaysLinks = yield* list(today.id);
          expect(todaysLinks.status, JSON.stringify(todaysLinks.body)).toBe(200);
          expect(
            todaysLinks.body,
            `a today's app's ${scope} list answers as before on local`,
          ).toEqual([]);
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

layer(HostedLive, { excludeTestServices: true })("Deployed apps shown on self-host", (it) => {
  it.effect(scenarios.selfHostAppsDeployedShown.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, cleanups } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const suffix = randomUUID().slice(0, 8);
        const deployOf = (name: string, files: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name,
              files,
            });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const id = (deployed.body as { id: string }).id;
            cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${id}`));
            return { id, answer: deployed.body };
          });
        const newFormat = yield* deployOf(`Shown new ${suffix}`, newFormatPing("v0"));
        const today = yield* deployOf(`Shown today ${suffix}`, todaysFormatPing("today"));
        const get = (path: string) =>
          Effect.map(api.request(actors.owner, "GET", path), (response) => response.body);
        const roads = {
          "POST …/apps/deploy": (id: string) =>
            Effect.succeed(id === newFormat.id ? newFormat.answer : today.answer),
          "GET …/apps/:app": (id: string) => get(`${prefix}/apps/${id}`),
          "GET …/apps (the CLI's apps list)": () => get(`${prefix}/apps`),
          "GET …/inventory": () => get(`${prefix}/inventory`),
        } as const;
        const shown: Record<string, unknown> = {};
        for (const [road, read] of Object.entries(roads))
          shown[road] = {
            newFormat: fields(yield* read(newFormat.id), newFormat.id),
            today: fields(yield* read(today.id), today.id),
          };
        yield* evidence.json("deployed-shown.json", shown);
        pinShown(shown as Shown, "POST …/apps/deploy");
        for (const scope of ["app", "user"] as const) {
          const list = (id: string) =>
            api.request(actors.owner, "GET", `${prefix}/apps/${id}/accounts/${scope}`);
          const newFormatLinks = yield* list(newFormat.id);
          expect(newFormatLinks.status, JSON.stringify(newFormatLinks.body)).toBe(200);
          expect(
            newFormatLinks.body,
            `a new-format app's appAccounts.${scope}List answers in today's shape`,
          ).toEqual([]);
          const todaysLinks = yield* list(today.id);
          expect(todaysLinks.status, JSON.stringify(todaysLinks.body)).toBe(200);
          expect(todaysLinks.body, `a today's app's ${scope}List answers as before`).toEqual([]);
        }
        const saved = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name: `Shown saved ${suffix}`,
          files: newFormatPing("saved"),
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const savedId = (saved.body as { readonly id: string }).id;
        cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${savedId}`));
        for (const scope of ["app", "user"] as const) {
          const savedLinks = yield* api.request(
            actors.owner,
            "GET",
            `${prefix}/apps/${savedId}/accounts/${scope}`,
          );
          expect(
            [savedLinks.status, savedLinks.body],
            `a saved new-format app that was never deployed is not refused by its ${scope}List, as its page asks for it`,
          ).toEqual([200, []]);
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
