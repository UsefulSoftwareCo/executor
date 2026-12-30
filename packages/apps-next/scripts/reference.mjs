import ts from "typescript-5";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const workspace = resolve(root, "../..");
const output = join(
  workspace,
  "packages/app-templates/executor/apps-next-framework-reference.gen.json",
);

const modules = {
  ".": undefined,
  "./page": "page.md",
  "./desktop": "page.md",
  "./testing": "testing.md",
  "./preview": "page.md",
  "./entry": "deploy.md",
  "./source": "data.md",
  "./openapi": "mcp.md",
  "./graphql": "mcp.md",
  "./skills": "mcp.md",
};
const providerDocs = "accounts.md";
const hostModules = new Set(["./contract", "./runtime", "./theme.css", "./package.json"]);
const namespaceDocs = {
  Session: "identity.md",
  App: "SKILL.md",
  Accounts: "accounts.md",
  Provider: "accounts.md",
  Settings: "accounts.md",
  Access: "identity.md",
  Http: "identity.md",
  Ask: "mcp.md",
  Changes: "page.md",
  Mcp: "mcp.md",
  McpServer: "mcp.md",
  RemoteMcp: "mcp.md",
  Parts: "mcp.md",
  Skills: "mcp.md",
  Webhooks: "webhooks.md",
};

const flags =
  ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

const files = async (directory, base = directory) =>
  (
    await Promise.all(
      (await readdir(directory, { withFileTypes: true })).map(async (entry) => {
        if (entry.name === "node_modules") return [];
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return files(path, base);
        return entry.name.endsWith(".test.ts") ? [] : [relative(base, path)];
      }),
    )
  )
    .flat()
    .sort();

export async function generateFrameworkReference() {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const subpaths = Object.keys(manifest.exports).flatMap((key) =>
    key === "./providers/*" ? [] : [key],
  );
  const unclassified = subpaths.filter(
    (key) => !Object.hasOwn(modules, key) && !hostModules.has(key),
  );
  if (unclassified.length > 0)
    throw new Error(`Classify apps 2 subpaths for the reference: ${unclassified.join(", ")}`);
  const providers = (await readdir(join(root, "src/providers")))
    .filter((file) => file.endsWith(".ts"))
    .sort()
    .map((file) => ({
      module: `apps/providers/${file.replace(/\.ts$/u, "")}`,
      file: join(root, "src/providers", file),
      docs: providerDocs,
    }));
  const authorModules = [
    ...Object.entries(modules)
      .filter(([key]) => subpaths.includes(key))
      .map(([key, docs]) => ({
        module: key === "." ? "apps" : `apps/${key.slice(2)}`,
        file: join(root, manifest.exports[key]),
        docs,
      })),
    ...providers,
  ];
  const templateDirectory = join(root, "template");
  const templateFiles = await Promise.all(
    (await files(templateDirectory)).map(async (path) => ({
      path: path.split("\\").join("/"),
      content: await readFile(join(templateDirectory, path), "utf8"),
    })),
  );
  const program = ts.createProgram(
    authorModules.map(({ file }) => file),
    {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      exactOptionalPropertyTypes: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      types: ["node", "@cloudflare/workers-types"],
    },
  );
  const checker = program.getTypeChecker();
  const text = (parts) => ts.displayPartsToString(parts);
  const resolveAlias = (symbol) =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const isNamespace = (symbol) =>
    (symbol.flags & ts.SymbolFlags.ValueModule) !== 0 &&
    symbol.declarations?.some((declaration) => ts.isSourceFile(declaration)) === true;
  const entries = [];
  const describe = (id, symbol, docs) => {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (declaration === undefined) throw new Error(`Missing declaration: ${id}`);
    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    const calls = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
    const kind =
      symbol.flags & ts.SymbolFlags.Class
        ? "class"
        : symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)
          ? "type"
          : calls.length > 0
            ? "function"
            : "value";
    const definition =
      kind === "type" || kind === "class"
        ? declaration.getText()
        : kind === "value"
          ? `const ${symbol.name}: ${checker.typeToString(type, declaration, flags)}`
          : undefined;
    entries.push({
      symbol: id,
      kind,
      summary: text(symbol.getDocumentationComment(checker)),
      signatures: calls.map((signature) =>
        checker.signatureToString(signature, declaration, flags),
      ),
      ...(definition === undefined ? {} : { definition }),
      tags: symbol.getJsDocTags(checker).map((tag) => ({ name: tag.name, text: text(tag.text) })),
      docs,
      source: relative(workspace, declaration.getSourceFile().fileName).split("\\").join("/"),
      related: [],
      examples: ["template"],
    });
  };
  for (const { module, file, docs } of authorModules) {
    const source = program.getSourceFile(file);
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    if (moduleSymbol === undefined) throw new Error(`Missing reference module: ${file}`);
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const symbol = resolveAlias(exported);
      const id = `${module}.${exported.name}`;
      if (isNamespace(symbol)) {
        const pageOf = docs ?? namespaceDocs[exported.name];
        if (pageOf === undefined)
          throw new Error(`Name the skill page for apps 2's ${id} in scripts/reference.mjs`);
        for (const member of checker.getExportsOfModule(symbol))
          describe(`${id}.${member.name}`, resolveAlias(member), pageOf);
      } else describe(id, symbol, docs ?? "SKILL.md");
    }
  }
  entries.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const kinds = new Map(entries.map((entry) => [entry.symbol, entry.kind]));
  const byName = new Map();
  for (const entry of entries) {
    const name = entry.symbol.split(".").at(-1);
    if (["type", "class"].includes(entry.kind))
      byName.set(name, [...(byName.get(name) ?? []), entry.symbol]);
  }
  const namespaceOf = (symbol) => symbol.split(".").slice(0, -1).join(".");
  for (const entry of entries) {
    const said = [...entry.signatures, entry.definition ?? ""].join("\n");
    entry.related = [...byName].flatMap(([name, symbols]) => {
      if (!new RegExp(`\\b${name}\\b`, "u").test(said)) return [];
      const near = symbols.filter((symbol) => namespaceOf(symbol) === namespaceOf(entry.symbol));
      return (near.length > 0 ? near : symbols.length === 1 ? symbols : []).filter(
        (symbol) => symbol !== entry.symbol && kinds.has(symbol),
      );
    });
  }
  const examples = [{ id: "template", title: "The starting app", files: templateFiles }];
  const digest = createHash("sha256").update(JSON.stringify({ entries, examples })).digest("hex");
  return {
    version: manifest.version,
    digest,
    entries,
    examples,
  };
}

/** What differs between the kept reference and the generated one, its first few entries and files. */
const differences = (keptText, generatedText) => {
  const parse = (value) => {
    try {
      return JSON.parse(value);
    } catch {
      return { entries: [], examples: [] };
    }
  };
  const kept = parse(keptText);
  const generated = parse(generatedText);
  const lines = [];
  const bySymbol = (reference) =>
    new Map((reference.entries ?? []).map((entry) => [entry.symbol, entry]));
  const keptEntries = bySymbol(kept);
  const generatedEntries = bySymbol(generated);
  for (const symbol of [...new Set([...keptEntries.keys(), ...generatedEntries.keys()])].sort()) {
    const before = keptEntries.get(symbol);
    const after = generatedEntries.get(symbol);
    if (before === undefined) lines.push(`+ entry ${symbol}`);
    else if (after === undefined) lines.push(`- entry ${symbol}`);
    else
      for (const field of new Set([...Object.keys(before), ...Object.keys(after)]))
        if (JSON.stringify(before[field]) !== JSON.stringify(after[field]))
          lines.push(
            `~ ${symbol}.${field}\n    kept:      ${JSON.stringify(before[field]).slice(0, 400)}\n    generated: ${JSON.stringify(after[field]).slice(0, 400)}`,
          );
    if (lines.length >= 8) break;
  }
  const filesOf = (reference) =>
    new Map(
      (reference.examples ?? []).flatMap((example) =>
        (example.files ?? []).map((file) => [`${example.id}/${file.path}`, file.content]),
      ),
    );
  const keptFiles = filesOf(kept);
  const generatedFiles = filesOf(generated);
  for (const path of [...new Set([...keptFiles.keys(), ...generatedFiles.keys()])].sort())
    if (keptFiles.get(path) !== generatedFiles.get(path))
      lines.push(
        `~ example file ${path}: ${keptFiles.has(path) ? `${keptFiles.get(path).length} chars` : "absent"} kept, ${generatedFiles.has(path) ? `${generatedFiles.get(path).length} chars` : "absent"} generated`,
      );
  for (const field of ["version", "digest"])
    if (kept[field] !== generated[field])
      lines.push(`~ ${field}: kept ${kept[field]}, generated ${generated[field]}`);
  return lines.slice(0, 20).join("\n");
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = JSON.stringify(await generateFrameworkReference(), null, 1) + "\n";
  if (process.argv.includes("--check")) {
    const kept = await readFile(output, "utf8").catch(() => "");
    if (kept !== text)
      throw new Error(
        `${relative(workspace, output)} is out of date with apps 2's exports: run bun run --cwd packages/apps-next reference\n${differences(kept, text)}`,
      );
    console.log(`${relative(workspace, output)} is current`);
  } else {
    await writeFile(output, text);
    console.log(`Wrote ${relative(workspace, output)}`);
  }
}
