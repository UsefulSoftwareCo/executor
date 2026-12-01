import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { TestLive, withCase } from "../support/case.ts";
import { methodsApp } from "../support/echo-app.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";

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

layer(TestLive, { excludeTestServices: true })("Local app address readiness", (it) => {
  it.effect(scenarios.localAppsAddressReady.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "No page address", files: methodsApp("no-page-address") },
          headers,
        );
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const answer = yield* body(
          Schema.Struct({ app: Schema.Struct({ id: Schema.String }), address: Address }),
          deployed,
        );
        const app = answer.app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const port = new URL(target.metadata.origin).port;
        const host = `${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;
        expect(answer.address).toEqual({ url: `http://${host}`, status: "ready" });

        const detail = yield* body(
          Schema.Struct({ format: Schema.String, address: Address }),
          yield* session.send("GET", `/dashboard/api/apps/${app.id}`, undefined, headers),
        );
        expect(detail).toMatchObject({ format: "next", address: answer.address });

        const answered = yield* atAddress(target.metadata.origin, host, "/open");
        expect(answered.status, answered.text).toBe(207);

        const today = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Today no page address",
            files: [
              {
                path: "index.ts",
                content: `import { defineApp, router } from "apps";\nexport default defineApp({}, async () => ({ tools: router({}) }));\n`,
              },
              appsManifest,
            ],
          },
          headers,
        );
        expect(today.status, JSON.stringify(today.body)).toBe(200);
        const todays = yield* body(
          Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
          today,
        );
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${todays.app.id}`, undefined, headers)
            .pipe(Effect.orDie),
        );
        expect(Object.keys(today.body as object)).not.toContain("address");
        expect(Object.keys(today.body as object)).not.toContain("settings");
        yield* evidence.json("address-ready.json", {
          newFormat: { deploy: answer.address, detail: detail.address, answered: answered.status },
          todaysDeployKeys: Object.keys(today.body as object),
        });
      }),
    ),
  );
});
