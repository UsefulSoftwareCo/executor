import { expect } from "@effect/vitest";
import { Effect, Schema, type Scope } from "effect";
import { randomUUID } from "node:crypto";
import { googleEmulator, type GoogleEmulator } from "./google-emulator.ts";
import type { App, AppsHost } from "./google-apps.ts";
import { body } from "./api.ts";

export const credentialMethodApp = (emulator: GoogleEmulator) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "credential-method",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Gmail as RealGmail } from "apps/providers/google"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const { discover: _discover, ...realOAuth } = RealGmail.description.auth["oauth"]!
const key = Provider.apiKey({ name: "Two-method service", label: "API key" }).description.auth["key"]!
const Service = Provider.make({
  name: "Two-method service",
  auth: {
    oauth: {
      ...realOAuth,
      issuer: ${JSON.stringify(emulator.base)},
      authorizationUrl: ${JSON.stringify(`${emulator.base}/o/oauth2/v2/auth`)},
      tokenUrl: ${JSON.stringify(`${emulator.base}/oauth2/token`)},
      revocationUrl: ${JSON.stringify(`${emulator.base}/oauth2/revoke`)},
      tokenEndpointAuthMethod: "client_secret_post"
    },
    key
  },
  hosts: [${JSON.stringify(emulator.host)}]
})
export const accounts = Accounts.declare({ user: { viaOAuth: Service, viaKey: Service } })

const Method = Schema.Struct({ ok: Schema.Boolean, method: Schema.optionalKey(Schema.String), label: Schema.optionalKey(Schema.String), error: Schema.optionalKey(Schema.String) })
const MethodTool = Tool.make("method", {
  parameters: Schema.Struct({ name: Schema.Literals(["viaOAuth", "viaKey"]) }),
  success: Method
}).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(MethodTool)
const ToolsLive = Tools.toLayer(Effect.succeed({
  method: ({ name }) =>
    Effect.flatMap(accounts.user[name].mine, (account) => account.credential).pipe(
      Effect.map((credential) => ({ ok: true, method: credential.method, label: credential.label })),
      Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) }))
    )
}))

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "credential-method",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

export const app = Layer.mergeAll(Mcp)
`,
  },
];

const Method = Schema.Struct({
  ok: Schema.Boolean,
  method: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});
const Uses = Schema.Struct({
  uses: Schema.Array(Schema.Struct({ app: Schema.String, uses: Schema.Number })),
});

export const credentialMethods = (
  host: AppsHost,
  linkKey: (app: App) => Effect.Effect<string, unknown, Scope.Scope>,
  keyLabel: string,
) =>
  Effect.gen(function* () {
    const emulator = yield* googleEmulator({
      name: `credential-method-${randomUUID().slice(0, 8)}`,
      redirectUri: yield* host.oauthCallback,
    });
    const person = {
      email: `method-${randomUUID().slice(0, 8)}@example.com`,
      name: "Ada Lovelace",
    };
    yield* emulator.addUser(person);
    const oauthClient = yield* host.saveOAuthClient(emulator);
    const app = yield* host.deploy("Deploy the two-method app", {
      name: `Credential method ${randomUUID().slice(0, 8)}`,
      files: credentialMethodApp(emulator),
    });
    yield* Effect.addFinalizer(() => host.removeApp(app).pipe(Effect.orDie));
    const signedIn = yield* host.link(emulator, {
      app: app.id,
      oauthClient,
      email: person.email,
      requirement: "viaOAuth",
      scope: "user",
      label: "Signed in",
    });
    yield* linkKey(app);
    const tokenCalls = (account: string) =>
      Effect.flatMap(
        host.send("GET", `/dashboard/api/apps-host/accounts/${account}/uses`),
        (response) => body(Uses, response),
      ).pipe(
        Effect.map((read) =>
          read.uses.filter((use) => use.app === app.id).reduce((total, use) => total + use.uses, 0),
        ),
      );
    const before = yield* tokenCalls(signedIn);
    const viaOAuth = yield* host.succeeded(Method)(
      "The account linked by signing in says its method",
      app.slug,
      "method",
      { name: "viaOAuth" },
    );
    const viaKey = yield* host.succeeded(Method)(
      "The account linked by a pasted key says its method",
      app.slug,
      "method",
      { name: "viaKey" },
    );
    expect(
      (yield* tokenCalls(signedIn)) - before,
      "reading the caller's credential.method and credential.label in one request asked the host once",
    ).toBe(1);
    expect(viaOAuth, "the account linked by OAuth reports oauth and the name it was given").toEqual(
      {
        ok: true,
        method: "oauth",
        label: "Signed in",
      },
    );
    expect(
      viaKey,
      "the account linked by a pasted key reports key and the name it was given",
    ).toEqual({
      ok: true,
      method: "key",
      label: keyLabel,
    });
  });
