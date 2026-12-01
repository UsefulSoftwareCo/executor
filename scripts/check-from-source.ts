import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect } from "effect";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { releasedKeys } from "./e2e-packaged/released-selection.ts";
import { fixtures } from "./check-from-source-fixtures.ts";

const fromSourceReaders = [
  "apps/hosted/testing/",
  "apps/hosted/self-host/src/implementation/apps-host-bun.ts",
];
const spanReaderHome = join("e2e", "support", "evidence.ts");
const notFollowed = [spanReaderHome, join("e2e", "test-plan.ts")];
const testEntryRoutes = /\/api\/devtools(?:\/|$)/mu;
const needsTestRoutes =
  "it calls /api/devtools, which on self-host only the from-source test entry serves";
const hostProcess = /\/proc(?:\/(?:\d|self\b)|\/?$)/mu;
const needsCollector = "it reads spans through Telemetry, and the released image runs no collector";
const needsHostProcesses =
  "it reads the host's /proc, where a container hides the image's processes";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const readersOf = (name: string) =>
  execFileSync("git", ["grep", "-l", "--fixed-strings", name, "--", "apps", "packages"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((line) => line.length > 0);

const regexMayStart = /[(,=:[!&|?{};+\-*%<>~^]$/u;

const split = (text: string) => {
  let code = "";
  let literals = "";
  let index = 0;
  const depth: Array<number> = [];
  const lastSignificant = () => code.trimEnd().slice(-1);
  const readTemplate = () => {
    while (index < text.length) {
      const char = text[index]!;
      if (char === "\\") {
        literals += text.slice(index, index + 2);
        code += "  ";
        index += 2;
      } else if (char === "`") {
        code += " ";
        index += 1;
        return;
      } else if (char === "$" && text[index + 1] === "{") {
        literals += "\n";
        code += "${";
        index += 2;
        depth.push(0);
        return;
      } else {
        literals += char;
        code += char === "\n" ? "\n" : " ";
        index += 1;
      }
    }
  };
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      const end = text.indexOf("\n", index);
      index = end === -1 ? text.length : end;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end === -1 ? text.length : end + 2;
    } else if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < text.length && text[end] !== char && text[end] !== "\n")
        end += text[end] === "\\" ? 2 : 1;
      literals += text.slice(index + 1, end) + "\n";
      code += `${char}${" ".repeat(Math.max(0, end - index - 1))}${char}`;
      index = end + 1;
    } else if (char === "`") {
      code += " ";
      index += 1;
      readTemplate();
    } else if (char === "/" && (code.trim() === "" || regexMayStart.test(lastSignificant()))) {
      let end = index + 1;
      let inClass = false;
      while (end < text.length && text[end] !== "\n" && (inClass || text[end] !== "/")) {
        if (text[end] === "[") inClass = true;
        if (text[end] === "]") inClass = false;
        end += text[end] === "\\" ? 2 : 1;
      }
      literals += text.slice(index + 1, end) + "\n";
      code += " ".repeat(end + 1 - index);
      index = end + 1;
    } else if (depth.length > 0 && char === "{") {
      depth[depth.length - 1]! += 1;
      code += char;
      index += 1;
    } else if (depth.length > 0 && char === "}") {
      if (depth[depth.length - 1] === 0) {
        depth.pop();
        code += "}";
        index += 1;
        readTemplate();
      } else {
        depth[depth.length - 1]! -= 1;
        code += char;
        index += 1;
      }
    } else {
      code += char;
      index += 1;
    }
  }
  return { code, literals };
};

interface Segment {
  readonly code: string;
  readonly literals: string;
}

interface Binding {
  readonly path: string;
  readonly name: string;
}

interface Module {
  readonly path: string;
  readonly declarations: ReadonlyMap<string, Segment>;
  readonly imports: ReadonlyMap<string, Binding>;
  readonly namespaces: ReadonlyMap<string, string>;
  readonly exports: ReadonlyMap<string, Binding>;
  readonly stars: ReadonlyArray<string>;
  readonly scenarios: ReadonlyMap<string, Segment>;
}

const declarationName =
  /^(?:export\s+)?(?:declare\s+)?(?:const|let|function\*?|class|async\s+function\*?)\s+([A-Za-z_$][\w$]*)/u;
const importStatement = /^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]+)"/u;
const namespaceImport = /^import\s+(?:type\s+)?\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+"(\.[^"]+)"/u;
const exportList = /^export\s+(?:type\s+)?\{([^}]*)\}(?:\s+from\s+"(\.[^"]+)")?/u;
const exportStar = /^export\s+(?:type\s+)?\*\s+from\s+"(\.[^"]+)"/u;
const scenarioTitle = /\bscenarios\.([A-Za-z_$][\w$]*)\.title\b/gu;

const specifiers = (list: string) =>
  list.split(",").flatMap((entry) => {
    const [name, alias] = entry
      .replace(/^\s*type\s+/u, "")
      .split(/\s+as\s+/u)
      .map((part) => part.trim());
    return name === undefined || name.length === 0 ? [] : [{ name, alias: alias ?? name }];
  });

const analyzer = (read: (path: string) => string | undefined) => {
  const modules = new Map<string, Module | undefined>();

  const moduleOf = (path: string): Module | undefined => {
    if (modules.has(path)) return modules.get(path);
    modules.set(path, undefined);
    const text = read(path);
    if (text === undefined) return undefined;
    const lines = text.split("\n");
    const starts = lines.flatMap((line, index) =>
      line.length > 0 && !/^[\s})\]]/u.test(line) ? [index] : [],
    );
    const declarations = new Map<string, Segment>();
    const imports = new Map<string, Binding>();
    const namespaces = new Map<string, string>();
    const exported = new Map<string, Binding>();
    const locals: Array<{ readonly name: string; readonly alias: string }> = [];
    const stars: Array<string> = [];
    const scenarios = new Map<string, Segment>();
    starts.forEach((start, position) => {
      const raw = lines.slice(start, starts[position + 1] ?? lines.length).join("\n");
      const imported = importStatement.exec(raw);
      if (imported !== null) {
        const target = resolve(dirname(path), imported[2]!);
        for (const { name, alias } of specifiers(imported[1]!))
          imports.set(alias, { path: target, name });
        return;
      }
      const namespace = namespaceImport.exec(raw);
      if (namespace !== null) {
        namespaces.set(namespace[1]!, resolve(dirname(path), namespace[2]!));
        return;
      }
      const star = exportStar.exec(raw);
      if (star !== null) {
        stars.push(resolve(dirname(path), star[1]!));
        return;
      }
      const list = exportList.exec(raw);
      if (list !== null) {
        const from = list[2];
        for (const entry of specifiers(list[1]!))
          if (from === undefined) locals.push(entry);
          else exported.set(entry.alias, { path: resolve(dirname(path), from), name: entry.name });
        return;
      }
      const segment = split(raw);
      const declared = declarationName.exec(raw);
      if (declared !== null) declarations.set(declared[1]!, segment);
      const titles = [...raw.matchAll(scenarioTitle)];
      titles.forEach((title, at) => {
        const part = raw.slice(title.index, titles[at + 1]?.index ?? raw.length);
        scenarios.set(title[1]!, split(part));
      });
    });
    for (const { name, alias } of locals) {
      const binding = imports.get(name) ?? (declarations.has(name) ? { path, name } : undefined);
      if (binding !== undefined) exported.set(alias, binding);
    }
    const module = { path, declarations, imports, namespaces, exports: exported, stars, scenarios };
    modules.set(path, module);
    return module;
  };

  const reasons = new Map<string, ReadonlyArray<string>>();

  const needsOf = (module: Module, segment: Segment, seen: Set<string>): ReadonlyArray<string> => {
    const found = new Set<string>();
    if (hostProcess.test(segment.literals)) found.add(needsHostProcesses);
    if (testEntryRoutes.test(segment.literals)) found.add(needsTestRoutes);
    for (const match of segment.code.matchAll(
      /(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?/gu,
    )) {
      const name = match[1]!;
      const member = match[2];
      const imported = module.imports.get(name);
      if (name === "Telemetry" && member !== "layer") {
        const home = imported?.path ?? module.path;
        if (home.endsWith(spanReaderHome) || `${home}.ts`.endsWith(spanReaderHome))
          found.add(needsCollector);
      }
      const namespace = module.namespaces.get(name);
      if (namespace !== undefined && member !== undefined)
        for (const reason of exportNeeds(namespace, member, seen)) found.add(reason);
      else if (imported !== undefined)
        for (const reason of exportNeeds(imported.path, imported.name, seen)) found.add(reason);
      else if (module.declarations.has(name))
        for (const reason of exportNeeds(module.path, name, seen)) found.add(reason);
    }
    return [...found];
  };

  const exportNeeds = (path: string, name: string, seen: Set<string>): ReadonlyArray<string> => {
    const file = [path, `${path}.ts`].find((entry) => moduleOf(entry) !== undefined);
    if (file === undefined || notFollowed.some((entry) => file.endsWith(entry))) return [];
    const key = `${file}#${name}`;
    const known = reasons.get(key);
    if (known !== undefined) return known;
    if (seen.has(key)) return [];
    seen.add(key);
    const module = moduleOf(file)!;
    const declaration = module.declarations.get(name);
    const forwarded = module.exports.get(name);
    const found =
      declaration !== undefined
        ? needsOf(module, declaration, seen)
        : forwarded !== undefined
          ? exportNeeds(forwarded.path, forwarded.name, seen)
          : [...new Set(module.stars.flatMap((star) => exportNeeds(star, name, seen)))];
    seen.delete(key);
    reasons.set(key, found);
    return found;
  };

  const scenarioNeeds = (file: string, key: string) => {
    const module = moduleOf(file);
    const body = module?.scenarios.get(key);
    return module === undefined || body === undefined ? [] : needsOf(module, body, new Set());
  };

  return { scenarioNeeds };
};

const readSource = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const fixtureNeeds = {
  "test routes": needsTestRoutes,
  collector: needsCollector,
  "host processes": needsHostProcesses,
} as const;

const fixtureBase = join(root, ".from-source-fixture");
const wrongFixtures = fixtures.flatMap((fixture) => {
  const files = new Map(
    Object.entries(fixture.files).map(([file, text]) => [join(fixtureBase, file), text]),
  );
  const found = analyzer((path) => files.get(path)).scenarioNeeds(
    join(fixtureBase, fixture.scenario),
    "fixture",
  );
  const expected = fixture.needs.map((need) => fixtureNeeds[need]).toSorted();
  return JSON.stringify(found.toSorted()) === JSON.stringify(expected)
    ? []
    : [`${fixture.name}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`];
});

const program = Effect.gen(function* () {
  if (wrongFixtures.length > 0) {
    yield* Console.error(
      [
        "The from-source check is wrong about these fixtures (scripts/check-from-source-fixtures.ts):",
        ...wrongFixtures.map((line) => `  ${line}`),
      ].join("\n"),
    );
    return yield* Effect.die(new Error(`${wrongFixtures.length} fixtures are judged wrong`));
  }
  process.env.EXECUTOR_E2E_SELF_HOST_RUNTIME = "check-from-source";
  const { scenarios } = yield* Effect.promise(() => import("../e2e/test-plan.ts"));
  const directory = join(root, "e2e", "tests");
  const onlyFromSource = new Map<string, boolean>();
  const unmarked: Array<string> = [];
  const released = new Set(releasedKeys("self-host", Object.keys(scenarios)));
  const source = analyzer(readSource);
  for (const [key, scenario] of Object.entries(scenarios) as Array<
    [
      string,
      {
        readonly file: string;
        readonly targets: Readonly<Record<string, { readonly status: string }>>;
        readonly serverEnvironment?: Readonly<Record<string, string>>;
      },
    ]
  >) {
    if (!released.has(key) || scenario.targets["self-host"]?.status !== "scheduled") continue;
    const found: Array<string> = [...source.scenarioNeeds(join(directory, scenario.file), key)];
    for (const name of Object.keys(scenario.serverEnvironment ?? {})) {
      if (!name.startsWith("EXECUTOR_TEST_")) continue;
      const only =
        onlyFromSource.get(name) ??
        readersOf(name).every((reader) =>
          fromSourceReaders.some((path) => reader.startsWith(path)),
        );
      onlyFromSource.set(name, only);
      if (only) found.push(`its plan entry sets ${name}, which only the from-source entry reads`);
    }
    if (found.length > 0) unmarked.push(`${key} (${scenario.file}): ${found.join("; ")}`);
  }
  if (unmarked.length > 0) {
    yield* Console.error(
      [
        "These self-host scenarios need what only the from-source entry has, but the released-image run takes them (scripts/e2e-packaged/released-selection.ts).",
        'Mark each "self-host": fromSourceOnly(<reason>) in e2e/test-plan.ts:',
        ...unmarked.map((line) => `  ${line}`),
      ].join("\n"),
    );
    return yield* Effect.die(
      new Error(`${unmarked.length} scenarios are not marked fromSourceOnly`),
    );
  }
  yield* Console.log(
    `Every self-host scenario that needs the from-source entry is marked fromSourceOnly (the check judges ${fixtures.length} fixtures right).`,
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
