import { expect } from "@effect/vitest";
import { mintOAuthClient } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { clients, clientsHosted, oauth, oauthHosted } from "../src/journeys/api-connect.ts";
import { answers, decoded } from "./support/api-apps.ts";
import { connectionStatus, oneTimeLink, readConnection } from "./support/api-accounts.ts";
import { approveAtService, nameAccount } from "./support/oauth.ts";
import { clientShaping, startConnection, vaultIssuer } from "./support/api-oauth.ts";
import { openSignedIn } from "./support/hosted.ts";
import { deployVault } from "./support/hosted-vault.ts";
import { addVault } from "./support/vault.ts";

const signInAddress = {
  redacted: [
    {
      field: "authorizationUrl",
      because: "it carries the sign-in's one-time state and the OAuth client's id",
    },
  ],
};

journey(oauth, ({ api, cli, local, provider, web }) =>
  Effect.gen(function* () {
    const app = yield* addVault(cli, provider);
    const created = yield* api.request(
      "POST",
      `/account-connect/api/apps/${app.id}/accounts/user/vault/connections`,
      { body: {}, ...oneTimeLink },
    );
    yield* answers(created, 200);
    const connection = (yield* decoded(created, Schema.Struct({ connection: Schema.String })))
      .connection;
    const client = yield* mintOAuthClient(provider, `${local.origin}/api/oauth/callback`).pipe(
      Effect.orDie,
    );
    const started = yield* api.request("POST", "/v1/account-connections/oauth/start", {
      body: {
        connection,
        method: "oauth",
        redirectUri: `${local.origin}/api/oauth/callback`,
        client: { clientId: client.client_id ?? "", clientSecret: client.client_secret ?? "" },
      },
      ...signInAddress,
    });
    yield* answers(started, 200);
    const address = /"authorizationUrl":"([^"]+)"/u.exec(started.text)?.[1] ?? "";
    expect(address.startsWith(provider.url)).toBe(true);
    const pending = yield* readConnection(api, connection);
    expect(yield* connectionStatus(pending.body)).toBe("pending");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the sign-in address the API returned", (page) => page.goto(address));
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as admin");
    const returned = yield* web.checkpoint("returned");
    expect(returned).toContain("Vault as admin");
    const done = yield* readConnection(api, connection);
    expect(yield* connectionStatus(done.body)).toBe("completed");
    const accounts = yield* api.request("GET", "/v1/accounts?owner=local");
    yield* answers(accounts, 200);
    expect(accounts.text).toMatch(/"method":"oauth"/u);
  }),
);

const Registered = Schema.Struct({ id: Schema.String });
const Issuers = Schema.Array(Schema.Struct({ issuer: Schema.String, method: Schema.String }));

journey(clients, ({ api, cli, local, provider, web }) =>
  Effect.gen(function* () {
    const app = yield* addVault(cli, provider);
    const read = yield* api.request("GET", `/v1/apps/${app.id}`);
    const vault = /"provider":"(prv_[0-9a-f]+)"/u.exec(read.text)?.[1] ?? "missing";
    const issuers = yield* api.request("GET", `/v1/oauth-client-issuers?provider=${vault}`);
    yield* answers(issuers, 200);
    const issuer = (yield* decoded(issuers, Issuers))[0]?.issuer ?? "missing";
    expect(issuer.startsWith(provider.url)).toBe(true);
    const minted = yield* mintOAuthClient(provider, `${local.origin}/api/oauth/callback`).pipe(
      Effect.orDie,
    );
    const registered = yield* api.request("POST", "/v1/oauth-clients", {
      body: { owner: "local", issuer, clientId: "placeholder-client" },
    });
    yield* answers(registered, 200);
    const id = (yield* decoded(registered, Registered)).id;
    const listed = yield* api.request("GET", "/v1/oauth-clients?owner=local");
    yield* answers(listed, 200);
    expect(listed.text).toContain(id);
    const updated = yield* api.request("PATCH", `/v1/oauth-clients/${id}`, {
      body: {
        owner: "local",
        clientId: minted.client_id ?? "",
        clientSecret: minted.client_secret ?? "",
      },
    });
    yield* answers(updated, 200);
    expect(updated.body).toMatchObject({ hasSecret: true });
    const created = yield* api.request(
      "POST",
      `/account-connect/api/apps/${app.id}/accounts/user/vault/connections`,
      { body: {}, ...oneTimeLink },
    );
    const connection = (yield* decoded(created, Schema.Struct({ connection: Schema.String })))
      .connection;
    const started = yield* api.request("POST", "/v1/account-connections/oauth/start", {
      body: {
        connection,
        method: "oauth",
        redirectUri: `${local.origin}/api/oauth/callback`,
        client: { id },
      },
      ...signInAddress,
    });
    yield* answers(started, 200);
    const address = /"authorizationUrl":"([^"]+)"/u.exec(started.text)?.[1] ?? "";
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the sign-in address the API returned", (page) => page.goto(address));
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as admin");
    const returned = yield* web.checkpoint("returned");
    expect(returned).toContain("Vault as admin");
    const done = yield* readConnection(api, connection);
    expect(yield* connectionStatus(done.body)).toBe("completed");
    const removed = yield* api.request("DELETE", `/v1/oauth-clients/${id}?owner=local`);
    yield* answers(removed, 200);
    const after = yield* api.request("GET", "/v1/oauth-clients?owner=local");
    expect(after.text).not.toContain(id);
  }),
);

const signInThere = (
  web: Parameters<typeof approveAtService>[0],
  person: Parameters<typeof openSignedIn>[1],
  app: string,
  address: string,
) =>
  Effect.gen(function* () {
    yield* openSignedIn(
      web,
      person,
      `/org/${person.organization?.slug ?? ""}/apps/${app}?view=accounts`,
    );
    yield* web.act("open the sign-in address the API returned", (page) => page.goto(address));
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as admin");
  });

for (const declaration of [oauthHosted.cloud, oauthHosted.selfHost])
  journey(declaration, ({ api, hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const connection = yield* startConnection(api, app.id);
      const client = yield* mintOAuthClient(provider, connection.redirectUri).pipe(Effect.orDie);
      const started = yield* api.request(
        "POST",
        `${api.base}/connections/${connection.id}/oauth/start`,
        {
          body: {
            method: "oauth",
            client: { clientId: client.client_id ?? "", clientSecret: client.client_secret ?? "" },
          },
          ...signInAddress,
        },
      );
      yield* answers(started, 200);
      const address = /"authorizationUrl":"([^"]+)"/u.exec(started.text)?.[1] ?? "";
      expect(address.startsWith(provider.url)).toBe(true);
      const pending = yield* readConnection(api, connection.id);
      expect(yield* connectionStatus(pending.body)).toBe("pending");
      yield* signInThere(web, hosted, app.id, address);
      const returned = yield* web.checkpoint("returned");
      expect(returned).toContain("Vault as admin");
      const done = yield* readConnection(api, connection.id);
      expect(yield* connectionStatus(done.body)).toBe("completed");
      const linked = yield* api.request("GET", `${api.base}/apps/${app.id}/accounts/user`);
      yield* answers(linked, 200);
      expect(linked.text).toContain("Vault as admin");
    }),
  );

const HostedRegistered = Schema.Struct({
  client: Schema.Struct({ id: Schema.String }),
  access: Schema.Struct({ revision: Schema.String }),
});

for (const declaration of [clientsHosted.cloud, clientsHosted.selfHost])
  journey(declaration, ({ api, hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const issuer = yield* vaultIssuer(api);
      expect(issuer).not.toBe("missing");
      const registered = yield* api.request("POST", `${api.base}/oauth-clients`, {
        body: { issuer, clientId: "placeholder-client" },
        ...clientShaping,
      });
      yield* answers(registered, 200);
      const made = yield* decoded(registered, HostedRegistered);
      const id = made.client.id;
      const listed = yield* api.request("GET", `${api.base}/oauth-clients`, clientShaping);
      yield* answers(listed, 200);
      expect(listed.text).toContain(id);
      const connection = yield* startConnection(api, app.id);
      const minted = yield* mintOAuthClient(provider, connection.redirectUri).pipe(Effect.orDie);
      const updated = yield* api.request("PATCH", `${api.base}/oauth-clients/${id}`, {
        body: {
          clientId: minted.client_id ?? "",
          clientSecret: minted.client_secret ?? "",
          revision: made.access.revision,
        },
        ...clientShaping,
      });
      yield* answers(updated, 200);
      const started = yield* api.request(
        "POST",
        `${api.base}/connections/${connection.id}/oauth/start`,
        { body: { method: "oauth", client: { id } }, ...signInAddress },
      );
      yield* answers(started, 200);
      const address = /"authorizationUrl":"([^"]+)"/u.exec(started.text)?.[1] ?? "";
      yield* signInThere(web, hosted, app.id, address);
      const returned = yield* web.checkpoint("returned");
      expect(returned).toContain("Vault as admin");
      const done = yield* readConnection(api, connection.id);
      expect(yield* connectionStatus(done.body)).toBe("completed");
      const removed = yield* api.request("DELETE", `${api.base}/oauth-clients/${id}`);
      yield* answers(removed, 200);
      const after = yield* api.request("GET", `${api.base}/oauth-clients`, clientShaping);
      expect(after.text).not.toContain(id);
    }),
  );
