import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, FileSystem, Path, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { CliDriver } from "@executor-js/lab";
import type { HostedVisitor } from "../../src/implementation/harness.ts";
import { createApp, frameworkVersion } from "../../src/implementation/fixtures.ts";

const plainIndex = `import { array, defineApp, object, query, router, string } from "apps";

const notes = query(
  { description: "List the notes the page shows", input: object({}), output: array(string()) },
  async () => ["Water the plants", "Call the plumber"],
);

export default defineApp({}, { tools: router({ notes }) });
`;

const accountIndex = `import {
  array,
  defineApp,
  defineProvider,
  object,
  plain,
  ProviderError,
  query,
  router,
  secrets,
  string,
} from "apps";

const service = defineProvider({
  name: "Notebook service",
  auth: {
    token: secrets({
      label: "Notebook token",
      guide: "Ask the notebook's keeper for a token. Tokens that start with good are accepted.",
      fields: object({
        token: string({ title: "Token", description: "The token the keeper gave you" }),
        notebook: plain(string({ title: "Notebook", description: "The notebook to read" })),
      }),
    }),
  },
  health: async ({ account }) => {
    if (!String(account.fields.token).startsWith("good"))
      throw new ProviderError({ reason: "unauthorized", status: 401 });
  },
});

const notes = query(
  { description: "List the notes in your notebook", input: object({}), output: array(string()) },
  async (ctx) => {
    const notebook = ctx.user.accounts.notebook.fields.notebook;
    return [\`\${notebook}: Water the plants\`, \`\${notebook}: Call the plumber\`];
  },
);

export default defineApp({ user: { accounts: { notebook: service } } }, { tools: router({ notes }) });
`;

const pageHtml = (heading: string) => `<!doctype html>
<html lang="en">
  <head><title>${heading}</title></head>
  <body>
    <main>
      <h1>${heading}</h1>
      <p>Opened at <code id="address"></code></p>
      <ul aria-label="Notes"></ul>
      <p role="status">Loading</p>
    </main>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
`;

const pageScript = `import { array, string } from "apps";
import { createAppClient, queryReference } from "apps/client";
import type { notes } from "../index.ts";

const root = document.documentElement;
root.dataset.hydrated = "";
root.dataset.settling = "1";
document.querySelector("#address")!.textContent = location.pathname + location.search + location.hash;
const status = document.querySelector('[role="status"]')!;
createAppClient()
  .query(queryReference<typeof notes>("notes"), {}, array(string()))
  .then((rows) => {
    document.querySelector("ul")!.replaceChildren(
      ...rows.map((row) => Object.assign(document.createElement("li"), { textContent: row })),
    );
    status.textContent = "Signed in";
  })
  .catch(() => {
    status.textContent = "Could not load the notes";
  })
  .finally(() => {
    root.dataset.settling = "0";
  });
`;

export interface PageOptions {
  readonly heading?: string;
  readonly account?: true;
}

const pageFiles = (name: string, version: string, options: PageOptions) =>
  [
    { path: "index.ts", content: options.account === true ? accountIndex : plainIndex },
    { path: "ui/index.html", content: pageHtml(options.heading ?? name) },
    { path: "ui/main.ts", content: pageScript },
    {
      path: "package.json",
      content: `${JSON.stringify({ name: name.toLowerCase(), private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
    },
  ] as const;

const organizationOf = (person: HostedVisitor) =>
  person.host === undefined || person.organization === undefined
    ? Effect.die(new Error("this journey's person is not signed in"))
    : Effect.succeed({ host: person.host, organization: person.organization.id });

const deployPage = (
  person: HostedVisitor,
  app: { readonly id: string; readonly name: string },
  options: PageOptions = {},
) =>
  Effect.gen(function* () {
    const { host, organization } = yield* organizationOf(person);
    const api = yield* host.api(HostedApi);
    const release = yield* api.framework.release({ params: { organization } });
    const client = yield* HttpClient.HttpClient;
    const deployed = yield* client.execute(
      HttpClientRequest.post(
        `${person.url}/api/organizations/${organization}/apps/${app.id}/deploy`,
      ).pipe(
        HttpClientRequest.setHeaders({
          authorization: `Bearer ${person.apiKey === undefined ? "" : Redacted.value(person.apiKey)}`,
        }),
        HttpClientRequest.bodyJsonUnsafe({ files: pageFiles(app.name, release.version, options) }),
      ),
    );
    if (deployed.status !== 200)
      return yield* Effect.die(
        new Error(`${app.name} did not deploy: ${deployed.status} ${yield* deployed.text}`),
      );
  }).pipe(Effect.orDie);

export const addAppWithPage = (person: HostedVisitor, name: string, options: PageOptions = {}) =>
  Effect.gen(function* () {
    const { host, organization } = yield* organizationOf(person);
    const api = yield* host.api(HostedApi);
    const release = yield* api.framework.release({ params: { organization } });
    const app = yield* api.appManagement.create({
      params: { organization },
      payload: { name, files: pageFiles(name, release.version, options) },
    });
    yield* deployPage(person, { id: app.id, name }, options);
    return { id: app.id, name };
  }).pipe(Effect.orDie);

export const addLocalAppWithPage = (cli: CliDriver, name: string, options: PageOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const version = yield* frameworkVersion(cli);
    const directory = path.join(cli.directory, name.toLowerCase());
    for (const file of pageFiles(name, version, options)) {
      yield* fs.makeDirectory(path.dirname(path.join(directory, file.path)), { recursive: true });
      yield* fs.writeFileString(path.join(directory, file.path), file.content);
    }
    const app = yield* createApp(cli, name, directory);
    const deployed = yield* cli.run(["apps", "deploy", "--app", app.id, "--files", directory]);
    if (deployed.exitCode !== 0)
      return yield* Effect.die(new Error(`${name} did not deploy: ${deployed.stderr}`));
    return { id: app.id, name };
  }).pipe(Effect.orDie);
