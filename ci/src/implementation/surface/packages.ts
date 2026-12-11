import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript-5";
import { makeTypeLines } from "./type-lines.ts";

const [root, output] = process.argv.slice(2);
if (root === undefined || output === undefined)
  throw new Error("Usage: packages.ts <repository root> <report file>");

type Entry = { readonly file: string; readonly name: string; readonly label: string };

const manifest: { readonly exports: Readonly<Record<string, string>> } = JSON.parse(
  readFileSync(join(root, "packages/apps/package.json"), "utf8"),
);
const appsEntries: ReadonlyArray<Entry> = Object.entries(manifest.exports)
  .filter(([, target]) => target.endsWith(".ts"))
  .map(([subpath, target]) => ({
    file: join(root, "packages/apps", target),
    name: subpath === "." ? "apps" : `apps/${subpath.slice(2)}`,
    label: "apps",
  }));
const sdkEntry: Entry = {
  file: join(root, "packages/sdk/src/index.ts"),
  name: "@executor-js/sdk",
  label: "sdk",
};

const parsed = ts.getParsedCommandLineOfConfigFile(
  join(root, "tsconfig.json"),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  },
);
const options: ts.CompilerOptions = { ...parsed?.options, noEmit: true, plugins: [] };
const program = ts.createProgram(
  [...appsEntries, sdkEntry].map((entry) => entry.file),
  options,
);
const apps = makeTypeLines(program, root);
const sdk = makeTypeLines(program, root);

const entryHeader = (entry: Entry) => `${entry.name}  entry ${relative(root, entry.file)}`;
const appsGroups = appsEntries.map((entry) => ({
  prefix: entry.name,
  header: entryHeader(entry),
  symbols: apps.entryLines(entry.name, entry.file),
}));
const sdkGroup = {
  prefix: sdkEntry.name,
  header: entryHeader(sdkEntry),
  symbols: sdk.entryLines(sdkEntry.name, sdkEntry.file),
};

const machinePath = (line: string) => line.replaceAll(`${root}/`, "");

writeFileSync(
  output,
  JSON.stringify({
    apps: [...appsGroups.map((group) => group.header), ...apps.render(appsGroups, "apps")].map(
      machinePath,
    ),
    sdk: [sdkGroup.header, ...sdk.render([sdkGroup], sdkEntry.name)].map(machinePath),
    entries: appsEntries.length,
  }),
);
