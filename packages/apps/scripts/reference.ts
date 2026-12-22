import ts from "typescript-5";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const workspace = resolve(root, "..").split("\\").join("/") + "/";
const modules = {
  ".": "tools.md",
  "./client": "ui.md",
  "./react": "ui.md",
  "./operations/approval": "tools.md",
  "./browser": "integrations.md",
  "./mcp": "integrations.md",
  "./graphql": "integrations.md",
  "./openapi": "integrations.md",
  "./skills": "tools.md",
};
const hostModules = new Set([
  "./contracts",
  "./host",
  "./effect",
  "./mcp/effect",
  "./ui/contracts",
  "./ui/auth",
  "./ui/serving",
  "./ui/auth/contracts",
  "./storage/facet",
  "./skills/effect",
]);
const methods = [
  ["ManagedBrowserPage", "src/browser.ts", "ManagedBrowserPage", "integrations.md"],
  ["AppCache", "src/contracts/cache.ts", "AppCache", "tools.md"],
  ["OptimisticLocalStore", "src/contracts/optimistic.ts", "OptimisticLocalStore", "ui.md"],
  ["AppMutation", "src/contracts/optimistic.ts", "AppMutation", "ui.md"],
  ["Schema", "src/implementation/schema.ts", "Schema", "tools.md"],
  ["Sql", "src/contracts/sql.ts", "Sql", "storage.md"],
  ["SqlReader", "src/contracts/sql.ts", "SqlReader", "storage.md"],
  ["SqlCursor", "src/contracts/sql.ts", "SqlCursor", "storage.md"],
  ["Provider", "src/contracts/provider.ts", "Provider", "accounts.md"],
  ["WorkflowStep", "src/contracts/workflows.ts", "WorkflowStep", "workflows.md"],
  ["WorkflowControls", "src/contracts/workflows.ts", "WorkflowControls", "workflows.md"],
  ["AppContext", "src/contracts/app.ts", "BoundContext", "tools.md"],
] as const;
type Kind = "function" | "method" | "type" | "class" | "value";
const flags =
  ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
const nodeFlags =
  ts.NodeBuilderFlags.NoTruncation |
  ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope |
  ts.NodeBuilderFlags.IgnoreErrors;

export async function generateFrameworkReference() {
  const manifest: { version: string; exports: Record<string, string> } = JSON.parse(
    await readFile(resolve(root, "package.json"), "utf8"),
  );
  const subpaths = Object.keys(manifest.exports).filter((key) => !key.endsWith(".json"));
  const unclassified = [
    ...subpaths.filter((key) => !Object.hasOwn(modules, key) && !hostModules.has(key)),
    ...[...Object.keys(modules), ...hostModules].filter((key) => !subpaths.includes(key)),
  ];
  if (unclassified.length)
    throw new Error(`Classify apps package subpaths for the reference: ${unclassified.join(", ")}`);
  const authorModules = Object.entries(modules).map(([key, docs]) => {
    const file = manifest.exports[key];
    if (!file) throw new Error(`Missing framework entry point: ${key}`);
    return { module: key === "." ? "apps" : `apps/${key.slice(2)}`, file, docs };
  });
  const exampleDirectory = resolve(root, "../../playground/demo-apps/live-inbox");
  const examplePaths = [
    "index.ts",
    "schema.ts",
    "migrations/0001_messages.sql",
    "ui/main.tsx",
    "ui/index.html",
    "ui/style.css",
    "ui/assets.d.ts",
    "package.json",
  ];
  const deployable = (content: string) => {
    const { name, type, dependencies, devDependencies } = JSON.parse(content);
    const types = Object.entries(devDependencies).filter(([dependency]) =>
      dependency.startsWith("@types/"),
    );
    return `${JSON.stringify(
      {
        name,
        private: true,
        type,
        dependencies: { apps: manifest.version, ...dependencies },
        devDependencies: Object.fromEntries(types),
      },
      null,
      2,
    )}\n`;
  };
  const exampleFiles = await Promise.all(
    examplePaths.map(async (path) => {
      const content = await readFile(resolve(exampleDirectory, path), "utf8");
      return { path, content: path === "package.json" ? deployable(content) : content };
    }),
  );
  const program = ts.createProgram(
    [
      ...authorModules.map(({ file }) => resolve(root, file)),
      ...methods.map(([, file]) => resolve(root, file)),
      ...examplePaths
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => resolve(exampleDirectory, file)),
    ],
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      noEmit: true,
    },
  );
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length)
    throw new Error(
      ts.formatDiagnostics(diagnostics, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (file) => file,
        getNewLine: () => "\n",
      }),
    );
  const checker = program.getTypeChecker();
  const sourceModule = (file: string) => {
    const source = program.getSourceFile(resolve(root, file));
    const symbol = source && checker.getSymbolAtLocation(source);
    if (!symbol) throw new Error(`Missing reference module: ${file}`);
    if (!source.fileName.startsWith(workspace))
      throw new Error(`Reference module ${source.fileName} is outside the workspace ${workspace}`);
    return { source, exports: checker.getExportsOfModule(symbol) };
  };
  const resolveAlias = (symbol: ts.Symbol) =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const bodies = (declaration: ts.Declaration) =>
    (ts.isClassDeclaration(declaration) ? declaration.members : [])
      .flatMap((member) =>
        (ts.isMethodDeclaration(member) ||
          ts.isConstructorDeclaration(member) ||
          ts.isAccessor(member) ||
          ts.isClassStaticBlockDeclaration(member)) &&
        member.body
          ? [member.body]
          : [],
      )
      .sort((a, b) => b.getStart() - a.getStart());
  const declarationText = (declaration: ts.Declaration) => {
    const start = declaration.getStart();
    let source = declaration.getText();
    for (const body of bodies(declaration))
      source =
        source.slice(0, body.getStart() - start).trimEnd() +
        ";" +
        source.slice(body.getEnd() - start);
    return source;
  };
  const qualifier = (node: ts.Node, parent: ts.Node) =>
    (ts.isQualifiedName(parent) && parent.left === node) ||
    (ts.isPropertyAccessExpression(parent) && parent.expression === node);
  const named = (id: string, node: ts.Node | undefined, skipped: ReadonlyArray<ts.Node> = []) => {
    if (!node) throw new Error(`Cannot print framework declaration: ${id}`);
    const found = new Set<ts.Symbol>();
    const visit = (child: ts.Node, parent?: ts.Node) => {
      if (skipped.includes(child)) return;
      if (ts.isIdentifier(child) && !(parent && qualifier(child, parent))) {
        const symbol =
          child.pos < 0
            ? (child as ts.Identifier & { readonly symbol?: ts.Symbol }).symbol
            : checker.getSymbolAtLocation(child);
        if (symbol !== undefined) found.add(resolveAlias(symbol));
        else if (!parent || !("name" in parent) || parent.name !== child)
          throw new Error(
            `Reference ${id}: TypeScript ${ts.version} gave no symbol for \`${ts.idText(child)}\` ` +
              `(${child.pos < 0 ? "printed" : "source"} ${parent && ts.SyntaxKind[parent.kind]}), so its related ` +
              `types cannot be linked. Update the symbol lookup in packages/apps/scripts/reference.ts.`,
          );
      }
      ts.forEachChild(child, (grandchild) => visit(grandchild, child));
    };
    visit(node, undefined);
    return found;
  };
  const describe = (id: string, symbol: ts.Symbol, kind: Kind, type: ts.Type) => {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!declaration) throw new Error(`Missing declaration: ${id}`);
    const callable = kind === "function" || kind === "method";
    const callSignatures = callable ? checker.getSignaturesOfType(type, ts.SignatureKind.Call) : [];
    const signatures = callSignatures.map((signature) =>
      checker.signatureToString(signature, declaration, flags),
    );
    const definition =
      kind === "type" || kind === "class"
        ? declarationText(declaration)
        : kind === "value"
          ? `const ${symbol.name}: ${checker.typeToString(type, declaration, flags)}`
          : undefined;
    const names =
      kind === "type" || kind === "class"
        ? named(id, declaration, bodies(declaration))
        : kind === "value"
          ? named(id, checker.typeToTypeNode(type, declaration, nodeFlags))
          : new Set(
              callSignatures.flatMap((signature) => [
                ...named(
                  id,
                  checker.signatureToSignatureDeclaration(
                    signature,
                    ts.SyntaxKind.CallSignature,
                    declaration,
                    nodeFlags | ts.NodeBuilderFlags.WriteTypeParametersInQualifiedName,
                  ),
                ),
              ]),
            );
    return {
      names,
      kind,
      summary: ts.displayPartsToString(symbol.getDocumentationComment(checker)),
      signatures,
      ...(definition === undefined ? {} : { definition }),
      tags: symbol.getJsDocTags(checker).map((tag) => ({
        name: tag.name,
        text: ts.displayPartsToString(tag.text),
      })),
      source: relative(resolve(root, ".."), declaration.getSourceFile().fileName)
        .split("\\")
        .join("/"),
    };
  };
  type Description = ReturnType<typeof describe>;
  const ids = new Map<ts.Symbol, Array<string>>();
  type Reference = { symbol: ts.Symbol; description: Description; docs: string };
  const records = new Map<string, Reference>();
  const add = (id: string, symbol: ts.Symbol, description: Description, docs: string) => {
    ids.set(symbol, [...(ids.get(symbol) ?? []), id]);
    records.set(id, { symbol, description, docs });
  };
  const addMethods = (name: string, type: ts.Type, docs: string) => {
    for (const property of checker.getPropertiesOfType(type)) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0];
      if (!declaration) continue;
      const member = checker.getTypeOfSymbolAtLocation(property, declaration);
      if (checker.getSignaturesOfType(member, ts.SignatureKind.Call).length) {
        const id = `${name}.${checker.symbolToString(property)}`;
        add(id, property, describe(id, property, "method", member), docs);
      }
    }
  };
  const classify = (id: string, symbol: ts.Symbol): [Kind, ts.Type] => {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!declaration) throw new Error(`Missing declaration: ${id}`);
    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    if (checker.getSignaturesOfType(type, ts.SignatureKind.Call).length) return ["function", type];
    if (symbol.flags & ts.SymbolFlags.Class) return ["class", type];
    if (symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias))
      return ["type", checker.getDeclaredTypeOfSymbol(symbol)];
    if (symbol.flags & ts.SymbolFlags.Variable) return ["value", type];
    throw new Error(`Unclassified framework export: ${id}`);
  };
  for (const { module, file, docs } of authorModules) {
    for (const exported of sourceModule(file).exports) {
      const id = `${module}.${exported.name}`;
      const symbol = resolveAlias(exported);
      const [kind, type] = classify(id, symbol);
      const description = describe(id, symbol, kind, type);
      if (description.summary === "") throw new Error(`Document framework export: ${id}`);
      add(id, symbol, description, docs);
      if (exported.name === "createAppClient") {
        const [signature] = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
        if (!signature) throw new Error(`Expected a callable framework export: ${id}`);
        addMethods("AppClient", checker.getReturnTypeOfSignature(signature), docs);
      }
    }
  }
  for (const [name, file, exported, docs] of methods) {
    const symbol = sourceModule(file).exports.find((symbol) => symbol.name === exported);
    if (!symbol) throw new Error(`Missing method contract: ${name}`);
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    addMethods(name, type, docs);
    add(name, symbol, describe(name, symbol, "type", type), docs);
  }
  const closure = new Map<ts.Symbol, Reference>();
  const pending = [...records.values()];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { docs, description } = next;
    for (const symbol of description.names) {
      const target = symbol.valueDeclaration ?? symbol.declarations?.[0];
      if (target === undefined || ids.has(symbol) || closure.has(symbol)) continue;
      const file = target.getSourceFile().fileName;
      const statement = ts.isVariableDeclaration(target) ? target.parent.parent : target;
      if (
        !file.startsWith(workspace) ||
        file.includes("/node_modules/") ||
        !ts.isSourceFile(statement.parent)
      )
        continue;
      const [kind, type] = classify(symbol.name, symbol);
      if (type.flags & ts.TypeFlags.ESSymbolLike) continue;
      const referenced = { symbol, description: describe(symbol.name, symbol, kind, type), docs };
      closure.set(symbol, referenced);
      pending.push(referenced);
    }
  }
  const spelled = new Map<string, number>();
  for (const name of [
    ...[...records.keys()].map((id) => id.slice(id.lastIndexOf(".") + 1)),
    ...[...closure.keys()].map((symbol) => symbol.name),
  ])
    spelled.set(name, (spelled.get(name) ?? 0) + 1);
  for (const [symbol, { description, docs }] of closure)
    add(
      spelled.get(symbol.name) === 1 ? symbol.name : `${symbol.name}@${description.source}`,
      symbol,
      description,
      docs,
    );
  const sorted = [...records].sort(([a], [b]) => a.localeCompare(b));
  const entries = sorted.map(
    ([
      id,
      {
        symbol,
        description: { names, ...described },
        docs,
      },
    ]) => {
      const linked = new Set(
        [...names].filter((name) => name !== symbol).flatMap((name) => ids.get(name) ?? []),
      );
      const owner = id.split(".").slice(0, -1).join(".");
      const related = sorted
        .filter(
          ([
            candidate,
            {
              description: { kind },
            },
          ]) =>
            (kind === "type" || kind === "class") &&
            candidate !== id &&
            (linked.has(candidate) || candidate === owner),
        )
        .map(([candidate]) => candidate);
      return {
        symbol: id,
        ...described,
        docs,
        related,
        examples: ["tools.md", "ui.md", "storage.md"].includes(docs) ? ["live-inbox"] : [],
      };
    },
  );
  const sourceHash = createHash("sha256");
  for (const source of program
    .getSourceFiles()
    .filter(
      (source) =>
        !source.isDeclarationFile &&
        source.fileName.startsWith(workspace) &&
        !source.fileName.includes("node_modules"),
    )
    .sort((a, b) => a.fileName.localeCompare(b.fileName))) {
    sourceHash
      .update(relative(resolve(root, ".."), source.fileName).split("\\").join("/"))
      .update("\0")
      .update(source.text)
      .update("\0");
  }
  sourceHash.update(JSON.stringify(exampleFiles));
  return {
    version: manifest.version,
    digest: sourceHash.digest("hex"),
    entries,
    examples: [{ id: "live-inbox", title: "React UI with live app storage", files: exampleFiles }],
  };
}
