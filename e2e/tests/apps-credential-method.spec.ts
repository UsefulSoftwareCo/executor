import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { cloudAppsHost, selfHostAppsHost } from "../support/google-apps.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { credentialMethods } from "../support/credential-method-app.ts";

const onHosted = (host: Effect.Success<ReturnType<typeof selfHostAppsHost>>) =>
  Effect.gen(function* () {
    const { actors, linkKey } = yield* selfHostAppsHostSetup;
    yield* credentialMethods(
      host,
      (app) => linkKey(actors.owner, app.id, "viaKey", "credential-method-key"),
      "credential-method-key",
    );
  });

layer(HostedLive, { excludeTestServices: true })("Credential method", (it) => {
  it.effect(scenarios.selfHostAppsCredentialMethod.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        yield* onHosted(yield* selfHostAppsHost("self-host-apps-credential-method"));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(
    scenarios.cloudAppsCredentialMethod.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          yield* onHosted(yield* cloudAppsHost("cloud-apps-credential-method"));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
