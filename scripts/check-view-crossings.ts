import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import ts from "typescript-5";
import { fixtures } from "./check-view-crossings-fixtures.ts";

const crossings = [
  {
    file: "apps/hosted/cloud/src/apps-control.ts",
    sites: [
      {
        serves: "Cloud's AppsControl Worker: the dashboard API it answers for new-format apps",
        gate: "none",
      },
    ],
  },
  {
    file: "apps/hosted/cloud/src/implementation/api-apps.ts",
    sites: [
      {
        serves: "Cloud's Api Worker with the platform on: HostedExecutor for every API route",
        gate: "none",
      },
      {
        serves:
          "Cloud's Api Worker with the platform on: the dashboard view one handler runs under",
        gate: "none",
      },
    ],
  },
  {
    file: "apps/hosted/self-host/src/implementation/apps-host.ts",
    sites: [
      {
        serves: "Self-host: HostedExecutor for the whole API (routes.ts provides it)",
        gate: "none",
      },
    ],
  },
  {
    file: "apps/local/server/src/implementation/server.ts",
    sites: [
      {
        serves:
          "Local: shown(), the dashboard API's, schedules and app browser handlers, with the new format on",
        gate: "newFormat === undefined :",
      },
      {
        serves: "Local: an app's sign-in on its own address (appAuthentication)",
        gate: "appsPlatform ?",
      },
    ],
  },
  {
    file: "apps/hosted/self-host/testing/served-apps.ts",
    sites: [
      {
        serves: "Self-host's tests: the dashboard view of one app, as the API provides it",
        gate: "none",
      },
    ],
  },
  {
    file: "apps/local/server/testing/served-apps.ts",
    sites: [
      {
        serves: "Local's tests: the declared reads of a running app, through withShownReads",
        gate: "none",
      },
    ],
  },
] as const;

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const grep = (pattern: string) => {
  try {
    return execFileSync("git", ["grep", "-n", "-E", pattern, "--", "apps", "packages"], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\n")
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
};

const options: ts.CompilerOptions = {
  noLib: true,
  types: [],
  noEmit: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  jsx: ts.JsxEmit.ReactJSX,
  target: ts.ScriptTarget.ES2022,
};

const sourceHost = (host: ts.CompilerHost, base: string) => {
  const cache = ts.createModuleResolutionCache(base, (name) => name, options);
  host.resolveModuleNameLiterals = (literals, containing, redirected, settings) =>
    literals.map((literal) => {
      const resolved = ts.resolveModuleName(
        literal.text,
        containing,
        settings,
        host,
        cache,
        redirected,
      );
      return resolved.resolvedModule?.resolvedFileName.includes("/node_modules/") === false
        ? resolved
        : { resolvedModule: undefined };
    });
  return host;
};

const referenceOf = (checker: ts.TypeChecker, node: ts.Identifier) => {
  const parent = node.parent;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isNamespaceExport(parent) ||
    ts.isImportEqualsDeclaration(parent)
  )
    return undefined;
  if (ts.isShorthandPropertyAssignment(parent))
    return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isPropertyAccessExpression(parent) && parent.name !== node) return undefined;
  if (ts.isPropertyAccessExpression(parent)) return checker.getSymbolAtLocation(node);
  if ("name" in parent && parent.name === node) return undefined;
  if (ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent)) return undefined;
  return checker.getSymbolAtLocation(node);
};

const crossingsIn = (
  program: ts.Program,
  base: string,
  declaredIn: string,
  name: string,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const checker = program.getTypeChecker();
  const declaring = program.getSourceFile(declaredIn);
  const module = declaring === undefined ? undefined : checker.getSymbolAtLocation(declaring);
  const target =
    module === undefined
      ? undefined
      : checker.getExportsOfModule(module).find((symbol) => symbol.name === name);
  if (target === undefined) throw new Error(`${relative(base, declaredIn)} exports no ${name}`);
  const resolve = (symbol: ts.Symbol | undefined) =>
    symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const sources = program.getSourceFiles().filter((file) => !file.isDeclarationFile);
  const names = new Set([name]);
  const named = (node: ts.Node): void => {
    if (
      (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) &&
      resolve(checker.getSymbolAtLocation(node.name)) === target
    )
      names.add(node.name.text);
    ts.forEachChild(node, named);
  };
  for (const file of sources) named(file);
  const found = new Map<string, Array<string>>();
  for (const file of sources) {
    const key = relative(base, file.fileName);
    const visit = (node: ts.Node): void => {
      if (
        ts.isIdentifier(node) &&
        names.has(node.text) &&
        resolve(referenceOf(checker, node)) === target
      )
        found.set(key, [...(found.get(key) ?? []), gateOf(node, file)]);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
};

const gateOf = (node: ts.Node, file: ts.SourceFile): string => {
  let child: ts.Node = node;
  for (let parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    if (ts.isConditionalExpression(parent) && child !== parent.condition)
      return `${parent.condition.getText(file)} ${child === parent.whenTrue ? "?" : ":"}`;
    if (ts.isIfStatement(parent) && child !== parent.expression)
      return `${parent.expression.getText(file)} ${child === parent.thenStatement ? "?" : ":"}`;
    if (ts.isFunctionLike(parent) || ts.isSourceFile(parent)) return "none";
  }
  return "none";
};

const fixtureBase = join(root, ".view-crossings-fixture");
const wrong = fixtures.flatMap((fixture) => {
  const files = new Map(
    Object.entries(fixture.files).map(([file, text]) => [join(fixtureBase, file), text]),
  );
  const host = sourceHost(ts.createCompilerHost(options), fixtureBase);
  host.fileExists = (file) => files.has(file);
  host.readFile = (file) => files.get(file);
  host.directoryExists = (directory) => directory === fixtureBase;
  host.realpath = (file) => file;
  host.getSourceFile = (file, language) => {
    const text = files.get(file);
    return text === undefined ? undefined : ts.createSourceFile(file, text, language);
  };
  const program = ts.createProgram({ rootNames: [...files.keys()], options, host });
  const found = crossingsIn(
    program,
    fixtureBase,
    join(fixtureBase, "executor.ts"),
    "viewAsExecutor",
  );
  const expected = JSON.stringify(Object.entries(fixture.crossings).toSorted());
  const actual = JSON.stringify([...found].map(([file, gates]) => [file, gates]).toSorted());
  return actual === expected ? [] : [`${fixture.name}: expected ${expected}, found ${actual}`];
});
if (wrong.length > 0) {
  console.error(
    [
      "The view crossing check is wrong about these fixtures (scripts/check-view-crossings-fixtures.ts):",
      ...wrong.map((problem) => `  ${problem}`),
    ].join("\n"),
  );
  process.exit(1);
}

const sources = execFileSync("git", ["ls-files", "--", "apps", "packages"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => /\.(?:ts|tsx|mts)$/u.test(file) && !file.endsWith(".d.ts"))
  .map((file) => join(root, file));
const found = crossingsIn(
  ts.createProgram({
    rootNames: sources,
    options,
    host: sourceHost(ts.createCompilerHost(options), root),
  }),
  root,
  join(root, "packages/apps-host/src/node/executor.ts"),
  "viewAsExecutor",
);
const problems: Array<string> = [];
const listed = new Map<string, ReadonlyArray<string>>(
  crossings.map((entry) => [entry.file, entry.sites.map((site) => site.gate)]),
);
const named = (gates: ReadonlyArray<string>) =>
  gates.length === 0 ? "none" : gates.map((gate) => `[${gate}]`).join(", ");
for (const [file, gates] of found) {
  const expected = listed.get(file) ?? [];
  if (JSON.stringify(gates) !== JSON.stringify(expected))
    problems.push(
      `${file} crosses from an app view into an Executor under the gates ${named(gates)}; scripts/check-view-crossings.ts lists ${named(expected)}`,
    );
}
for (const [file, gates] of listed)
  if (!found.has(file)) problems.push(`${file} is listed with ${named(gates)} but has no crossing`);
for (const line of grep("as unknown as Executor([^[A-Za-z]|$)"))
  if (!line.startsWith("packages/apps-host/src/node/executor.ts:"))
    problems.push(
      `${line.slice(0, line.indexOf(":", line.indexOf(":") + 1))} casts to Executor without viewAsExecutor`,
    );

if (problems.length > 0) {
  console.error(
    [
      "An app view stands in for an Executor only through viewAsExecutor, at the sites scripts/check-view-crossings.ts lists with what each serves:",
      ...problems.map((problem) => `  ${problem}`),
    ].join("\n"),
  );
  process.exit(1);
}
console.log(
  `Every crossing from an app view into an Executor is listed: ${[...listed.values()].reduce((sum, gates) => sum + gates.length, 0)} sites, each under its listed gate (the check counts ${fixtures.length} fixtures right).`,
);
