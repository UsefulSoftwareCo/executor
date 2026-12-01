import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Config, Effect, Layer } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { createServer } from "node:http";
import { appsVersion } from "./apps-release.ts";
import { versionedApp } from "./lifecycle-apps.ts";
import snapshots from "./catalog-snapshots.json" with { type: "json" };

const icon = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="${fill}"/></svg>`;

const catalogIcons: Readonly<Record<string, string>> = {
  "mail-light.svg": icon("#111111"),
  "mail-dark.svg": icon("#ffffff"),
  "tracker.svg": icon("#5e6ad2"),
};

const manifest = (name: string, title: string, description: string) => ({
  path: "package.json",
  content: `${JSON.stringify(
    {
      name,
      description,
      private: true,
      type: "module",
      dependencies: { apps: appsVersion },
      executor: { title },
    },
    null,
    2,
  )}\n`,
});

export const officialApps = {
  mail: {
    id: "synthetic-mail",
    package: "@executor.sh/synthetic-mail",
    name: "Synthetic Mail",
    description: "Send and read synthetic email.",
    auth: [{ method: "apiKey", kind: "secrets", label: "API key" }],
    category: "email",
    icons: [
      { src: "icons/mail-light.svg", mimeType: "image/svg+xml", theme: "light" },
      { src: "icons/mail-dark.svg", mimeType: "image/svg+xml", theme: "dark" },
    ],
    source: "apps/synthetic-mail.json",
  },
  tracker: {
    id: "synthetic-tracker",
    package: "@executor.sh/synthetic-tracker",
    name: "Synthetic Tracker",
    description: "Track synthetic issues.",
    auth: [
      { method: "oauth", kind: "oauth2" },
      { method: "token", kind: "secrets", label: "Personal token" },
    ],
    icons: [{ src: "icons/tracker.svg", mimeType: "image/svg+xml" }],
    source: "apps/synthetic-tracker.json",
  },
  mismatched: {
    id: "synthetic-mismatched",
    package: "@executor.sh/synthetic-mismatched",
    name: "Synthetic Mismatched",
    description: "A listing whose source names another package.",
    auth: [],
    icons: [],
    source: "apps/synthetic-mismatched.json",
  },
} as const;

const mailSource = `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const mail = defineProvider({
  name: "Synthetic Mail",
  auth: { apiKey: secrets({ label: "API key", fields: object({ token: string({ minLength: 1 }) }) }) },
});

export default defineApp({ user: { accounts: { mail: mail.many() } } }, async () => ({
  tools: router({
    inbox: query({ input: object({}), description: "List synthetic messages" }, async () => []),
  }),
}));
`;

const trackerSource = `import { defineApp, defineProvider, oauth2, object, query, router, secrets, string } from "apps";

const tracker = defineProvider({
  name: "Synthetic Tracker",
  auth: {
    oauth: oauth2({
      authorizationUrl: "https://tracker.example.test/oauth/authorize",
      tokenUrl: "https://tracker.example.test/oauth/token",
      scopes: ["read"],
    }),
    token: secrets({ label: "Personal token", fields: object({ token: string({ minLength: 1 }) }) }),
  },
});

export default defineApp({ user: { accounts: { tracker: tracker.many() } } }, async () => ({
  tools: router({
    issues: query({ input: object({}), description: "List synthetic issues" }, async () => []),
  }),
}));
`;

export const newFormatCatalogIndex = "new-format/index.json";

export const newFormatCatalogApp = {
  id: "notebook-next",
  package: "@executor.sh/notebook-next",
  name: "Notebook",
  description: "Keep items in an app built with apps 2.",
  auth: [],
  icons: [],
  source: "apps/notebook-next.json",
} as const;

type SnapshotFile = { readonly path: string; readonly content: string };

export const catalogSnapshots = {
  october: { id: "popupsmart-2026-10-13", package: "@executor.sh/popupsmart" },
  november: { id: "popupsmart-2026-11-17", package: "@executor.sh/popupsmart" },
  altered: { id: "popupsmart-altered", package: "@executor.sh/popupsmart" },
  held: { id: "netsapiens-stand-in", package: "@executor.sh/netsapiens" },
} as const;
const october: ReadonlyArray<SnapshotFile> = snapshots["popupsmart-2026-10-13"].files;
export const catalogSnapshotFiles = (
  id: (typeof catalogSnapshots)[keyof typeof catalogSnapshots]["id"],
): ReadonlyArray<SnapshotFile> =>
  id === catalogSnapshots.october.id
    ? october
    : id === catalogSnapshots.november.id
      ? snapshots["popupsmart-2026-11-17"].files
      : id === catalogSnapshots.altered.id
        ? october.map((file) =>
            file.path === "README.md" ? { ...file, content: `${file.content}\nEdited.\n` } : file,
          )
        : october.map((file) =>
            file.path === "package.json"
              ? {
                  ...file,
                  content: file.content.replace(
                    `"${catalogSnapshots.october.package}"`,
                    `"${catalogSnapshots.held.package}"`,
                  ),
                }
              : file,
          );

const catalogSources: Readonly<Record<string, unknown>> = {
  ...Object.fromEntries(
    Object.values(catalogSnapshots).map((snapshot) => [
      `apps/${snapshot.id}.json`,
      { package: snapshot.package, files: catalogSnapshotFiles(snapshot.id) },
    ]),
  ),
  [officialApps.mail.source]: {
    package: officialApps.mail.package,
    files: [
      { path: "index.ts", content: mailSource },
      manifest(officialApps.mail.package, officialApps.mail.name, officialApps.mail.description),
    ],
  },
  [officialApps.tracker.source]: {
    package: officialApps.tracker.package,
    files: [
      { path: "index.ts", content: trackerSource },
      manifest(
        officialApps.tracker.package,
        officialApps.tracker.name,
        officialApps.tracker.description,
      ),
    ],
  },
  [`new-format/${newFormatCatalogApp.source}`]: {
    package: newFormatCatalogApp.package,
    files: versionedApp(false).map((file) =>
      file.path === "package.json"
        ? {
            ...file,
            content: JSON.stringify({
              ...(JSON.parse(file.content) as Record<string, unknown>),
              name: newFormatCatalogApp.package,
              description: newFormatCatalogApp.description,
              executor: { title: newFormatCatalogApp.name },
            }),
          }
        : file,
    ),
  },
  [newFormatCatalogIndex]: { version: 1, apps: [newFormatCatalogApp] },
  [officialApps.mismatched.source]: {
    package: officialApps.mismatched.package,
    files: [
      { path: "index.ts", content: mailSource },
      manifest("@executor.sh/another-app", "Another app", ""),
    ],
  },
};

const scenarioPath = /^apps\/scenario-[a-z0-9-]+\.json$/;

export const publishScenarioApp = (
  name: string,
  source: {
    readonly package: string;
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  },
) =>
  Effect.gen(function* () {
    const origin = yield* Config.NonEmptyString("E2E_PUBLIC_CATALOGS");
    const client = yield* HttpClient.HttpClient;
    const id = `scenario-${name}`;
    const request = yield* HttpClientRequest.bodyJson(
      HttpClientRequest.put(`${origin}/catalog/apps/${id}.json`),
      source,
    );
    const response = yield* client.execute(request);
    if (response.status !== 204)
      return yield* Effect.die(`The catalog fixture refused ${id}: ${response.status}`);
    return id;
  }).pipe(Effect.scoped);

export const publicCatalogs = Effect.gen(function* () {
  const scenarioSources = new Map<string, unknown>();
  const services = yield* Layer.build(
    HttpRouter.serve(
      Layer.mergeAll(
        HttpRouter.add(
          "GET",
          "/catalog/index.json",
          Effect.succeed(
            HttpServerResponse.jsonUnsafe({ version: 1, apps: Object.values(officialApps) }),
          ),
        ),
        HttpRouter.add(
          "GET",
          "/catalog/*",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const path = new URL(request.url, "http://catalog").pathname.slice("/catalog/".length);
            const source = catalogSources[path] ?? scenarioSources.get(path);
            if (source !== undefined) return HttpServerResponse.jsonUnsafe(source);
            const svg = path.startsWith("icons/")
              ? catalogIcons[path.slice("icons/".length)]
              : undefined;
            return svg === undefined
              ? HttpServerResponse.empty({ status: 404 })
              : HttpServerResponse.text(svg, { contentType: "image/svg+xml" });
          }),
        ),
        HttpRouter.add(
          "PUT",
          "/catalog/*",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const path = new URL(request.url, "http://catalog").pathname.slice("/catalog/".length);
            if (!scenarioPath.test(path)) return HttpServerResponse.empty({ status: 404 });
            scenarioSources.set(path, yield* request.json);
            return HttpServerResponse.empty({ status: 204 });
          }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 }))),
        ),
        HttpRouter.add(
          "GET",
          "/api/registry/apps",
          Effect.succeed(HttpServerResponse.jsonUnsafe([])),
        ),
        HttpRouter.add(
          "GET",
          "/api/registry/source",
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { _tag: "RegistryError", reason: "not-found" },
              { status: 400 },
            ),
          ),
        ),
      ),
      { disableLogger: true, disableListenLog: true },
    ).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }))),
  );
  const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
  if (!("port" in server.address)) return yield* Effect.die("The catalogs must listen on TCP");
  return { origin: `http://127.0.0.1:${server.address.port}` };
});
