import { expect } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { Api, body } from "./api.ts";
import { readAppDirectory } from "./app-source.ts";
import { expectSandboxRefused } from "./page-build-kernel.ts";
import { McpClient } from "./mcp-client.ts";
import { Target } from "./platform.ts";
import { appAddress, selfHostAppsHostSetup } from "./self-host-apps.ts";
import { withViteBuild } from "./vite-page.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});

const SelfHostDeployed = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});

const vitePage = Effect.map(readAppDirectory("packages/apps-next/example"), withViteBuild);

export const localPageRefusedBelowLandlock4 = (abi: number) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const deployed = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      { owner: "local", name: "Page this host cannot build", files: yield* vitePage },
      headers,
    );
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const answer = yield* body(Deployed, deployed);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${answer.app.id}`, undefined, headers).pipe(Effect.ignore),
    );
    const port = new URL(target.metadata.origin).port;
    const page = yield* appAddress(
      target.metadata.origin,
      `${answer.app.id.replace(/^app_/u, "app-")}.localhost:${port}`,
      "/",
      { accept: "text/html" },
    );
    yield* expectSandboxRefused({
      abi,
      warnings: answer.warnings,
      pageStatus: page.status,
      serverLog: `${target.directory}/server.log`,
    });
  });

export const selfHostPageRefusedBelowLandlock4 = (abi: number) =>
  Effect.gen(function* () {
    const target = yield* Target;
    const { api, actors, prefix } = yield* selfHostAppsHostSetup;
    const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
      name: "Page this host cannot build",
      files: yield* vitePage,
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const answer = yield* body(SelfHostDeployed, deployed);
    yield* Effect.addFinalizer(() =>
      api.request(actors.owner, "DELETE", `${prefix}/apps/${answer.id}`).pipe(Effect.ignore),
    );
    const port = new URL(target.metadata.origin).port;
    const page = yield* appAddress(
      target.metadata.origin,
      `${answer.slug}.${actors.organization.slug}.localhost:${port}`,
      "/",
      { accept: "text/html" },
    );
    yield* expectSandboxRefused({
      abi,
      warnings: answer.warnings,
      pageStatus: page.status,
      serverLog: `${target.directory}/server.log`,
    });
  }).pipe(Effect.provide(McpClient.layer));
