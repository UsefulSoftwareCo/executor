import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Browser } from "../support/browser.ts";
import { Evidence } from "../support/evidence.ts";
import { accountStateApp } from "../support/account-state-app.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const Answer = Schema.Struct({ status: Schema.Number, text: Schema.String });

layer(TestLive, { excludeTestServices: true })("Local app address account states", (it) => {
  it.effect(scenarios.localAppsAddressAccountStates.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          browser = yield* Browser,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const post = (path: string, payload: unknown) =>
          session.send("POST", path, payload, headers);
        const deployed = yield* post("/v1/apps/deploy", {
          owner: "local",
          name: "Account states",
          files: accountStateApp("account-states"),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const port = new URL(target.metadata.origin).port;
        const origin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* post("/auth/pair", undefined),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        yield* browser.use("Sign in at the app's address", (page) =>
          page.goto(`${origin}/plain`).then(() => page.getByText('"ok":false').waitFor()),
        );
        const fromPage = (label: string, method: string, path: string) =>
          browser
            .use(label, (page) =>
              page.evaluate(
                ({ method, path }) =>
                  fetch(path, { method }).then((response) =>
                    response.text().then((text) => ({ status: response.status, text })),
                  ),
                { method, path },
              ),
            )
            .pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Answer)),
              Effect.tap((answer) =>
                evidence.json(
                  `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                  answer,
                ),
              ),
            );

        const unlinked = yield* fromPage("Unlinked, plain route", "GET", "/plain");
        expect(unlinked).toEqual({ status: 401, text: '{"ok":false,"error":"NotLinked"}' });
        expect((yield* fromPage("Unlinked, HttpApi route", "GET", "/api/token")).status).toBe(401);

        const connection = yield* body(
          Connection,
          yield* post("/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "key", scope: "user" },
          }),
        );
        const submitted = yield* post("/v1/account-connections/submit", {
          connection: connection.id,
          owner: "local",
          method: "key",
          label: "Work",
          fields: { api_key: "probe-key-value" },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        expect(yield* fromPage("Linked, plain route", "GET", "/plain")).toEqual({
          status: 200,
          text: '{"ok":true}',
        });
        expect(yield* fromPage("Linked, HttpApi route", "GET", "/api/token")).toEqual({
          status: 200,
          text: '{"ok":true}',
        });

        const rejected = yield* fromPage("The app reports its key rejected", "POST", "/reject");
        expect(rejected.status, rejected.text).toBe(200);
        expect(yield* fromPage("Needs reconnection, plain route", "GET", "/plain")).toEqual({
          status: 401,
          text: '{"ok":false,"error":"NeedsReconnection"}',
        });
        expect(yield* fromPage("Needs reconnection, HttpApi route", "GET", "/api/token")).toEqual({
          status: 401,
          text: '{"_tag":"Unauthorized"}',
        });
        expect(
          yield* fromPage(
            "Needs reconnection, HttpApi route with a union of errors",
            "GET",
            "/api/union-token",
          ),
        ).toEqual({ status: 500, text: '{"_tag":"Unauthorized"}' });
      }),
    ),
  );
});
