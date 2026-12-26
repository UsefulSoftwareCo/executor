import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./browser-profile.verifies.ts";

const source = `
import { array, defineApp, defineProvider, header, object, query, router, secrets, string } from "apps";
import { managedBrowserSession } from "apps/browser";
const site = managedBrowserSession({ url: "https://example.com/" });
const desk = defineProvider({
  name: "Desk",
  hosts: ["desk.invalid"],
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }), request: ({ token }) => [header("Authorization", token)] }) },
});
const profiles = query({ input: object({}), output: array(string()) }, async (ctx) => ctx.app.accounts.browser.map(({ id }) => id));
export default defineApp(
  { app: { accounts: { browser: site.provider.many(), desks: desk.many() } } },
  { tools: router({ profiles }) },
);
`;
const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

tests(declarations, {
  "agents-create-empty-profiles": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const send = (request: Request.HttpClientRequest, using = client) =>
        using.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.scoped,
        );
      const { version } = yield* decode(
        Schema.Struct({ version: Schema.String }),
        (yield* send(Request.get("/api/framework/release"))).text,
      );
      const deployed = yield* send(
        Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Site",
          files: [
            { path: "index.ts", content: source },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "site",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
      );
      expect(deployed.status, deployed.text).toBe(200);
      const { app } = yield* decode(
        Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
        deployed.text,
      );
      const create = (requirement: string, body: object, using = client) =>
        send(
          Request.bodyJsonUnsafe(
            Request.post(
              `/account-connect/api/apps/${app.id}/accounts/app/${requirement}/browser-profiles`,
            ),
            body,
          ),
          using,
        );

      const created = yield* create("browser", { label: "Public" });
      expect(created.status, created.text).toBe(200);
      const profile = yield* decode(
        Schema.Struct({ id: Schema.String, label: Schema.String }),
        created.text,
      );
      expect(profile.label).toBe("Public");
      expect(created.text).not.toContain('token":');

      for (const [requirement, reason] of [
        ["desks", "browser"],
        ["missing", "requirement"],
      ] as const) {
        const refused = yield* create(requirement, {});
        expect(refused.status, refused.text).toBe(422);
        expect(refused.text).toContain(`"reason":"${reason}"`);
      }
      const stranger = yield* host.http({ credential: "none" });
      expect((yield* create("browser", {}, stranger)).status).toBe(401);

      const links = yield* send(Request.get(`/dashboard/api/apps/${app.id}/accounts/app`));
      expect(
        yield* decode(
          Schema.Array(
            Schema.Struct({
              requirement: Schema.String,
              account: Schema.Struct({ id: Schema.String }),
            }),
          ),
          links.text,
        ),
      ).toEqual([{ requirement: "browser", account: { id: profile.id } }]);
    }),
});
