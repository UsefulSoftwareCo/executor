import { expect } from "@effect/vitest";
import { localHostWith, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./account-connect-link-origin.verifies.ts";

const browserOrigin = "https://executor.example";

const vaultApp = `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const vault = defineProvider({
  name: "Vault",
  auth: {
    token: secrets({
      label: "Vault token",
      fields: object({ token: string({ description: "Any token" }) }),
    }),
  },
  health: async () => {},
});

const status = query({ description: "Say the vault app is running", input: object({}) }, async () => ({ running: true }));

export default defineApp({ app: { accounts: { shared: vault } }, user: { accounts: { personal: vault } } }, async () => ({
  tools: router({ status }),
}));
`;

const Release = Schema.Struct({ version: Schema.String });
const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Link = Schema.Struct({ url: Schema.String });

tests(declarations, {
  "link-uses-browser-origin": () =>
    Effect.gen(function* () {
      const host = yield* localHostWith({ browserOrigin });
      const client = yield* host.http();
      const ok = <S extends Schema.Top>(request: HttpClientRequest.HttpClientRequest, schema: S) =>
        client.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.scoped,
          Effect.tap(({ status, text }) =>
            status === 200
              ? Effect.void
              : Effect.die(new Error(`${request.url} answered ${status}: ${text}`)),
          ),
          Effect.flatMap(({ text }) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text),
          ),
          Effect.orDie,
        );
      const { version } = yield* ok(HttpClientRequest.get("/api/framework/release"), Release);
      const deployed = yield* ok(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Vault",
          files: [
            { path: "index.ts", content: vaultApp },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "vault",
                private: true,
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
        Deployed,
      );
      for (const [scope, requirement] of [
        ["app", "shared"],
        ["user", "personal"],
      ]) {
        const link = yield* ok(
          HttpClientRequest.bodyJsonUnsafe(
            HttpClientRequest.post(
              `/account-connect/api/apps/${deployed.app.id}/accounts/${scope}/${requirement}/connections`,
            ),
            {},
          ),
          Link,
        );
        expect(new URL(link.url).origin).toBe(browserOrigin);
        expect(new URL(link.url).pathname).toMatch(/^\/account-connect\/con_/u);
      }
    }),
});
