import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { localManagementDocument } from "../apps/local/server/src/contracts/management.ts";
import { executorSelfHostApiDocument } from "../apps/hosted/self-host/src/contracts/api.ts";
import { executorCloudApiDocument } from "../apps/hosted/cloud/src/contracts/api.ts";
import { executorCloudApiDocument as executorCloudAppsApiDocument } from "../apps/hosted/cloud/src/contracts/api-apps.ts";
import { newFormatDeployEndsOpenCalls } from "../packages/sdk/src/contracts/apps.ts";

const referencePath = new URL("./apps-off-document-reference.json", import.meta.url);
const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

type Document = {
  readonly paths: Record<string, Partial<Record<(typeof methods)[number], unknown>>>;
  readonly components?: { readonly schemas?: Record<string, unknown> };
};
type Digests = {
  readonly operations: Record<string, string>;
  readonly schemas: Record<string, string>;
  readonly rest: string;
};

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const digests = (document: Document): Digests => {
  const operations: Record<string, string> = {};
  for (const [path, item] of Object.entries(document.paths))
    for (const method of methods)
      if (item[method] !== undefined) operations[`${method} ${path}`] = digest(item[method]);
  const schemas: Record<string, string> = {};
  for (const [name, schema] of Object.entries(document.components?.schemas ?? {}))
    schemas[name] = digest(schema);
  const { paths: _paths, components, ...others } = document;
  const { schemas: _schemas, ...otherComponents } = components ?? {};
  return { operations, schemas, rest: digest({ ...others, components: otherComponents }) };
};

const off = {
  local: localManagementDocument(false) as unknown as Document,
  "self-host": executorSelfHostApiDocument("http://localhost:4400", false) as unknown as Document,
  cloud: executorCloudApiDocument("http://localhost:4400") as unknown as Document,
};
const on = {
  local: localManagementDocument(true) as unknown as Document,
  "self-host": executorSelfHostApiDocument("http://localhost:4400", true) as unknown as Document,
  cloud: executorCloudAppsApiDocument("http://localhost:4400") as unknown as Document,
};
const current = Object.fromEntries(
  Object.entries(off).map(([host, document]) => [host, digests(document)]),
) as Record<keyof typeof off, Digests>;

if (process.argv.includes("--write")) {
  const reference = JSON.parse(readFileSync(referencePath, "utf8")) as Record<string, unknown>;
  writeFileSync(referencePath, `${JSON.stringify({ ...reference, hosts: current }, null, 2)}\n`);
  console.log(`Wrote the setting-off documents' digests to ${fileURLToPath(referencePath)}.`);
  process.exit(0);
}

type Recorded = {
  readonly operations?: ReadonlyArray<string> | Record<string, string>;
  readonly schemas?: Record<string, string>;
};
const reference = JSON.parse(readFileSync(referencePath, "utf8")) as {
  readonly from: string;
  readonly base: Record<keyof typeof off, Omit<Digests, "rest">>;
  readonly accepted: Record<keyof typeof off, Recorded>;
  readonly pending?: Partial<Record<keyof typeof off, Recorded>>;
  readonly hosts: Record<keyof typeof off, Digests>;
};
const problems: Array<string> = [];
const compare = (
  host: string,
  kind: string,
  was: Record<string, string>,
  now: Record<string, string>,
) => {
  for (const name of Object.keys(now))
    if (was[name] === undefined) problems.push(`${host}: ${kind} ${name} is new`);
    else if (was[name] !== now[name]) problems.push(`${host}: ${kind} ${name} changed`);
  for (const name of Object.keys(was))
    if (now[name] === undefined) problems.push(`${host}: ${kind} ${name} is gone`);
};
for (const host of Object.keys(off) as Array<keyof typeof off>) {
  const was = reference.hosts[host];
  const now = current[host];
  compare(host, "operation", was.operations, now.operations);
  compare(host, "schema", was.schemas, now.schemas);
  if (was.rest !== now.rest)
    problems.push(`${host}: the document's info, servers or components changed`);
}

const named = (recorded: Recorded | undefined, kind: "operations" | "schemas") => {
  const entries = recorded?.[kind];
  return new Set(
    entries === undefined ? [] : Array.isArray(entries) ? entries : Object.keys(entries),
  );
};
const pending: Array<string> = [];
for (const host of Object.keys(off) as Array<keyof typeof off>)
  for (const kind of ["operations", "schemas"] as const) {
    const base = reference.base[host][kind];
    const now = current[host][kind];
    const accepted = named(reference.accepted[host], kind);
    const awaiting = named(reference.pending?.[host], kind);
    const differs = [
      ...Object.keys(now).filter((name) => base[name] !== now[name]),
      ...Object.keys(base).filter((name) => now[name] === undefined),
    ];
    for (const name of differs)
      if (awaiting.has(name)) pending.push(`${host}: ${kind} ${name}`);
      else if (!accepted.has(name))
        problems.push(
          `${host}: ${kind} ${name} differs from the base and is not an accepted change`,
        );
  }

const recordsPath = /\/apps\/\{app\}\/(?:records\/|runs(?:\/|$)|database\/|jobs\/)/u;
for (const [host, document] of Object.entries(off))
  for (const path of Object.keys(document.paths))
    if (recordsPath.test(path))
      problems.push(
        `${host}: with the new format off, the document names the records API: ${path}`,
      );
for (const [host, document] of Object.entries(on))
  if (host !== "cloud" && !Object.keys(document.paths).some((path) => recordsPath.test(path)))
    problems.push(`${host}: with the new format on, the document does not name the records API`);

const deployNote = (document: Document) =>
  Object.entries(document.paths).flatMap(([path, item]) =>
    Object.entries(item).flatMap(([method, operation]) =>
      typeof (operation as { readonly description?: unknown }).description === "string" &&
      (operation as { readonly description: string }).description.includes(
        newFormatDeployEndsOpenCalls,
      )
        ? [`${method} ${path}`]
        : [],
    ),
  );
for (const [host, document] of Object.entries(off))
  for (const operation of deployNote(document))
    problems.push(`${host}: with the new format off, ${operation} tells of new-format deploys`);
for (const [host, document] of Object.entries(on))
  if (deployNote(document).length !== 2)
    problems.push(
      `${host}: with the new format on, its two deploy operations do not both tell of new-format deploys`,
    );

if (problems.length > 0) {
  console.error(
    `With the new format off, the published API documents differ from ${reference.from}, recorded in scripts/apps-off-document-reference.json:\n${problems.map((problem) => `  ${problem}`).join("\n")}\nIf the change is meant, record it with an accepted change and run bun scripts/check-apps-off-document.ts --write.`,
  );
  process.exit(1);
}
console.log(
  `With the new format off, local's, self-host's and Cloud's API documents are, operation by operation and schema by schema, those of ${reference.from}; none names the records API.${pending.length === 0 ? "" : ` Awaiting a ruling, recorded under pending: ${pending.join("; ")}.`}`,
);
