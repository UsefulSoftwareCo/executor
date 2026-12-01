import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { methodsApp } from "../support/echo-app.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Address = Schema.Struct({
  url: Schema.String,
  status: Schema.Literals(["ready", "pending", "failed"]),
});

const atAddress = (origin: string, host: string, path: string) =>
  Effect.callback<{ readonly status: number; readonly text: string }>((resume) => {
    const server = new URL(origin);
    let text = "";
    const sent = httpRequest(
      { host: server.hostname, port: server.port, path, method: "GET", headers: { host } },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
        });
        response.on("end", () =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, text })),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.die(error)));
    sent.end();
  });

layer(HostedLive, { excludeTestServices: true })("Self-host app address readiness", (it) => {
  it.effect(scenarios.selfHostAppsAddressReady.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `No page ${randomUUID().slice(0, 8)}`,
          files: methodsApp("no-page"),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(
          Schema.Struct({ id: Schema.String, slug: Schema.String, address: Address }),
          deployed,
        );
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
        );
        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        expect(app.address).toEqual({ url: `http://${host}`, status: "ready" });

        const facts = yield* body(
          Schema.Struct({ format: Schema.String, address: Address }),
          yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/host`),
        );
        expect(facts).toMatchObject({ format: "next", address: app.address });

        const answered = yield* atAddress(target.metadata.origin, host, "/open");
        expect(answered.status, answered.text).toBe(207);

        const today = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Today no page ${randomUUID().slice(0, 8)}`,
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
          api.request(actors.owner, "DELETE", `${prefix}/apps/${todays.id}`).pipe(Effect.ignore),
        );
        expect(Object.keys(today.body as object)).not.toContain("address");
        expect(Object.keys(today.body as object)).not.toContain("settings");
        yield* evidence.json("address-ready.json", {
          newFormat: { deploy: app.address, facts: facts.address, answered: answered.status },
          todaysDeployKeys: Object.keys(today.body as object),
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
