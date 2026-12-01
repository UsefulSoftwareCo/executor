import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { localAppsHost } from "../support/google-apps.ts";
import { McpClient } from "../support/mcp-client.ts";
import { credentialMethods } from "../support/credential-method-app.ts";

const Connection = Schema.Struct({ id: Schema.String });

layer(TestLive, { excludeTestServices: true })("Local credential method", (it) => {
  it.effect(scenarios.localAppsCredentialMethod.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const host = yield* localAppsHost("local-apps-credential-method");
        yield* credentialMethods(
          host,
          (app) =>
            Effect.gen(function* () {
              const connection = yield* body(
                Connection,
                yield* host.send("POST", "/v1/account-connections", {
                  owner: "local",
                  target: { app: app.id, requirement: "viaKey", scope: "user" },
                }),
              );
              const submitted = yield* host.send("POST", "/v1/account-connections/submit", {
                connection: connection.id,
                owner: "local",
                method: "key",
                label: "Pasted",
                fields: { api_key: "credential-method-key" },
              });
              expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
              return (yield* body(Connection, submitted)).id;
            }),
          "Pasted",
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
