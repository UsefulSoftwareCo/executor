import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { googleEmulator } from "../support/google-emulator.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { AccountsPage, oauthCheckRefusedApp } from "../support/account-check-app.ts";

const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const SavedClient = Schema.Struct({ client: Schema.Struct({ id: Schema.String }) });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Refusal = Schema.Struct({
  _tag: Schema.Literal("AccountCheckRefused"),
  kind: Schema.String,
  message: Schema.String,
});
const Connection = Schema.Struct({ state: Schema.Struct({ status: Schema.String }) });

layer(HostedLive, { excludeTestServices: true })("Self-host account check at OAuth link", (it) => {
  it.effect(
    scenarios.selfHostAppsAccountCheckOAuthAtLink.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, setAudience, startConnection } =
            yield* selfHostAppsHostSetup;
          const manager = actors.owner;
          const inventory = yield* body(
            Inventory,
            yield* api.request(manager, "GET", `${prefix}/inventory`),
          );
          const emulator = yield* googleEmulator({
            name: `check-oauth-${randomUUID().slice(0, 8)}`,
            redirectUri: inventory.accountSetup.redirectUri,
          });
          const email = `member-${randomUUID().slice(0, 8)}@example.com`;
          yield* emulator.addUser({ email, name: "Checked member" });
          const saved = yield* body(
            SavedClient,
            yield* api.request(manager, "POST", `${prefix}/oauth-clients`, {
              issuer: emulator.base,
              clientId: emulator.client.clientId,
              clientSecret: Redacted.value(emulator.client.clientSecret),
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(
              api.request(manager, "DELETE", `${prefix}/oauth-clients/${saved.client.id}`),
            ),
          );
          const app = yield* deploy(
            manager,
            `Check at OAuth ${randomUUID().slice(0, 8)}`,
            oauthCheckRefusedApp("check-oauth", emulator),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const { connection } = yield* startConnection(actors.member, app.id, "mail");
          const started = yield* body(
            Started,
            yield* api.request(
              actors.member,
              "POST",
              `${prefix}/connections/${connection}/oauth/start`,
              { method: "oauth", client: { id: saved.client.id } },
            ),
          );
          const completed = yield* api.request(
            actors.member,
            "POST",
            `${prefix}/connections/${connection}/oauth/complete`,
            { callbackUrl: yield* emulator.consent(started.authorizationUrl, email) },
          );
          expect(completed.status, JSON.stringify(completed.body)).toBe(422);
          expect(
            yield* body(Refusal, completed),
            "a sign-in the app's check calls unauthorized is refused before the account is saved, with the app's own message, the token replaced",
          ).toEqual({
            _tag: "AccountCheckRefused",
            kind: "unauthorized",
            message: "The service says [credential] is revoked.",
          });
          const read = yield* body(
            AccountsPage,
            yield* api.request(
              actors.member,
              "GET",
              `/dashboard/api/apps-host/apps/${app.id}/accounts`,
            ),
          );
          expect(
            read.accounts.find((account) => account.name === "mail")?.links ?? [],
            "nothing is linked after the refused sign-in",
          ).toEqual([]);
          expect(
            (yield* body(
              Connection,
              yield* api.request(actors.member, "GET", `${prefix}/connections/${connection}`),
            )).state.status,
            "the refused sign-in completed nothing",
          ).not.toBe("completed");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    240_000,
  );
});
