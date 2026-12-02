import type {
  ConfigRead,
  DatabaseSchema,
  HostReport,
  ServedRoute,
  SurfaceFile,
  TypedOperation,
} from "../../contracts/surface.ts";
import type { DeclaredRoute } from "./cloud-http.ts";
import type { CloudRouteReport } from "./cloud-routes.ts";
import { textFile } from "./files.ts";
import { mergeSchemas, routeKey, schemaFileLines, typedLines } from "./http-render.ts";
import { sortLines } from "./schema-lines.ts";

const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/gu, "-");

type GroupedRoute = Pick<ServedRoute, "method" | "path" | "typed">;

const groupFiles = (
  directory: string,
  title: string,
  routes: ReadonlyArray<GroupedRoute>,
): Array<SurfaceFile> => {
  const groups = new Map<string, Array<TypedOperation & { key: string }>>();
  for (const route of routes)
    if (route.typed !== undefined) {
      const group = groups.get(route.typed.group) ?? [];
      group.push({ ...route.typed, key: routeKey(route) });
      groups.set(route.typed.group, group);
    }
  const typed = routes.flatMap((route) => (route.typed === undefined ? [] : [route.typed]));
  return [
    ...[...groups].map(([group, operations]) =>
      textFile(
        `${directory}/${group}.txt`,
        [
          `The ${operations.length} typed endpoints of the ${group} API group ${title}.`,
          "Each line is `METHOD PATH  fact`: parameters, body, responses and declared errors, read from the",
          "endpoint's OpenAPI description. Schemas without a name are expanded inline; named ones are in schemas.txt.",
        ],
        sortLines(operations.flatMap((operation) => typedLines(operation.key, operation))),
      ),
    ),
    textFile(
      `${directory}/schemas.txt`,
      [`Named request, response and error schemas used by the API group files in ${directory}.`],
      schemaFileLines(mergeSchemas(typed)),
    ),
  ];
};

const accessLines = (route: ServedRoute) =>
  route.access.map((entry) => `${routeKey(route)}  ${entry.caller}: ${entry.outcome}`);

export const hostHttpFiles = (
  product: string,
  displayName: string,
  report: HostReport,
): Array<SurfaceFile> => {
  const files: Array<SurfaceFile> = [];
  const listed = report.http.routes.length + report.http.dispatchRoutes;
  if (listed !== report.http.registered)
    throw new Error(
      `The ${displayName} router registered ${report.http.registered} routes but the snapshot lists ${listed}`,
    );
  for (const host of report.http.hosts) {
    const routes = report.http.routes.filter((route) => route.host === host.label);
    const keys = new Set(routes.map(routeKey));
    if (keys.size !== routes.length)
      throw new Error(`The ${displayName} ${host.label} host registers one method and path twice`);
    const directory = `http/${product}${host.label === "product" ? "" : `-${slug(host.label)}`}`;
    const probed = host.callers.filter((caller) => caller !== "anonymous");
    files.push(
      textFile(
        `${directory}/routes.txt`,
        [
          `Every HTTP route the ${displayName} serves to requests for its ${host.label} host: ${routes.length} routes,`,
          `${routes.filter((route) => route.typed !== undefined).length} of them typed endpoints described in the API group file of the same name.`,
          "Recorded from the router table of a real in-process boot on a fresh data directory, by `bun run surface`.",
          "Who gets in: each route got one request with no credentials, cookies or Origin header (`anonymous`),",
          `and each GET, HEAD or any-method route also got one request as each of these callers: ${probed.join(", ")}.`,
          ...host.callers.flatMap((caller) => callerNotes[caller] ?? []),
          "Path parameters are well-formed ids that name nothing (app_probe, acc_probe, …), so `admitted 404` is common.",
          "`rejected` is a 401 or 403; `admitted N` is any other status. A route that serves a built file says only",
          "`admitted`, because its status depends on whether the dashboard has been built. Requests that can change something",
          "(POST, PUT, PATCH, DELETE) are probed only anonymously.",
        ],
        sortLines(
          routes.flatMap((route) => [
            `${routeKey(route)}  ${route.typed === undefined ? "raw router handler" : `endpoint ${route.typed.group}.${route.typed.endpoint}`}`,
            `${routeKey(route)}  router middleware layers ${route.routerMiddleware}`,
            ...accessLines(route),
          ]),
        ),
      ),
    );
    files.push(
      ...groupFiles(directory, `served by the ${displayName} on its ${host.label} host`, routes),
    );
  }
  return files;
};

const callerNotes: Readonly<Record<string, ReadonlyArray<string>>> = {
  "API key": ["`API key` sends the server's EXECUTOR_API_KEY as a bearer token."],
  "dashboard session": [
    "`dashboard session` sends the session cookie a paired dashboard holds, issued through the server's own pairing.",
  ],
  "app session": [
    "`app session` sends the app-UI session cookie for the probed app's origin, issued under that dashboard session.",
  ],
  "signed-in member": [
    "`signed-in member` sends the session cookie of the owner first-run setup created; :organization is their organization.",
  ],
  "organization API key": [
    "`organization API key` sends, as a bearer token, a key that member created pinned to that organization.",
  ],
};

const cloudHostNotes: Readonly<Record<string, string>> = {
  main: "the dashboard origin, which also answers any host no role claims",
  mcp: "the MCP role host",
  api: "the API role host",
  edge: "the edge role host, which serves Executor v1 URLs and the marketing site",
};

export const cloudHttpFiles = (
  declared: ReadonlyArray<DeclaredRoute>,
  read: CloudRouteReport,
): Array<SurfaceFile> => {
  if (read.unresolved.length > 0)
    throw new Error(
      `The Cloud route reader could not follow these route layers:\n  ${read.unresolved.join("\n  ")}`,
    );
  const files = Object.entries(read.hosts).map(([host, routes]) => {
    const lines = new Set<string>();
    for (const route of routes)
      lines.add(
        `${routeKey(route)}  ${route.endpoint === undefined ? "raw router handler" : `endpoint ${route.endpoint}`}`,
      );
    for (const api of read.apis[host] ?? [])
      for (const route of declared)
        lines.add(
          `${routeKey(route)}  endpoint ${route.typed.group}.${route.typed.endpoint} (${api})`,
        );
    const keys = new Set([...lines].map((line) => line.split("  ")[0]));
    return textFile(
      `http/cloud${host === "main" ? "" : `-${host}`}/routes.txt`,
      [
        `HTTP routes Executor Cloud's API Worker mounts for ${cloudHostNotes[host] ?? host}: ${keys.size} routes.`,
        "Read from the source of apps/hosted/cloud/src/main.ts with the TypeScript checker, following each route layer",
        "into the modules that define it; lists of pages computed at load time are read by importing their module.",
        "Typed endpoints of ExecutorCloudApi are described in the API group files of http/cloud. The Worker cannot be",
        "booted without Cloudflare bindings, so who gets in is not probed, router middleware is not counted, and",
        "app domains (apps on their own hostnames) and the v1 AuthKit host, which bypass these routers, are not listed.",
      ],
      sortLines(lines),
    );
  });
  return [...files, ...groupFiles("http/cloud", "declared by Executor Cloud", declared)];
};

const productReader = (reader: string) => reader !== "unknown" && !reader.startsWith("dependency ");

export const configFile = (product: string, reads: ReadonlyArray<ConfigRead>) => {
  const lines: Array<string> = [];
  for (const read of reads) {
    if (read.via === "effect-config") lines.push(`${read.key}  read through Effect Config`);
    else
      for (const reader of read.readers.filter(productReader))
        lines.push(`${read.key}  read from process.env by ${reader}`);
  }
  return textFile(
    `config/${product}.txt`,
    [
      `Environment and configuration keys the ${product} reads while it boots and serves the HTTP probes.`,
      "Recorded by the ConfigProvider and a process.env proxy installed before any product module loads.",
      "Keys read only on other code paths (other commands, later requests) are not listed;",
      "process.env reads made by dependencies are left out.",
    ],
    sortLines(lines),
  );
};

export const databaseFile = (
  product: string,
  databases: ReadonlyArray<DatabaseSchema>,
  notes: ReadonlyArray<string> = [],
) => {
  const lines: Array<string> = [];
  for (const database of databases) {
    for (const table of database.tables) {
      const key = `${database.database} ${table.schema}.${table.name}`;
      lines.push(`${key}  table`);
      for (const column of table.columns)
        lines.push(
          `${key}  column ${column.name}: ${column.type}${column.nullable ? "" : " not null"}${column.default === null ? "" : ` default ${column.default}`}`,
        );
      for (const constraint of table.constraints) lines.push(`${key}  constraint ${constraint}`);
      for (const index of table.indexes) lines.push(`${key}  index ${index}`);
    }
    for (const fn of database.functions) lines.push(`${database.database}  function ${fn}`);
    for (const trigger of database.triggers) lines.push(`${database.database}  trigger ${trigger}`);
  }
  return textFile(
    `database/${product}.txt`,
    [
      `Database schema of the ${product} after every migration ran on a fresh database (${databases.map((d) => d.database).join(", ")}).`,
      "Read from the Postgres catalog of the PGlite databases the migrations created.",
      ...notes,
    ],
    sortLines(lines),
  );
};
