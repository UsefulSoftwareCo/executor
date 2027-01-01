import { AccountForm, OAuthFields } from "./own-client-dom.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import {
  OAuthConnectOptions,
  OAuthClientUnavailable,
  OAuthSetupFailed,
  Provider,
} from "@executor-js/sdk";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import declarations from "./own-client-ui.verifies.ts";

type StartFailure = OAuthClientUnavailable | OAuthSetupFailed;

const service = "https://sign-in.example.com";
const declared = { authorizationUrl: `${service}/authorize`, tokenUrl: `${service}/token` };
const discovered = { discover: "https://notebook.example.com/mcp" };
const redirectUri = "https://executor.example.com/api/oauth/callback";
const guide = "Create a web client in the service's console.";

const setup = Schema.decodeUnknownSync(OAuthConnectOptions.members[0])({
  mode: "automatic",
  firstParty: { label: "Executor for Notebook" },
  scopes: ["notes"],
  userScopes: ["profile"],
  ownClient: { scopes: ["notes", "archive"], userScopes: [] },
  grant: "authorization_code",
  issuer: service,
  resource: { value: null, source: "none" },
  clients: [],
});
const provider = (endpoints: object) =>
  Schema.decodeUnknownSync(Provider)({
    id: "prv_notebook",
    definition: {
      name: "Notebook",
      auth: {
        main: { type: "oauth2", scopes: ["notes"], ...endpoints, clientGuide: guide, response: {} },
      },
    },
  });
const { id } = provider(declared);
const unavailable = new OAuthClientUnavailable({ provider: id, method: "main" });
const rejected = new OAuthSetupFailed({ reason: "registration_rejected" });

const Failure = ({ cause }: { readonly cause: Cause.Cause<StartFailure> }) =>
  createElement(
    "p",
    { role: "alert" },
    Option.match(Cause.findErrorOption(cause), {
      onNone: () => "none",
      onSome: ({ _tag }) => _tag,
    }),
  );

const connectForm = (
  endpoints: object,
  answers: ReadonlyArray<StartFailure>,
  options: object = {},
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const left = [...answers];
      const form = createElement(AccountForm<null, StartFailure>, {
        provider: provider(endpoints),
        newFormat: false,
        submitLabel: "Connect account",
        submit: () => Promise.resolve(Exit.succeed(null)),
        onSaved: () => undefined,
        Failure,
        oauth: ({ access: _access, method: _method, ...fields }) =>
          createElement(OAuthFields<null, StartFailure>, {
            ...fields,
            providerName: "Notebook",
            redirectUri,
            setup,
            ...options,
            Failure,
            requiresClient: () => true,
            onAuthorized: () => "done" as const,
            start: () => {
              const answer = left.shift();
              return Promise.resolve(answer === undefined ? Exit.succeed(null) : Exit.fail(answer));
            },
          }),
      });
      await act(async () => root.render(form));
      const field = (label: string) =>
        [...container.querySelectorAll("label")]
          .find((candidate) => candidate.textContent?.startsWith(label))
          ?.querySelector("input");
      return {
        connect: () =>
          act(async () => {
            const button = [...container.querySelectorAll("button")].find(
              ({ textContent }) =>
                textContent === "Connect Notebook" || textContent === "Reconnect Notebook",
            );
            button?.focus();
            button?.click();
          }),
        choose: (client: string) =>
          act(async () => {
            container
              .querySelector('[aria-label="OAuth client"]')
              ?.dispatchEvent(
                new window.KeyboardEvent("keydown", { key: client.charAt(0), bubbles: true }),
              );
          }),
        enter: (label: string, value: string) =>
          act(async () => {
            const input = field(label);
            if (input === undefined || input === null) throw new Error(`no field ${label}`);
            input.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
              input,
              value,
            );
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
          }),
        shown: () => {
          const notice = container.querySelector('[role="note"]');
          const named = (attribute: string) =>
            document.getElementById(notice?.getAttribute(attribute) ?? "")?.textContent;
          return {
            title: named("aria-labelledby"),
            text: named("aria-describedby"),
            error: container.querySelector('[role="alert"]')?.textContent,
            asks: field("Client ID") instanceof HTMLInputElement,
          };
        },
        permissions: () =>
          [...container.querySelectorAll("details code")].map(({ textContent }) => textContent),
        clientsAboveNotice: () => {
          const notice = container.querySelector('[role="note"]');
          const clients = container.querySelector('[aria-label="OAuth client"]');
          return (
            notice !== null &&
            clients !== null &&
            clients.closest("details") === null &&
            clients.compareDocumentPosition(notice) === Node.DOCUMENT_POSITION_FOLLOWING
          );
        },
        focused: () => document.activeElement === container.querySelector('[role="note"]'),
        typing: (label: string) => document.activeElement === field(label),
        page: () => container.textContent,
        close: async () => {
          await act(async () => root.unmount());
          container.remove();
        },
      };
    }),
    ({ close }) => Effect.promise(close),
  );

const title = "This app needs your own OAuth client";
const words = (from: string, first = "Create one") =>
  `Executor has no sign-in of its own that works with this app, so you need your own OAuth client. ${first} with ${from}, using the redirect URL below, then enter its details.`;

tests(declarations, {
  "a-needed-client-is-a-notice": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [endpoints, from] of [
          [declared, "the service this app signs in with (sign-in.example.com)"],
          [discovered, "the service this app signs in with"],
        ] as const) {
          const form = yield* connectForm(endpoints, [unavailable]);
          expect(form.shown()).toEqual({
            title: undefined,
            text: undefined,
            error: undefined,
            asks: false,
          });
          yield* Effect.promise(form.connect);
          expect(form.shown()).toEqual({ title, text: words(from), error: undefined, asks: true });
          expect(form.focused()).toBe(true);
          expect(form.page()).toContain(redirectUri);
          expect(form.page()).toContain(guide);
        }
      }),
    { runs: 1 },
  ),
  "own-client-permissions-are-shown": property(
    {},
    () =>
      Effect.gen(function* () {
        const form = yield* connectForm(declared, [unavailable]);
        expect(form.permissions()).toEqual(["notes", "profile"]);
        yield* Effect.promise(form.connect);
        expect(form.permissions()).toEqual(["notes", "archive"]);
        expect(form.page()).toContain("2 permissions requested");

        for (const [ownClient, listed] of [
          [{ ...setup.ownClient, current: true }, ["notes", "archive"]],
          [setup.ownClient, ["notes", "profile"]],
        ] as const) {
          const reconnect = yield* connectForm(declared, [], {
            account: { label: "Work" },
            setup: { ...setup, ownClient },
          });
          expect(reconnect.permissions()).toEqual(listed);
        }
      }),
    { runs: 1 },
  ),
  "unknown-permissions-are-not-listed": property(
    {},
    () =>
      Effect.gen(function* () {
        const reconnect = {
          account: { label: "Work" },
          setup: { ...setup, ownClient: { ...setup.ownClient, uncertain: true } },
        };
        const said = "Executor can’t tell in advance which permissions Notebook will ask for.";
        const form = yield* connectForm(declared, [unavailable], reconnect);
        expect(form.permissions()).toEqual([]);
        expect(form.page()).toContain(said);
        expect(form.page()).not.toContain("requested");

        yield* Effect.promise(form.connect);
        expect(form.permissions()).toEqual(["notes", "archive"]);
        expect(form.page()).toContain("2 permissions requested");
        expect(form.page()).not.toContain(said);

        const keeps = yield* connectForm(declared, [], {
          ...reconnect,
          setup: {
            ...setup,
            ownClient: { ...setup.ownClient, current: true, uncertain: true },
          },
        });
        expect(keeps.permissions()).toEqual(["notes", "archive"]);
        yield* Effect.promise(() => keeps.choose("Automatic"));
        expect(keeps.permissions()).toEqual([]);
        expect(keeps.page()).toContain(said);
      }),
    { runs: 1 },
  ),
  "a-saved-client-is-offered-first": property(
    {},
    () =>
      Effect.gen(function* () {
        const saved = {
          id: "oac_saved",
          owner: "organization:one",
          issuer: service,
          clientId: "saved-client",
          source: "manual",
          hasSecret: true,
          createdAt: new Date(0),
        };
        const form = yield* connectForm(declared, [unavailable], {
          account: { label: "Work" },
          setup: { ...setup, clients: [saved] },
        });
        yield* Effect.promise(form.connect);
        expect(form.shown()).toEqual({
          title,
          text: words(
            "the service this app signs in with (sign-in.example.com)",
            "Choose a saved client above, or create a new one",
          ),
          error: undefined,
          asks: true,
        });
        expect(form.clientsAboveNotice()).toBe(true);
        expect(form.focused()).toBe(true);
      }),
    { runs: 1 },
  ),
  "a-refused-client-is-an-error": property(
    {},
    () =>
      Effect.gen(function* () {
        const refused = yield* connectForm(declared, [rejected]);
        yield* Effect.promise(refused.connect);
        expect(refused.shown()).toMatchObject({
          title: undefined,
          error: "OAuthSetupFailed",
          asks: true,
        });
        for (const failure of [rejected, unavailable]) {
          const entered = yield* connectForm(declared, [unavailable, failure]);
          yield* Effect.promise(entered.connect);
          yield* Effect.promise(() => entered.enter("Client ID", "made-up-client"));
          expect(entered.shown().title).toBe(title);
          expect(entered.typing("Client ID")).toBe(true);
          yield* Effect.promise(entered.connect);
          expect(entered.shown()).toMatchObject({
            title: undefined,
            error: failure._tag,
            asks: true,
          });
        }
      }),
    { runs: 1 },
  ),
});
