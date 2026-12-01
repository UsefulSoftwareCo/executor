import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { App, Resource } from "../support/contracts.ts";
import { accountNamePrompt } from "../support/name-account.ts";
import { connectionsPath } from "../support/app-accounts.ts";
import { scenarios } from "../test-plan.ts";
import { appsManifest } from "../support/apps-release.ts";

const returnKey = "executor:connection-return:";

layer(HostedLive, { excludeTestServices: true })(
  "Account link return with new-format apps off",
  (it) => {
    it.effect(scenarios.selfHostAccountLinkReturnOff.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const actors = yield* Actors;
          const api = yield* Api;
          const browser = yield* Browser;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Link return ${randomUUID().slice(0, 8)}`,
            files: [
              {
                path: "index.ts",
                content: `
import { defineApp, defineProvider, object, router, secrets, string } from "apps";
const service = defineProvider({ name: "Link return fixture", auth: {
  key: secrets({ label: "API key", fields: object({ token: string() }) })
} });
export default defineApp({ user: { accounts: { service } } }, async () => ({ tools: router({}) }));
`,
              },
              appsManifest,
            ],
          });
          expect(deployed.status).toBe(200);
          const app = yield* body(App, deployed);
          const accounts: string[] = [];
          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              for (const account of accounts)
                yield* api.request(actors.owner, "DELETE", `${prefix}/accounts/${account}`);
              yield* api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`);
            }).pipe(Effect.orDie),
          );
          const pending = yield* api.request(
            actors.owner,
            "POST",
            connectionsPath(`${prefix}/apps/${app.id}`, "user", "service"),
            {},
          );
          expect(pending.status, JSON.stringify(pending.body)).toBe(200);
          const connection = (yield* body(Resource, pending)).id;

          const requested: string[] = [];
          yield* browser.login(actors.owner);
          yield* browser.use("Record every request the page makes", (page) => {
            page.on("request", (request) => requested.push(new URL(request.url()).pathname));
            return Promise.resolve();
          });
          const token = randomBytes(32).toString("hex");
          yield* browser.use(
            "Open the connection's link with a return token in its fragment",
            (page) =>
              page.goto(
                `/org/${actors.organization.slug}/connections/${connection}#token=${token}`,
              ),
          );
          const connect = yield* browser.use("The connection dialog opens over the app", (page) => {
            const dialog = page.getByRole("dialog", {
              name: "Connect Link return fixture",
              exact: true,
            });
            return dialog.waitFor({ state: "visible" }).then(() => dialog);
          });
          expect(
            yield* browser.use("Read what the page kept for returning to an app", (page) =>
              page.evaluate(
                (prefix) => Object.keys(sessionStorage).filter((key) => key.startsWith(prefix)),
                returnKey,
              ),
            ),
            "a today's-format connection keeps no return token",
          ).toEqual([]);
          yield* browser.use("Enter the synthetic API key", () =>
            connect.getByLabel("Token", { exact: true }).fill("synthetic-link-return-token"),
          );
          const submitted = yield* browser.use("Save the credentials", (page) =>
            Promise.all([
              page.waitForResponse(
                (response) =>
                  response.request().method() === "POST" &&
                  /\/connections\/[^/]+\/submit$/.test(new URL(response.url()).pathname),
              ),
              connect.getByRole("button", { name: "Connect account", exact: true }).click(),
            ]).then(([response]) => response.json() as Promise<unknown>),
          );
          accounts.push((yield* Schema.decodeUnknownEffect(Resource)(submitted)).id);
          const landed = yield* browser.use("Saving lands on the app's accounts", (page) =>
            connect
              .waitFor({ state: "hidden" })
              .then(() => accountNamePrompt(page))
              .then(() => new URL(page.url())),
          );
          expect(landed.pathname).toBe(`/org/${actors.organization.slug}/apps/${app.id}`);
          expect(landed.searchParams.get("view")).toBe("accounts");
          expect(
            requested.filter((path) => path.startsWith("/dashboard/api/apps-host/")),
            "with new-format apps off the page asks nothing of the app host",
          ).toEqual([]);
        }),
      ),
    );
  },
);
