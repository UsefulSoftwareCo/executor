import { expect } from "@effect/vitest";
import { answerWhen, localHost, startOutageService, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./workflow-account-outage.verifies.ts";

const source = (url: string) => `
import { defineApp, defineProvider, oauth2, object, workflow } from "apps";
const service = defineProvider({
  name: "Ledger",
  auth: { machine: oauth2({
    grant: "client_credentials", tokenUrl: "${url}/token", scopes: [],
    tokenEndpointAuthMethod: "client_secret_post",
  }) },
});
const books = (...options) => workflow({ input: object({}) }, async ({ step }) => {
  await step.do("open", async ({ fetch }) => { await fetch("${url}/opened"); return null; });
  await step.do("close", ...options, async ({ fetch }) => { await fetch("${url}/closed"); return null; });
  return "booked";
});
export default defineApp({ app: { accounts: { service } } }, {
  workflows: { retried: books({ retries: { limit: 2, delay: "1 second" } }), plain: books() },
});`;

const Started = Schema.Struct({ id: Schema.String });
const Run = Schema.Struct({
  status: Schema.String,
  error: Schema.optionalKey(Schema.String),
  failure: Schema.optionalKey(Schema.Unknown),
});

tests(declarations, {
  "a-step-retries-its-accounts": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const service = yield* startOutageService(host.clock.advance("2 seconds"));
      const post = <S extends Schema.Top>(path: string, body: object, answer: S) =>
        Effect.gen(function* () {
          const response = yield* client.execute(Request.bodyJsonUnsafe(Request.post(path), body));
          expect(response.status, path).toBe(200);
          return yield* Schema.decodeUnknownEffect(answer)(yield* response.json);
        }).pipe(Effect.scoped);
      const release = yield* client.get("/api/framework/release").pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ version: Schema.String }))),
      );
      const { app } = yield* post(
        "/v1/apps/deploy",
        {
          owner: "local",
          name: "Ledger",
          files: [
            { path: "index.ts", content: source(service.url) },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "ledger",
                type: "module",
                dependencies: { apps: release.version },
              }),
            },
          ],
        },
        Schema.Struct({ app: Started }),
      );
      yield* post(
        `/dashboard/api/apps/${app.id}/accounts/app/service/connections/oauth`,
        {
          method: "machine",
          client: { type: "byo", clientId: "ledger", clientSecret: "synthetic" },
        },
        Schema.Struct({ status: Schema.Literal("completed") }),
      );
      const outcome = (workflow: string, refusals: number) =>
        Effect.gen(function* () {
          service.start(refusals);
          const run = yield* post(
            `/dashboard/api/apps/${app.id}/workflow-runs`,
            { workflow, input: {} },
            Started,
          );
          const ended = yield* answerWhen(
            client,
            `/v1/apps/${app.id}/workflow-runs/${run.id}`,
            Run,
            ({ status }) => status === "complete" || status === "errored",
          );
          return { ...ended, handled: service.handled() };
        });
      const ended = {
        status: "errored",
        error: "credentials",
        failure: { step: "close" },
        handled: ["opened"],
      };
      const down = Number.POSITIVE_INFINITY;
      expect(yield* outcome("retried", 2)).toEqual({
        status: "complete",
        handled: ["opened", "closed"],
      });
      expect(yield* outcome("retried", down)).toEqual(ended);
      expect(yield* outcome("plain", 2)).toEqual(ended);
    }),
});
