import { AccountForm } from "./connect-form-server.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Provider } from "@executor-js/sdk";
import { Effect, Exit, Schema } from "effect";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import declarations from "./connect-form-ui.verifies.ts";

const key = {
  type: "secrets",
  label: "API key",
  fields: {
    type: "object",
    required: ["key"],
    properties: { key: { type: "string", title: "API key" } },
  },
};
const nothingSecret = {
  type: "secrets",
  label: "Public access",
  fields: { type: "object", required: [], properties: {} },
};
const signIn = { type: "oauth2", discover: "https://notebook.example", response: {} };
const machine = {
  type: "oauth2",
  grant: "client_credentials",
  tokenUrl: "https://notebook.example/token",
  scopes: [],
  tokenEndpointAuthMethod: "client_secret_post",
  response: {},
};

const form = (
  newFormat: boolean,
  auth: object,
  hosts: readonly string[] | undefined,
  reconnects = false,
) => {
  const provider = Schema.decodeUnknownSync(Provider)({
    id: "prv_notebook",
    definition: {
      name: "Notebook",
      auth: { main: auth },
      ...(hosts === undefined ? {} : { hosts }),
    },
  });
  const html = renderToString(
    createElement(AccountForm<null, never>, {
      provider,
      newFormat,
      ...(reconnects ? { account: { method: "main" } } : {}),
      submitLabel: "Connect account",
      submit: () => Promise.resolve(Exit.succeed(null)),
      onSaved: () => undefined,
      oauth: ({ access }) => access,
      Failure: () => null,
    }),
  );
  const { document } = new JSDOM(html).window;
  return {
    says: [...document.querySelectorAll("[data-credential-access]")].map((line) =>
      line.textContent?.trim(),
    ),
    field: document.querySelector("[data-field-access]")?.getAttribute("aria-label"),
  };
};

const hosts = ["api.notebook.example"];
const reads = {
  key: "The app can read these values and send them anywhere.",
  signIn: "The app can read your Notebook sign-in and send it anywhere.",
};
const listed = (hosts: string) => ` It lists ${hosts} for this connection.`;

tests(declarations, {
  "credential-notes-follow-the-format": property(
    {},
    () =>
      Effect.sync(() => {
        for (const declared of [hosts, [], undefined]) {
          const names = declared === hosts ? listed("api.notebook.example") : "";
          expect(form(true, key, declared)).toEqual({
            says: [reads.key + names],
            field: undefined,
          });
          expect(form(true, signIn, declared).says).toEqual([reads.signIn + names]);
        }
        expect(form(false, key, hosts)).toEqual({
          says: [
            "Hidden values are only sent to api.notebook.example. The app and your agent get a placeholder.",
          ],
          field: "Hidden from app",
        });
        expect(form(false, signIn, hosts).says).toEqual([
          "Your Notebook sign-in is only sent to api.notebook.example.",
        ]);
        expect(form(false, key, undefined)).toEqual({
          says: [
            "The app can read these values and send them anywhere. You can ask your agent to limit where they are sent.",
          ],
          field: "Readable by app",
        });
        expect(form(false, signIn, undefined).says).toEqual([
          "The app can read your Notebook sign-in and send it anywhere. You can ask your agent to limit where it is sent.",
        ]);
      }),
    { runs: 1 },
  ),
  "new-format-lists-hosts": property(
    {},
    () =>
      Effect.sync(() => {
        for (const [declared, named] of [
          [["api.notebook.example"], "api.notebook.example"],
          [
            ["api.notebook.example", "files.pages.example"],
            "api.notebook.example and files.pages.example",
          ],
          [["*.notebook.example"], "*.notebook.example (any host directly under notebook.example)"],
          [["notebook.example:8443"], "notebook.example:8443"],
        ] as const) {
          expect(form(true, key, declared).says).toEqual([reads.key + listed(named)]);
          expect(form(true, signIn, declared).says).toEqual([reads.signIn + listed(named)]);
        }
        expect(form(true, nothingSecret, hosts).says).toEqual([]);
      }),
    { runs: 1 },
  ),
  "new-format-machine-credential": property(
    {},
    () =>
      Effect.sync(() => {
        for (const reconnects of [false, true]) {
          for (const declared of [hosts, [], undefined])
            expect(form(true, machine, declared, reconnects).says).toEqual([]);
          expect(form(true, signIn, hosts, reconnects).says).toEqual([
            reads.signIn + listed("api.notebook.example"),
          ]);
        }
        expect(form(false, machine, hosts).says).toEqual([
          "Your Notebook sign-in is only sent to api.notebook.example.",
        ]);
      }),
    { runs: 1 },
  ),
});
