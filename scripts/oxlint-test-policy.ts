import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { definePlugin, defineRule, type ESTree } from "@oxlint/plugins";
import ts from "typescript-5";
import { invariants } from "../policy/src/invariants.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const runner = new Set(["@effect/vitest", "vitest"]);
const harness = "@executor-js/lab";
const declarations = "@executor-js/test-policy";
const isLanguage = (source: string) => source === "effect" || source.startsWith("effect/");

const allowedSummary =
  "A test file may import the harness (@executor-js/lab), its declarations (its sibling .verifies.ts and @executor-js/test-policy), the runner's expect (@effect/vitest, vitest), effect, and contract modules: an @executor-js export that resolves under src/contracts/ and re-exports only contracts.";

const repoPath = (file: string) => relative(root, file).split("\\").join("/");

const resolveFrom = (from: string, source: string): string | undefined => {
  try {
    if (source.startsWith(".")) {
      const candidate = resolve(dirname(from), source);
      return existsSync(candidate) ? realpathSync(candidate) : undefined;
    }
    return realpathSync(createRequire(from).resolve(source));
  } catch {
    return undefined;
  }
};

const reexportedSources = (file: string): ReadonlyArray<string> => {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const imported = new Map<string, string>();
  const found: Array<string> = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const from = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause === undefined || clause.isTypeOnly) continue;
      if (clause.name !== undefined) imported.set(clause.name.text, from);
      const bindings = clause.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings))
        imported.set(bindings.name.text, from);
      if (bindings !== undefined && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (!element.isTypeOnly) imported.set(element.name.text, from);
    }
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      if (statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier))
        found.push(statement.moduleSpecifier.text);
      else if (statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause))
        for (const element of statement.exportClause.elements) {
          const local = (element.propertyName ?? element.name).text;
          const from = imported.get(local);
          if (from !== undefined && !element.isTypeOnly) found.push(from);
        }
    }
    if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
      const from = imported.get(statement.expression.text);
      if (from !== undefined) found.push(from);
    }
  }
  return found;
};

const isContractFile = (file: string) => /\/src\/contracts\//u.test(file);
const isHarnessFile = (file: string) => repoPath(file).startsWith("lab/src/");

const reachesImplementation = (
  start: string,
  allowed: (file: string) => boolean,
): ReadonlyArray<string> | undefined => {
  const seen = new Set<string>();
  const walk = (file: string, chain: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
    if (seen.has(file)) return undefined;
    seen.add(file);
    if (!allowed(file)) return [...chain, repoPath(file)];
    for (const source of reexportedSources(file)) {
      if (!source.startsWith(".") && !source.startsWith("@executor-js/")) continue;
      const target = resolveFrom(file, source);
      if (target === undefined) return [...chain, repoPath(file), `${source} (unresolved)`];
      const found = walk(target, [...chain, repoPath(file)]);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return walk(start, []);
};

const verdicts = new Map<string, string | undefined>();

const refusal = (file: string, source: string): string | undefined => {
  const path = repoPath(file);
  const base =
    path
      .split("/")
      .at(-1)
      ?.replace(/\.(?:test|verifies)\.ts$/u, "") ?? "";
  if (path.endsWith(".test.ts") && source === `./${base}.verifies.ts`) return undefined;
  if (source === declarations || isLanguage(source)) return undefined;
  const stated: ReadonlyArray<{ readonly file: string; readonly imports: ReadonlyArray<string> }> =
    Object.values(invariants);
  if (stated.some((entry) => entry.file === path && entry.imports.includes(source)))
    return undefined;
  if (path.endsWith(".verifies.ts"))
    return `${source} is not allowed in a declarations file; it imports only types from ${declarations}.`;
  if (runner.has(source)) return undefined;
  const key = `${path}\0${source}`;
  if (verdicts.has(key)) return verdicts.get(key);
  const verdict = ((): string | undefined => {
    if (source === harness) {
      const target = resolveFrom(file, source);
      if (target === undefined) return `${source} cannot be resolved from ${path}.`;
      const leak = reachesImplementation(target, isHarnessFile);
      return leak === undefined
        ? undefined
        : `${source} re-exports product code (${leak.join(" → ")}); the harness must not hand a test the implementation.`;
    }
    if (source.startsWith("@executor-js/")) {
      const target = resolveFrom(file, source);
      if (target === undefined) return `${source} cannot be resolved from ${path}.`;
      if (!isContractFile(target))
        return `${source} resolves to ${repoPath(target)}, which is implementation, not a contract module under src/contracts/.`;
      const leak = reachesImplementation(target, isContractFile);
      return leak === undefined
        ? undefined
        : `${source} is a contract module but re-exports implementation: ${leak.join(" → ")}.`;
    }
    return `${source} is not a kind of import a test may make.`;
  })();
  verdicts.set(key, verdict);
  return verdict;
};

const sourceOf = (node: ESTree.Node | null | undefined) =>
  node !== null && node !== undefined && node.type === "Literal" && typeof node.value === "string"
    ? node.value
    : undefined;

const throughSurface = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "A test reaches the product only through a public surface, so it imports no implementation.",
    },
    messages: {
      refused:
        "{{reason}} {{summary}} Invariants over pure rules are listed in policy/src/invariants.ts.",
      dynamic: "Tests import statically, so the policy can read what they reach. {{summary}}",
    },
  },
  create: (context) => {
    const check = (node: ESTree.Node, source: string | undefined) => {
      if (source === undefined)
        return context.report({ node, messageId: "dynamic", data: { summary: allowedSummary } });
      const reason = refusal(context.filename, source);
      if (reason !== undefined)
        context.report({ node, messageId: "refused", data: { reason, summary: allowedSummary } });
    };
    return {
      ImportDeclaration(node) {
        check(node, sourceOf(node.source));
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null) check(node, sourceOf(node.source));
      },
      ExportAllDeclaration(node) {
        check(node, sourceOf(node.source));
      },
      ImportExpression(node) {
        check(node, undefined);
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require")
          check(node, undefined);
      },
    };
  },
});

const declaresWhatItVerifies = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Every test is registered through tests(declarations, bodies), so it names what it verifies and ships a break.",
    },
    messages: {
      runnerImport:
        "Only expect comes from {{source}}. Register tests with tests(declarations, bodies) from @executor-js/lab, so each names the behavior, endpoint or invariant it verifies in its .verifies.ts.",
      missing:
        "This test file must import its declarations as the default export of ./{{base}}.verifies.ts and pass them to tests() from @executor-js/lab exactly once.",
      wrongDeclarations:
        "Pass this file's own declarations, the default import of ./{{base}}.verifies.ts, to tests().",
      twice: "Call tests() once per file, with every test of the file in its bodies.",
    },
  },
  create: (context) => {
    const base =
      context.filename
        .split(/[\\/]/u)
        .at(-1)
        ?.replace(/\.test\.ts$/u, "") ?? "";
    let declared: string | undefined;
    let registrar: string | undefined;
    let calls = 0;
    return {
      ImportDeclaration(node) {
        const source = sourceOf(node.source) ?? "";
        if (runner.has(source) && node.importKind !== "type")
          for (const specifier of node.specifiers) {
            const expectOnly =
              specifier.type === "ImportSpecifier" &&
              (specifier.importKind === "type" ||
                (specifier.imported.type === "Identifier" && specifier.imported.name === "expect"));
            if (!expectOnly)
              context.report({ node: specifier, messageId: "runnerImport", data: { source } });
          }
        if (source === `./${base}.verifies.ts`)
          for (const specifier of node.specifiers)
            if (specifier.type === "ImportDefaultSpecifier") declared = specifier.local.name;
        if (source === harness)
          for (const specifier of node.specifiers)
            if (
              specifier.type === "ImportSpecifier" &&
              specifier.imported.type === "Identifier" &&
              specifier.imported.name === "tests"
            )
              registrar = specifier.local.name;
      },
      CallExpression(node) {
        if (registrar === undefined || node.callee.type !== "Identifier") return;
        if (node.callee.name !== registrar) return;
        calls++;
        if (calls > 1) context.report({ node, messageId: "twice" });
        const first = node.arguments[0];
        if (first === undefined || first.type !== "Identifier" || first.name !== declared)
          context.report({ node, messageId: "wrongDeclarations", data: { base } });
      },
      "Program:exit"(node: ESTree.Node) {
        if (declared === undefined || registrar === undefined || calls === 0)
          context.report({ node, messageId: "missing", data: { base } });
      },
    };
  },
});

const browserLaunchers = new Set(["launchBrowser", "openBrowser"]);
const browserEngines = new Set(["chromium", "firefox", "webkit", "_electron"]);
const playwrightModules = new Set(["playwright", "playwright-core", "@playwright/test"]);
const launchCalls = new Set([
  "launch",
  "launchPersistentContext",
  "launchServer",
  "connectOverCDP",
]);

const calleeName = (node: ESTree.Node): string | undefined =>
  node.type === "Identifier"
    ? node.name
    : node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier"
      ? `${calleeName(node.object) ?? ""}.${node.property.name}`
      : undefined;

const noBrowserInTests = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "The in-process suite runs where there is no browser; behavior that needs one is proven by a journey.",
    },
    messages: {
      browser:
        "{{name}} launches a browser. The in-process suite (bun run test) runs where there is no browser, as the gate's tests job does; behavior that needs one is proven by a journey (journeys/test/*.journey.ts). Drive the harness's own code without Chromium, or write a journey.",
    },
  },
  create: (context) => {
    if (repoPath(context.filename).startsWith("journeys/")) return {};
    return {
      ImportDeclaration(node: ESTree.ImportDeclaration) {
        const source = String(node.source.value);
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier" || specifier.imported.type !== "Identifier")
            continue;
          const name = specifier.imported.name;
          if (
            browserLaunchers.has(name) ||
            (playwrightModules.has(source) && browserEngines.has(name))
          )
            context.report({ node: specifier, messageId: "browser", data: { name } });
        }
      },
      CallExpression(node: ESTree.CallExpression) {
        const name = calleeName(node.callee);
        const [engine, call] = name?.split(".").slice(-2) ?? [];
        if (
          engine !== undefined &&
          call !== undefined &&
          browserEngines.has(engine) &&
          launchCalls.has(call)
        )
          context.report({ node: node.callee, messageId: "browser", data: { name: name ?? call } });
      },
    };
  },
});

export default definePlugin({
  meta: { name: "test-policy" },
  rules: {
    "through-surface": throughSurface,
    "declares-what-it-verifies": declaresWhatItVerifies,
    "no-browser-in-tests": noBrowserInTests,
  },
});
