import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Target } from "../support/platform.ts";
import { appsManifest } from "../support/apps-release.ts";

const Published = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const LocalLink = Schema.Struct({
  connection: Schema.String,
  url: Schema.String,
});
const Saved = Schema.Struct({ id: Schema.String });
const read = "/account-connect/api/read";

layer(TestLive, { excludeTestServices: true })(
  "Local account connection with new-format apps off",
  (it) => {
    it.effect(scenarios.localAccountConnectOffNoReread.title, (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            browser = yield* Browser,
            target = yield* Target;
          const session = yield* api.session();
          const headers = {
            authorization: `Bearer ${Redacted.value(target.apiKey)}`,
          };
          const send = (method: "POST" | "DELETE", path: string, payload?: unknown) =>
            session.send(method, path, payload, headers);
          const deployed = yield* send("POST", "/v1/apps/deploy", {
            owner: "local",
            name: `Connect off ${randomUUID().slice(0, 8)}`,
            files: [
              {
                path: "index.ts",
                content: `
import { defineApp, defineProvider, object, router, secrets, string } from "apps";
const service = defineProvider({ name: "Connect off fixture", auth: {
  key: secrets({ label: "API key", fields: object({ token: string() }) })
} });
export default defineApp({ user: { accounts: { service } } }, async () => ({ tools: router({}) }));
`,
              },
              appsManifest,
            ],
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Published, deployed);
          const accounts: string[] = [];
          yield* Effect.addFinalizer(() =>
            Effect.forEach(
              [...accounts.map((id) => `/v1/accounts/${id}`), `/v1/apps/${app.id}`],
              (path) => send("DELETE", path),
            ).pipe(Effect.orDie),
          );
          const issued = yield* send("POST", "/account-connect/api/requests", {
            owner: "local",
            target: { app: app.id, requirement: "service" },
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const link = yield* body(LocalLink, issued);

          const reads: Array<"before" | "after"> = [];
          let saved = false;
          yield* browser.use("Record each read of the connection the page makes", (page) => {
            page.on("request", (request) => {
              if (request.method() === "POST" && new URL(request.url()).pathname === read)
                reads.push(saved ? "after" : "before");
            });
            return Promise.resolve();
          });
          yield* browser.use("Open the connection link", (page) =>
            page.goto(link.url).then(() => page.getByLabel("Token", { exact: true }).waitFor()),
          );
          const response = yield* browser.use("Paste a key and save it", (page) =>
            page
              .getByLabel("Token", { exact: true })
              .fill(`synthetic-connect-off-${randomUUID()}`)
              .then(() =>
                Promise.all([
                  page.waitForResponse(
                    (answer) =>
                      answer.request().method() === "POST" &&
                      new URL(answer.url()).pathname === "/account-connect/api/submit",
                  ),
                  page
                    .getByRole("button", {
                      name: "Connect account",
                      exact: true,
                    })
                    .click(),
                ]),
              )
              .then(([answer]) => {
                saved = true;
                return answer.json() as Promise<unknown>;
              }),
          );
          accounts.push((yield* Schema.decodeUnknownEffect(Saved)(response)).id);
          yield* browser.use("The page says the account is connected", (page) =>
            page
              .getByRole("heading", { name: "Account connected" })
              .waitFor()
              .then(() => page.waitForLoadState("networkidle")),
          );
          expect(
            reads,
            "the page reads the connection once to show the form and not again after the save",
          ).toEqual(["before"]);
        }),
      ),
    );
  },
);
