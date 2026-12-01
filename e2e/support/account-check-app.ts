import { Schema } from "effect";

export const accountCheckApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const seen = new Set<string>()

const Revoked = Provider.apiKey({
  name: "Revoking service",
  label: "API key",
  hosts: ["api.example.com"],
  check: (account) =>
    Effect.flatMap(account.credential, (credential) => {
      const token = Redacted.value(credential.token)
      if (!seen.has(token)) {
        seen.add(token)
        return Effect.succeed({ displayName: "Revoking member" })
      }
      return Provider.fail("unauthorized", "The service says " + token + " is revoked.")
    })
})

const Slow = Provider.apiKey({
  name: "Slow service",
  label: "API key",
  hosts: ["api.example.com"],
  check: () => Effect.sleep("15 seconds").pipe(Effect.as({ displayName: "never" }))
})

export const accounts = Accounts.declare({ user: { key: Revoked, slow: Slow } })

const Noop = Tool.make("noop", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Noop)
const ToolsLive = Tools.toLayer({ noop: () => Effect.succeed("ok") })

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: ${JSON.stringify(name)},
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

export const revokedMessage = "The service says [credential] is revoked.";
export const timedOutMessage = "The check did not finish within 10 s.";

export const CheckAnswer = Schema.Struct({
  status: Schema.String,
  kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
  message: Schema.NullOr(Schema.String),
});

export const AccountsPage = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      provider: Schema.Struct({ checked: Schema.Boolean }),
      links: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          needsReconnection: Schema.Boolean,
          check: Schema.NullOr(
            Schema.Struct({
              status: Schema.String,
              kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
              message: Schema.NullOr(Schema.String),
            }),
          ),
        }),
      ),
    }),
  ),
});

export const accountCheckAtLinkApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Keyed = Provider.apiKey({
  name: "Keyed service",
  label: "API key",
  hosts: ["api.example.com"],
  check: (account) =>
    Effect.flatMap(account.credential, (credential) => {
      const token = Redacted.value(credential.token)
      if (token.startsWith("bad-"))
        return Provider.fail("unauthorized", "The service says " + token + " is revoked.")
      if (token.startsWith("limited-"))
        return Provider.fail("rate_limited", "Try again in a minute.")
      if (token.startsWith("slow-"))
        return Effect.sleep("15 seconds").pipe(Effect.as({ displayName: "never" }))
      return Effect.succeed({ externalId: "keyed-" + token.slice(-6), displayName: "Keyed member" })
    })
})

export const accounts = Accounts.declare({ user: { key: Keyed, form: Keyed } })

const Noop = Tool.make("noop", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Noop)
const ToolsLive = Tools.toLayer({ noop: () => Effect.succeed("ok") })

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: ${JSON.stringify(name)},
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

export const limitedMessage = "Try again in a minute.";

export const CheckRefusal = Schema.Struct({
  _tag: Schema.Literal("AccountCheckRefused"),
  kind: Schema.String,
  message: Schema.String,
});

export const oauthCheckRefusedApp = (
  name: string,
  emulator: { readonly base: string; readonly host: string },
) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Gmail as RealGmail } from "apps/providers/google"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Mail = Provider.make({
  name: RealGmail.description.name,
  auth: { oauth: { ...RealGmail.description.auth["oauth"]!, discover: ${JSON.stringify(emulator.base)} } },
  hosts: [${JSON.stringify(emulator.host)}],
  check: (account) =>
    Effect.flatMap(account.accessToken, (token) =>
      Provider.fail("unauthorized", "The service says " + Redacted.value(token) + " is revoked."),
    ),
})

export const accounts = Accounts.declare({ user: { mail: Mail } })

const Noop = Tool.make("noop", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Noop)
const ToolsLive = Tools.toLayer({ noop: () => Effect.succeed("ok") })

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: ${JSON.stringify(name)},
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];
