import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { createAppHandler, hostContext } from "../src/host.ts";
import {
  decodeJson,
  defineApp,
  defineProvider,
  object,
  query,
  router,
  secrets,
  string,
} from "../src/index.ts";
import { liveOpenapiRouter } from "../src/openapi.ts";
import { AccountId, DeclaredProvider } from "../src/contracts/host.ts";
import { skillCache } from "./skill-cache.ts";
import declarations from "./openapi-refusals.verifies.ts";

const origin = "https://api.example.com";
const document = {
  openapi: "3.1.0",
  info: { title: "Billing", version: "1" },
  servers: [{ url: origin }],
  security: [{ basic: [] }],
  components: { securitySchemes: { basic: { type: "http", scheme: "basic" } } },
  paths: {
    "/attach": { post: { operationId: "attach", responses: { "200": { description: "Done" } } } },
  },
};
const provider = defineProvider({
  name: "Billing",
  hosts: ["api.example.com"],
  auth: { login: secrets({ label: "Login", fields: object({ user: string(), pass: string() }) }) },
});

const decodeRequirements = Schema.decodeUnknownSync(
  Schema.Struct({
    value: Schema.Struct({
      accounts: Schema.Struct({
        user: Schema.Struct({ billing: Schema.Struct({ definition: DeclaredProvider }) }),
      }),
    }),
  }),
);
const decodeRefusal = Schema.decodeUnknownSync(
  Schema.Struct({
    error: Schema.Struct({
      _tag: Schema.String,
      reason: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
      upstream: Schema.optionalKey(Schema.Json),
    }),
  }),
);

const refused = (
  response: () => Response,
  pass = "unused-password",
  tool: "api.attach.postAttach" | "own" = "api.attach.postAttach",
) =>
  Effect.gen(function* () {
    const store = yield* skillCache;
    const sent: string[] = [];
    const readable: string[] = [];
    const handler = createAppHandler(
      defineApp({ user: { accounts: { billing: provider } } }, async ({ user, signal }) => ({
        tools: router({
          own: query({ input: object({}) }, async () => {
            const answer = response();
            try {
              return await decodeJson(answer, object({}));
            } catch (error) {
              readable.push(await answer.text());
              throw error;
            }
          }),
          api: liveOpenapiRouter({
            source: { document },
            allowedOrigin: origin,
            methods: {
              login: [
                { scheme: "basic", field: "user", part: "username", prefix: "" },
                { scheme: "basic", field: "pass", part: "password", prefix: "" },
              ],
            },
            securitySchemes: { basic: { type: "http", scheme: "basic" } },
            oauth: [],
            signal,
            account: user?.accounts.billing,
            cache: store(),
            fetch: async (input, init) => {
              sent.push(new Request(input, init).headers.get("authorization") ?? "");
              return response();
            },
          }),
        }),
      })),
    );
    const ask = async (command: unknown, accounts: Parameters<typeof hostContext>[0]) => {
      const request = new Request("https://app.invalid", {
        method: "POST",
        body: JSON.stringify(command),
      });
      return (await handler(request, hostContext(accounts))).json();
    };
    const body = yield* Effect.promise(async () => {
      const requirements = decodeRequirements(
        await ask({ operation: "requirements" }, { app: {}, user: {} }),
      );
      const account = {
        id: AccountId.make("acc_1"),
        provider: requirements.value.accounts.user.billing.definition,
        method: "login",
        fields: { user: "billing-user", pass },
      };
      return decodeRefusal(
        await ask({ operation: "call", tool, input: {} }, { app: {}, user: { billing: account } }),
      );
    });
    return { error: body.error, message: body.error.message ?? "", sent, readable };
  });

const word = Schema.String.check(Schema.isPattern(/^[a-z]{8,24}$/u));
const secret = Schema.String.check(Schema.isPattern(/^[A-Z0-9"/+]{8,40}$/u));
const unmatched = "matches no error with a message in the API's OpenAPI document.";

tests(declarations, {
  "stated-message-only": property(
    { said: word, code: word, status: Schema.Literals([400, 402, 404, 409, 422]) },
    ({ said, code, status }) =>
      Effect.gen(function* () {
        const other = "private-detail";
        const json = (body: unknown) => () => Response.json(body, { status });
        const quoted = `It stated: "${said}"`;
        for (const [body, expected] of [
          [{ message: said, code, env: other }, `${quoted} (code: "${code}").`],
          [{ error: { message: said, type: code, param: other } }, `${quoted} (code: "${code}").`],
          [{ error: { message: said, code: 7 }, trace: other }, `${quoted} (code: 7).`],
          [{ error: code, error_description: said, x: other }, `${quoted} (code: "${code}").`],
          [{ type: `https://${other}`, title: other, detail: said }, `${quoted}.`],
          [{ error: said, debug: other }, `${quoted}.`],
        ] as const) {
          const { message } = yield* refused(json(body));
          expect(message).toContain(`HTTP ${status}`);
          expect(message.endsWith(`${unmatched} ${expected}`)).toBe(true);
          expect(message).not.toContain("private-");
        }
        const large = JSON.stringify({ message: said, pad: "x".repeat(65_536) });
        for (const response of [
          json({ reason: said }),
          json({ message: { nested: said } }),
          json({ message: " " }),
          json([said]),
          () =>
            new Response(`<p>${said}</p>`, { status, headers: { "content-type": "text/html" } }),
          () =>
            new Response(`{"message":"${said}`, {
              status,
              headers: { "content-type": "application/json" },
            }),
          () => new Response(large, { status, headers: { "content-type": "application/json" } }),
        ]) {
          const { message } = yield* refused(response);
          expect(message.endsWith(unmatched)).toBe(true);
          expect(message).not.toContain(said);
        }
      }),
    { runs: 15 },
  ),
  "secrets-replaced": property(
    { pass: secret, cut: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })) },
    ({ pass, cut }) =>
      Effect.gen(function* () {
        const state = (text: string) => () => Response.json({ message: text }, { status: 400 });
        const { sent } = yield* refused(state("no"), pass);
        const basic = sent[0]?.replace("Basic ", "") ?? "";
        expect(atob(basic)).toBe(`billing-user:${pass}`);
        for (const spelling of [
          pass,
          JSON.stringify(pass).slice(1, -1),
          encodeURIComponent(pass),
          basic,
        ]) {
          const whole = yield* refused(state(`Bad key ${spelling} given`), pass);
          expect(whole.message).toContain('It stated: "Bad key [redacted] given".');
          const cutting = yield* refused(state("x".repeat(1024 - cut) + spelling), pass);
          const shown = cutting.message.slice(cutting.message.indexOf("It stated"));
          expect(shown).not.toMatch(/[A-Z0-9]{4}/u);
          expect(cutting.message.length).toBeLessThanOrEqual(2048);
        }
        const short = yield* refused(state("Bad short key !x9"), "!x9");
        expect(short.message).toContain('It stated: "Bad short key [redacted]".');
        const form = yield* refused(state("Bad form key A+B%2FC"), "A B/C");
        expect(form.message).toContain('It stated: "Bad form key [redacted]".');
      }),
    {
      runs: 40,
      regressions: {
        "cut inside an encoded secret": { pass: 'ABCDEFGH/IJKLMNOP"QRSTUV', cut: 14 },
      },
    },
  ),
  "every-call-path": property(
    { said: word, pass: secret },
    ({ said, pass }) =>
      Effect.gen(function* () {
        const body = {
          title: "Forbidden",
          detail: `${said} for ${pass}`,
          type: "https://private-detail",
          client_id: "private-detail",
        };
        const forbidden = () => Response.json(body, { status: 403 });
        const quoted = `${said} for [redacted]`;
        const api = yield* refused(forbidden, pass);
        expect(api.error).toMatchObject({
          _tag: "ProviderError",
          upstream: { code: 403, message: quoted },
        });
        const own = yield* refused(forbidden, pass, "own");
        expect(own.message).toBe(`Request failed with status 403. It stated: "${quoted}".`);
        expect(own.readable).toEqual([JSON.stringify(body)]);
        for (const { error } of [api, own])
          expect(JSON.stringify(error)).not.toContain("private-detail");
        const failed = yield* refused(() => Response.json(body, { status: 500 }), pass, "own");
        expect(failed.message).toBe("Request failed with status 500");
        const page = yield* refused(() => new Response(said, { status: 403 }), pass, "own");
        expect(page.message).toBe("Request failed with status 403");
      }),
    { runs: 15 },
  ),
  "challenge-parameters": property(
    {
      words: Schema.Array(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9 ,=;:/\\"-]{0,40}$/u)),
      ).check(Schema.isMaxLength(20)),
      blanks: Schema.String.check(Schema.isPattern(/^[ \t]{0,6}$/u)),
    },
    ({ words, blanks }) =>
      Effect.gen(function* () {
        const said = `Ask for access: ${words.join(" ")}.`;
        const quoted = `"${said.replace(/["\\]/g, "\\$&")}"`;
        const answer = (challenge: string) => () =>
          new Response(null, { status: 403, headers: { "www-authenticate": challenge } });
        const { error } = yield* refused(
          answer(
            `Basic realm="error=none", Bearer realm="files"${blanks},${blanks}error_description${blanks}=${blanks}${quoted}, 7scope=read, Error=insufficient_scope, error="second"`,
          ),
        );
        expect(error).toMatchObject({
          _tag: "ProviderError",
          reason: "forbidden",
          upstream: { code: "insufficient_scope", message: said.slice(0, 1024) },
        });
        const open = yield* refused(answer('Bearer error="invalid_token, scope=read'));
        expect(open.error.upstream).toBeUndefined();
      }),
    { runs: 40 },
  ),
});
