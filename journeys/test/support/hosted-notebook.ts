import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { HostedVisitor } from "../../src/implementation/harness.ts";

const notebookIndex = (
  accounts: "user" | "app",
) => `import { defineApp, defineProvider, object, ProviderError, query, router, secrets, string } from "apps";

const service = defineProvider({
  name: "Notebook service",
  auth: {
    token: secrets({
      label: "Notebook token",
      guide: "Ask the notebook's keeper for a token. Tokens that start with good are accepted.",
      fields: object({ token: string({ description: "The token the keeper gave you" }) }),
    }),
  },
  health: async ({ account }) => {
    if (!String(account.fields.token).startsWith("good"))
      throw new ProviderError({ reason: "unauthorized", status: 401 });
  },
});

const list = query({ description: "List the notes in the notebook", input: object({}) }, async () => [
  { message: "First note" },
]);

const shout = query(
  { description: "Shout a word", input: object({ word: string({ description: "The word" }) }) },
  async (_ctx, input) => ({ shouted: input.word.toUpperCase() }),
);

export default defineApp({ ${accounts}: { accounts: { notebook: service } } }, { tools: router({ list, shout }) });
`;

const approvalIndex = `import { defineApp, mutation, object, query, router, string } from "apps";
import { always } from "apps/operations/approval";

const list = query({ description: "List the notes in the notebook", input: object({}) }, async () => [
  { message: "First note" },
]);

const record = mutation(
  { description: "Write a note into the notebook", input: object({ message: string({ description: "The note" }) }), approval: always() },
  async (_ctx, input) => ({ saved: input.message }),
);

export default defineApp({}, { tools: router({ list, record }) });
`;

export const addNotebook = (
  person: HostedVisitor,
  options: {
    readonly name: string;
    readonly deploy: boolean;
    readonly accounts: "user" | "app" | "none";
    readonly index?: string;
  },
) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    const api = yield* person.host.api(HostedApi);
    const organization = person.organization.id;
    const release = yield* api.framework.release({ params: { organization } });
    const files = [
      {
        path: "index.ts",
        content:
          options.index ??
          (options.accounts === "none" ? approvalIndex : notebookIndex(options.accounts)),
      },
      {
        path: "package.json",
        content: `${JSON.stringify({ name: options.name.toLowerCase(), private: true, type: "module", dependencies: { apps: release.version } }, null, 2)}\n`,
      },
    ] as const;
    const app = yield* api.appManagement.create({
      params: { organization },
      payload: { name: options.name, files },
    });
    if (options.deploy) {
      const client = yield* HttpClient.HttpClient;
      const deployed = yield* client.execute(
        HttpClientRequest.post(
          `${person.url}/api/organizations/${organization}/apps/${app.id}/deploy`,
        ).pipe(
          HttpClientRequest.setHeaders({
            authorization: `Bearer ${person.apiKey === undefined ? "" : Redacted.value(person.apiKey)}`,
          }),
          HttpClientRequest.bodyJsonUnsafe({ files }),
        ),
      );
      if (deployed.status !== 200)
        return yield* Effect.die(
          new Error(`${options.name} did not deploy: ${deployed.status} ${yield* deployed.text}`),
        );
    }
    return { id: app.id };
  }).pipe(Effect.orDie);

const withToken = (person: HostedVisitor, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      request.pipe(
        HttpClientRequest.prependUrl(
          `${person.url}/api/organizations/${person.organization?.id ?? ""}`,
        ),
        HttpClientRequest.setHeaders({
          authorization: `Bearer ${person.apiKey === undefined ? "" : Redacted.value(person.apiKey)}`,
        }),
      ),
    );
    const body = yield* response.text;
    if (response.status !== 200)
      return yield* Effect.die(new Error(`${request.url} answered ${response.status}: ${body}`));
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body);
  }).pipe(Effect.orDie);

const Revision = Schema.Struct({ revision: Schema.String });

export const shareApp = (
  person: HostedVisitor,
  app: string,
  audience:
    | { readonly kind: "everyone" }
    | { readonly kind: "groups"; readonly groups: ReadonlyArray<string> },
) =>
  Effect.gen(function* () {
    const access = yield* withToken(person, HttpClientRequest.get(`/apps/${app}/access`)).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Revision)),
      Effect.orDie,
    );
    yield* withToken(
      person,
      HttpClientRequest.patch(`/apps/${app}/access`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ audience, revision: access.revision }),
      ),
    );
  });
