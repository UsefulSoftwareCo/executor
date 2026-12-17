import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./account-shown-fields.verifies.ts";

const deploymentsApp = `import { boolean, defineApp, defineProvider, number, object, plain, raw, record, router, secrets, string } from "apps";

const deployment = defineProvider({
  name: "Deployment service",
  auth: {
    deployKey: secrets({
      label: "Deploy key",
      fields: object({
        url: plain(string({ title: "Deployment URL" })),
        key: string({ title: "Deploy key" }),
        signing: raw(string({ title: "Signing secret" })),
        pin: raw(number({ title: "PIN" })),
        port: number({ title: "Port" }),
        preview: boolean({ title: "Preview" }),
        extra: record(string()),
      }),
    }),
  },
});

export default defineApp({ user: { accounts: { deployment } } }, { tools: router({}) });
`;

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Release = Schema.Struct({ version: Schema.String });
const Connected = Schema.Struct({ id: Schema.String });

tests(declarations, {
  "only-values-that-are-not-secret": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const ok = <S extends Schema.Top>(
        what: string,
        request: HttpClientRequest.HttpClientRequest,
        schema: S,
      ) =>
        client.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.scoped,
          Effect.tap(({ status, text }) =>
            status === 200
              ? Effect.void
              : Effect.die(new Error(`${what} answered ${status}: ${text}`)),
          ),
          Effect.flatMap(({ text }) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text),
          ),
          Effect.orDie,
        );
      const { version } = yield* ok(
        "reading the framework release",
        HttpClientRequest.get("/api/framework/release"),
        Release,
      );
      const deployed = yield* ok(
        "deploying Deployments",
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Deployments",
          files: [
            { path: "index.ts", content: deploymentsApp },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "deployments",
                private: true,
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
        Deployed,
      );
      const account = yield* ok(
        "connecting a deployment",
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post(
            `/dashboard/api/apps/${deployed.app.id}/accounts/user/deployment/connections`,
          ),
          {
            method: "deployKey",
            label: "Production",
            fields: {
              url: "https://happy-otter-123.deployments.example.com",
              key: "secret-deploy-key",
              signing: "secret-signing-key",
              pin: 424242,
              port: 443,
              preview: false,
              extra: { note: "secret-in-object" },
            },
          },
        ),
        Connected,
      );
      const detail = yield* ok(
        "reading the account",
        HttpClientRequest.get(`/dashboard/api/accounts/${account.id}`),
        Schema.Struct({ shownFields: Schema.Unknown }),
      );
      expect(detail.shownFields).toEqual({
        url: "https://happy-otter-123.deployments.example.com",
        port: 443,
        preview: false,
      });
      expect(JSON.stringify(detail)).not.toMatch(/secret-|424242/u);
    }),
});
