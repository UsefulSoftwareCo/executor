import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Effect, Schema } from "effect";
import type { HostedPerson } from "../../src/implementation/harness.ts";
import { notebookFiles } from "./notebook.ts";

export const greeter = (greeting: string) =>
  [
    `import { defineApp, object, string, query, router } from "apps";`,
    `const hello = query({ description: "Greet someone", input: object({ name: string() }) }, async (_ctx, input) => ({ greeting: "${greeting} " + input.name }));`,
    `export default defineApp({}, { tools: router({ hello }) });`,
    "",
  ].join("\n");

const signedIn = (person: HostedPerson) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    const api = yield* person.host.api(HostedApi);
    const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(person.organization.id);
    const release = yield* api.framework.release({ params: { organization } });
    return { api, organization, version: release.version };
  });

export const publisherDid = (person: HostedPerson) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    return (yield* api.appManagement.publisher({ params: { organization } })).did;
  });

const asFiles = (files: Readonly<Record<string, string>>) => {
  const [first, ...rest] = Object.entries(files).map(([path, content]) => ({ path, content }));
  if (first === undefined) throw new Error("an app's source needs at least one file");
  return [first, ...rest] as const;
};

export const createSource = (
  person: HostedPerson,
  options: {
    readonly name: string;
    readonly files: (version: string) => Readonly<Record<string, string>>;
    readonly deploy: boolean;
  },
) =>
  Effect.gen(function* () {
    const { api, organization, version } = yield* signedIn(person);
    const app = yield* api.appManagement.create({
      params: { organization },
      payload: { name: options.name, files: asFiles(options.files(version)) },
    });
    const params = { organization, app: app.id };
    const head = api.appManagement
      .source({ params })
      .pipe(Effect.map((workspace) => workspace.revision.commit));
    const commit = (files: Readonly<Record<string, string>>, message: string) =>
      Effect.gen(function* () {
        const expected = yield* head;
        return yield* api.appManagement.commit({
          params,
          payload: { expected, message, files: asFiles(files) },
        });
      }).pipe(Effect.orDie);
    const deploy = head.pipe(
      Effect.flatMap((commit) => api.appManagement.deploy({ params, payload: { commit } })),
      Effect.orDie,
    );
    if (options.deploy) yield* deploy;
    const files = api.appManagement.source({ params }).pipe(
      Effect.map((workspace) =>
        Object.fromEntries(
          workspace.files.map((file) => [file.path, "content" in file ? file.content : ""]),
        ),
      ),
      Effect.orDie,
    );
    return { id: app.id, version, commit, deploy, files };
  }).pipe(Effect.orDie);

export const createGreeter = (person: HostedPerson, name = "Greeter") =>
  Effect.gen(function* () {
    const manifest = (version: string) =>
      JSON.stringify({ name: "greeter", type: "module", dependencies: { apps: version } });
    const files = (version: string, greeting: string) => ({
      "index.ts": greeter(greeting),
      "package.json": manifest(version),
    });
    const app = yield* createSource(person, {
      name,
      files: (version) => files(version, "Hello"),
      deploy: false,
    });
    return {
      id: app.id,
      deploy: app.deploy,
      commit: (greeting: string, message: string) =>
        app.commit(files(app.version, greeting), message),
    };
  });

export const createNotebook = (
  person: HostedPerson,
  options: { readonly name?: string; readonly deploy: boolean; readonly account: boolean },
) =>
  createSource(person, {
    name: options.name ?? "Notebook",
    files: (version) => notebookFiles(version, options.account),
    deploy: options.deploy,
  });

export const commitToAppNamed = (
  person: HostedPerson,
  name: string,
  message: string,
  files: (version: string) => Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const { api, organization, version } = yield* signedIn(person);
    const apps = yield* api.appManagement.list({ params: { organization } });
    const app = apps.find((entry) => entry.name === name);
    if (app === undefined) return yield* Effect.die(new Error(`no app is named ${name}`));
    const params = { organization, app: app.id };
    const workspace = yield* api.appManagement.source({ params });
    return yield* api.appManagement.commit({
      params,
      payload: {
        expected: workspace.revision.commit,
        message,
        files: asFiles(files(version)),
      },
    });
  }).pipe(Effect.orDie);

export const createBlank = (person: HostedPerson, name: string) =>
  createSource(person, {
    name,
    deploy: true,
    files: (version) => ({
      "index.ts": `import { defineApp, router } from "apps";\n\nexport default defineApp({}, { tools: router({}) });\n`,
      "package.json": `${JSON.stringify({ name: name.toLowerCase(), private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
    }),
  });

export const appPath = (person: HostedPerson, app: string) =>
  `/org/${person.organization?.slug ?? ""}/apps/${app}`;

export const agentRuns = (person: HostedPerson, code: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      if (person.host === undefined)
        return yield* Effect.die(new Error("this journey's person is not signed in"));
      const session = yield* person.host.mcp;
      return yield* session.callTool("execute", { code });
    }),
  ).pipe(Effect.orDie);

export const removeEveryApp = (person: HostedPerson) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    const apps = yield* api.appManagement.list({ params: { organization } });
    for (const app of apps) yield* api.apps.remove({ params: { organization, app: app.id } });
    return apps.length;
  }).pipe(Effect.orDie);

export const appNames = (person: HostedPerson) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    const apps = yield* api.appManagement.list({ params: { organization } });
    return apps.map((app) => app.name);
  }).pipe(Effect.orDie);

export const groupWithMember = (person: HostedPerson, name: string, email: string) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    const view = yield* api.groups.list({ params: { organization } });
    const member = view.members.find((entry) => entry.email === email);
    if (member === undefined) return yield* Effect.die(new Error(`${email} is not a member`));
    return yield* api.groups.create({
      params: { organization },
      payload: { name, description: "", memberIds: [member.id] },
    });
  }).pipe(Effect.orDie);
