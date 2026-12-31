import { AccountForm, CredentialFields } from "./connect-form-server.ts";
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
const signIn = { type: "oauth2", discover: "https://notebook.example", response: {} };

const form = (newFormat: boolean, auth: object, hosts: readonly string[] | undefined) => {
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

const storedField = (showAccess: boolean) => {
  const html = renderToString(
    createElement(CredentialFields, {
      fields: { properties: { key: { type: "string", title: "API key" } } },
      values: {},
      onChange: () => undefined,
      pending: false,
      hosts,
      showAccess,
      store: { name: "Password manager", Picker: () => createElement("output") },
      elsewhere: { key: null },
      onElsewhere: () => undefined,
    }),
  );
  const { document } = new JSDOM(html).window;
  return {
    picker: document.querySelector("output") !== null,
    field: document.querySelector("[data-field-access]")?.getAttribute("aria-label"),
  };
};

tests(declarations, {
  "credential-notes-follow-the-format": property(
    {},
    () =>
      Effect.sync(() => {
        for (const declared of [hosts, [], undefined]) {
          expect(form(true, key, declared)).toEqual({ says: [], field: undefined });
          expect(form(true, signIn, declared).says).toEqual([]);
        }
        expect(storedField(false)).toEqual({ picker: true, field: undefined });
        expect(storedField(true)).toEqual({ picker: true, field: "Hidden from app" });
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
});
