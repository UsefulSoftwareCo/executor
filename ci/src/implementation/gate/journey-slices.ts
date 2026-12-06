import { posix } from "node:path";

export type SliceSource = { readonly path: string; readonly text: string };

type Token = {
  readonly kind: "id" | "punct" | "string" | "number" | "template" | "regex";
  readonly text: string;
  readonly start: number;
  readonly depth: number;
};

export class UnreadableJourneySource extends Error {}

const keywordsBeforeExpression = new Set([
  "return",
  "typeof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "yield",
  "await",
  "instanceof",
]);

const lex = (path: string, text: string) => {
  const tokens: Array<Token> = [];
  const commentStarts: Array<{ readonly start: number; readonly depth: number }> = [];
  const stack: Array<"(" | "[" | "{" | "${"> = [];
  let index = 0;
  const fail = (why: string): never => {
    const line = text.slice(0, index).split("\n").length;
    throw new UnreadableJourneySource(
      `${path}:${line}: ${why}, so its journeys' admission keys cannot be cut by journey. Format the file (bun run format), or fix the gate's reader in ci/src/implementation/gate/journey-slices.ts.`,
    );
  };
  const regexAllowed = () => {
    const previous = tokens.at(-1);
    if (previous === undefined) return true;
    if (previous.kind === "id") return keywordsBeforeExpression.has(previous.text);
    if (previous.kind !== "punct") return false;
    return !(previous.text === ")" || previous.text === "]" || previous.text === "}");
  };
  const scanTemplate = (start: number) => {
    while (index < text.length) {
      const char = text[index]!;
      if (char === "\\") index += 2;
      else if (char === "`") {
        index += 1;
        tokens.push({
          kind: "template",
          text: text.slice(start, index),
          start,
          depth: stack.length,
        });
        return;
      } else if (char === "$" && text[index + 1] === "{") {
        index += 2;
        tokens.push({
          kind: "template",
          text: text.slice(start, index),
          start,
          depth: stack.length,
        });
        stack.push("${");
        return;
      } else index += 1;
    }
    fail("a template literal never ends");
  };
  while (index < text.length) {
    const char = text[index]!;
    const start = index;
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      commentStarts.push({ start, depth: stack.length });
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      commentStarts.push({ start, depth: stack.length });
      const end = text.indexOf("*/", index + 2);
      if (end < 0) fail("a block comment never ends");
      index = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      index += 1;
      while (index < text.length && text[index] !== char) {
        if (text[index] === "\\") index += 1;
        else if (text[index] === "\n") fail("a string runs past the end of its line");
        index += 1;
      }
      if (index >= text.length) fail("a string never ends");
      index += 1;
      tokens.push({ kind: "string", text: text.slice(start, index), start, depth: stack.length });
      continue;
    }
    if (char === "`") {
      index += 1;
      scanTemplate(start);
      continue;
    }
    if (/[A-Za-z_$]/u.test(char)) {
      const match = /^[A-Za-z_$][\w$]*/u.exec(text.slice(index, index + 256))!;
      index += match[0].length;
      tokens.push({ kind: "id", text: match[0], start, depth: stack.length });
      continue;
    }
    if (/[0-9]/u.test(char)) {
      const match = /^[0-9][\w.]*/u.exec(text.slice(index, index + 256))!;
      index += match[0].length;
      tokens.push({ kind: "number", text: match[0], start, depth: stack.length });
      continue;
    }
    if (char === "/" && regexAllowed()) {
      index += 1;
      let inClass = false;
      while (index < text.length) {
        const next = text[index]!;
        if (next === "\n") fail("a regular expression runs past the end of its line");
        if (next === "\\") index += 1;
        else if (next === "[") inClass = true;
        else if (next === "]") inClass = false;
        else if (next === "/" && !inClass) break;
        index += 1;
      }
      index += 1;
      while (index < text.length && /[a-z]/u.test(text[index]!)) index += 1;
      tokens.push({ kind: "regex", text: text.slice(start, index), start, depth: stack.length });
      continue;
    }
    if (char === "(" || char === "[" || char === "{") {
      tokens.push({ kind: "punct", text: char, start, depth: stack.length });
      stack.push(char);
      index += 1;
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      const open = stack.pop();
      if (open === "${" && char === "}") {
        index += 1;
        scanTemplate(start);
        continue;
      }
      if (open !== { ")": "(", "]": "[", "}": "{" }[char]) fail(`"${char}" closes nothing open`);
      tokens.push({ kind: "punct", text: char, start, depth: stack.length + 1 });
      index += 1;
      continue;
    }
    tokens.push({ kind: "punct", text: char, start, depth: stack.length });
    index += 1;
  }
  if (stack.length > 0) fail(`"${stack.at(-1)}" is never closed`);
  return { tokens, commentStarts };
};

type Binding = { readonly local: string; readonly imported: string | "*" };

export type Chunk = {
  readonly text: string;
  readonly tokens: ReadonlyArray<Token>;
  readonly declares: ReadonlyArray<string>;
  readonly refs: ReadonlySet<string>;
  readonly imports?: { readonly from: string; readonly bindings: ReadonlyArray<Binding> };
  readonly exports: ReadonlyArray<
    | { readonly name: string; readonly local?: string }
    | { readonly name: string; readonly from: string; readonly imported: string | "*" }
    | { readonly star: string }
  >;
  readonly callsJourney: boolean;
};

const continuation = new Set([".", "?", ":", ",", "|", "&", "+", "-", "*", "=", "<", ">", ")"]);

const unquote = (token: Token | undefined) =>
  token?.kind === "string" ? token.text.slice(1, -1) : undefined;

const bindingList = (tokens: ReadonlyArray<Token>, from: number) => {
  const pairs: Array<readonly [string, string]> = [];
  let index = from + 1;
  while (index < tokens.length && tokens[index]!.text !== "}") {
    if (tokens[index]!.text === "type" && tokens[index + 1]?.kind === "id") index += 1;
    const name = tokens[index]!;
    if (name.kind === "id" || name.kind === "string") {
      const imported = unquote(name) ?? name.text;
      if (tokens[index + 1]?.text === "as") {
        pairs.push([imported, tokens[index + 2]!.text]);
        index += 3;
      } else {
        pairs.push([imported, imported]);
        index += 1;
      }
    } else index += 1;
  }
  return { pairs, after: index + 1 };
};

const describeChunk = (text: string, tokens: ReadonlyArray<Token>): Chunk => {
  const refs = new Set(tokens.filter((token) => token.kind === "id").map((token) => token.text));
  const callsJourney = tokens.some(
    (token, index) =>
      token.kind === "id" && token.text === "journey" && tokens[index + 1]?.text === "(",
  );
  const base = { text, tokens, refs, callsJourney };
  const first = tokens[0];
  if (first?.text === "import" && tokens[1]?.text !== "(") {
    const fromIndex = tokens.findIndex((token) => token.text === "from");
    const source = unquote(fromIndex < 0 ? tokens[1] : tokens[fromIndex + 1]);
    if (source === undefined) return { ...base, declares: [], exports: [] };
    const bindings: Array<Binding> = [];
    let index = 1;
    if (tokens[index]?.text === "type") index += 1;
    while (index < (fromIndex < 0 ? 0 : fromIndex)) {
      const token = tokens[index]!;
      if (token.text === "{") {
        const list = bindingList(tokens, index);
        for (const [imported, local] of list.pairs) bindings.push({ local, imported });
        index = list.after;
      } else if (token.text === "*") {
        bindings.push({ local: tokens[index + 2]!.text, imported: "*" });
        index += 3;
      } else if (token.kind === "id") {
        bindings.push({ local: token.text, imported: "default" });
        index += 1;
      } else index += 1;
    }
    return {
      ...base,
      declares: bindings.map((binding) => binding.local),
      imports: { from: source, bindings },
      exports: [],
    };
  }
  let index = 0;
  const exported = first?.text === "export";
  if (exported) {
    index = 1;
    if (tokens[1]?.text === "*") {
      const from = unquote(tokens[tokens.findIndex((token) => token.text === "from") + 1]);
      if (tokens[2]?.text === "as" && from !== undefined)
        return {
          ...base,
          declares: [tokens[3]!.text],
          exports: [{ name: tokens[3]!.text, from, imported: "*" }],
        };
      return { ...base, declares: [], exports: from === undefined ? [] : [{ star: from }] };
    }
    if (tokens[1]?.text === "{" || (tokens[1]?.text === "type" && tokens[2]?.text === "{")) {
      const list = bindingList(tokens, tokens[1]!.text === "{" ? 1 : 2);
      const from =
        tokens[list.after]?.text === "from" ? unquote(tokens[list.after + 1]) : undefined;
      return {
        ...base,
        declares: list.pairs.map(([, name]) => name),
        exports: list.pairs.map(([local, name]) =>
          from === undefined ? { name, local } : { name, from, imported: local },
        ),
      };
    }
    if (tokens[1]?.text === "default") {
      return { ...base, declares: ["default"], exports: [{ name: "default" }] };
    }
  }
  while (["declare", "async", "abstract"].includes(tokens[index]?.text ?? "")) index += 1;
  const keyword = tokens[index]?.text;
  let declares: Array<string> = [];
  if (keyword === "const" || keyword === "let" || keyword === "var") {
    const depth = tokens[index]!.depth;
    for (let at = index + 1; at < tokens.length; at += 1) {
      const token = tokens[at]!;
      if (token.depth === depth && token.text === "=") break;
      if (token.kind === "id") declares.push(token.text);
    }
  } else if (
    ["function", "class", "interface", "type", "enum", "namespace"].includes(keyword ?? "")
  ) {
    const name = tokens.slice(index + 1).find((token) => token.kind === "id");
    if (name !== undefined) declares = [name.text];
  }
  return {
    ...base,
    declares,
    exports: exported ? declares.map((name) => ({ name, local: name })) : [],
  };
};

export const chunksOf = (path: string, text: string): ReadonlyArray<Chunk> => {
  const { tokens, commentStarts } = lex(path, text);
  const depthAt = new Map<number, number>();
  for (const token of tokens) depthAt.set(token.start, token.depth);
  for (const comment of commentStarts) depthAt.set(comment.start, comment.depth);
  const comments = new Set(commentStarts.map((comment) => comment.start));
  const starts: Array<{ readonly offset: number; readonly comment: boolean }> = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    const first = line[0];
    if (
      first !== undefined &&
      !/\s/u.test(first) &&
      depthAt.get(offset) === 0 &&
      (comments.has(offset) || !continuation.has(first))
    )
      starts.push({ offset, comment: comments.has(offset) });
    offset += line.length + 1;
  }
  const chunks: Array<Chunk> = [];
  let pendingStart: number | undefined;
  for (const [index, start] of starts.entries()) {
    const end = starts[index + 1]?.offset ?? text.length;
    const from = pendingStart ?? start.offset;
    const mine = tokens.filter((token) => token.start >= from && token.start < end);
    if (mine.length === 0 && index + 1 < starts.length) {
      pendingStart = from;
      continue;
    }
    pendingStart = undefined;
    chunks.push(describeChunk(text.slice(from, end).trimEnd(), mine));
  }
  return chunks;
};

export type JourneySliceInput = {
  readonly file: string;
  readonly read: (path: string) => string | undefined;
  readonly covered: (path: string) => boolean;
  readonly journeysNamed: (
    module: string,
    exported: string,
    property: string | undefined,
  ) => ReadonlyArray<string> | undefined;
  readonly declarationsFrom?: "this tree" | "a later tree";
};

const resolveImport = (from: string, specifier: string) =>
  specifier.startsWith("./") || specifier.startsWith("../")
    ? posix.normalize(posix.join(posix.dirname(from), specifier))
    : undefined;

type Need = ReadonlySet<string> | "all";

const sliceModules = (
  input: Pick<JourneySliceInput, "read" | "covered">,
  root: { readonly path: string; readonly chunks: ReadonlySet<number> },
  parsed: Map<string, ReadonlyArray<Chunk>>,
): ReadonlyArray<SliceSource> => {
  const chunksIn = (path: string) => {
    const known = parsed.get(path);
    if (known !== undefined) return known;
    const text = input.read(path);
    if (text === undefined)
      throw new UnreadableJourneySource(
        `${path} is imported by a journey but is not in the tree, so the journey's admission key cannot be computed.`,
      );
    const chunks = chunksOf(path, text);
    parsed.set(path, chunks);
    return chunks;
  };
  const included = new Map<string, Set<number>>();
  const needed = new Map<string, Set<string> | "all">();
  const follow = (from: string, specifier: string) => {
    const target = resolveImport(from, specifier);
    return target === undefined || input.covered(target) ? undefined : target;
  };
  const settle = (path: string): ReadonlyArray<readonly [string, Need]> => {
    const chunks = chunksIn(path);
    const mine = included.get(path)!;
    const queue = [...mine];
    while (queue.length > 0) {
      const own = chunks[queue.pop()!]!;
      for (const ref of own.refs)
        for (const [index, other] of chunks.entries())
          if (!mine.has(index) && other.declares.includes(ref)) {
            mine.add(index);
            queue.push(index);
          }
    }
    const used = new Set<string>();
    for (const index of mine) {
      const chunk = chunks[index]!;
      if (chunk.imports === undefined) for (const ref of chunk.refs) used.add(ref);
    }
    const wants: Array<readonly [string, Need]> = [];
    for (const index of mine) {
      const chunk = chunks[index]!;
      if (chunk.imports !== undefined) {
        const target = follow(path, chunk.imports.from);
        if (target === undefined) continue;
        const bindings = chunk.imports.bindings.filter((binding) => used.has(binding.local));
        wants.push([
          target,
          chunk.imports.bindings.length === 0 ||
          bindings.some((binding) => binding.imported === "*")
            ? "all"
            : new Set(bindings.map((binding) => binding.imported)),
        ]);
      }
      for (const entry of chunk.exports)
        if ("from" in entry) {
          const target = follow(path, entry.from);
          if (target !== undefined)
            wants.push([target, entry.imported === "*" ? "all" : new Set([entry.imported])]);
        }
    }
    return wants;
  };
  const require = (path: string, need: Need) => {
    const before = needed.get(path);
    if (before === "all") return false;
    const merged: Set<string> | "all" =
      need === "all" ? "all" : new Set([...(before ?? []), ...need]);
    if (before !== undefined && merged !== "all" && merged.size === before.size) return false;
    needed.set(path, merged);
    const chunks = chunksIn(path);
    const mine = included.get(path) ?? new Set<number>();
    included.set(path, mine);
    const provided = new Set<string>();
    for (const [index, chunk] of chunks.entries()) {
      const sideEffect = chunk.declares.length === 0 && chunk.exports.length === 0;
      const exportsNeeded = chunk.exports.some(
        (entry) => "name" in entry && (merged === "all" || merged.has(entry.name)),
      );
      if (merged === "all" || sideEffect || exportsNeeded) mine.add(index);
      for (const entry of chunk.exports) if ("name" in entry) provided.add(entry.name);
    }
    const missing =
      merged === "all" ? "all" : new Set([...merged].filter((name) => !provided.has(name)));
    if (missing === "all" || missing.size > 0)
      for (const chunk of chunks)
        for (const entry of chunk.exports)
          if ("star" in entry) {
            const target = follow(path, entry.star);
            if (target !== undefined) pending.push([target, missing]);
          }
    return true;
  };
  const pending: Array<readonly [string, Need]> = [];
  included.set(root.path, new Set(root.chunks));
  needed.set(root.path, new Set());
  const dirty = new Set([root.path]);
  while (dirty.size > 0 || pending.length > 0) {
    for (const path of dirty) pending.push(...settle(path));
    dirty.clear();
    while (pending.length > 0) {
      const [path, need] = pending.pop()!;
      if (require(path, need)) dirty.add(path);
    }
  }
  const textOf = (path: string, chunks: ReadonlySet<number>, index: number) => {
    const chunk = chunksIn(path)[index]!;
    if (chunk.imports === undefined || chunk.imports.bindings.length === 0) return chunk.text;
    const used = new Set<string>();
    for (const other of chunks) {
      const reader = chunksIn(path)[other]!;
      if (reader.imports === undefined) for (const ref of reader.refs) used.add(ref);
    }
    const bindings = chunk.imports.bindings
      .filter((binding) => used.has(binding.local))
      .map((binding) =>
        binding.imported === "*"
          ? `* as ${binding.local}`
          : binding.imported === binding.local
            ? binding.local
            : `${binding.imported} as ${binding.local}`,
      )
      .toSorted();
    return `import { ${bindings.join(", ")} } from ${JSON.stringify(chunk.imports.from)};`;
  };
  return [...included]
    .filter(([, chunks]) => chunks.size > 0)
    .map(([path, chunks]): SliceSource => ({
      path,
      text: [...chunks]
        .toSorted((left, right) => left - right)
        .map((index) => textOf(path, chunks, index))
        .join("\n"),
    }))
    .toSorted((left, right) => left.path.localeCompare(right.path));
};

const journeysOfChunk = (
  input: JourneySliceInput,
  chunk: Chunk,
  imports: ReadonlyMap<string, { readonly module: string; readonly exported: string }>,
) => {
  const ids = new Set<string>();
  for (const [index, token] of chunk.tokens.entries()) {
    if (token.kind !== "id") continue;
    if (chunk.tokens[index - 1]?.text === ".") continue;
    const binding = imports.get(token.text);
    if (binding === undefined) continue;
    const property =
      chunk.tokens[index + 1]?.text === "." && chunk.tokens[index + 2]?.kind === "id"
        ? chunk.tokens[index + 2]!.text
        : undefined;
    const named =
      (property === undefined
        ? undefined
        : input.journeysNamed(binding.module, binding.exported, property)) ??
      input.journeysNamed(binding.module, binding.exported, undefined) ??
      [];
    for (const id of named) ids.add(id);
  }
  return ids;
};

export const journeySlices = (
  input: JourneySliceInput,
): ReadonlyMap<string, ReadonlyArray<SliceSource>> => {
  const text = input.read(input.file);
  if (text === undefined) throw new UnreadableJourneySource(`${input.file} is not in the tree.`);
  const chunks = chunksOf(input.file, text);
  const imports = new Map<string, { readonly module: string; readonly exported: string }>();
  for (const chunk of chunks) {
    if (chunk.imports === undefined) continue;
    const module = resolveImport(input.file, chunk.imports.from);
    if (module === undefined) continue;
    for (const binding of chunk.imports.bindings)
      if (binding.imported !== "*")
        imports.set(binding.local, { module, exported: binding.imported });
  }
  const owned = new Map<string, Set<number>>();
  const shared = new Set<number>();
  for (const [index, chunk] of chunks.entries()) {
    if (chunk.declares.length > 0 || (chunk.imports?.bindings.length ?? 0) > 0) continue;
    const ids = journeysOfChunk(input, chunk, imports);
    if (ids.size === 0) {
      if (chunk.callsJourney && input.declarationsFrom === "a later tree") continue;
      if (chunk.callsJourney)
        throw new UnreadableJourneySource(
          `${input.file}: a statement registers a journey, but the gate cannot tell which: ${chunk.text.split("\n")[0]}. Pass the journey's declaration, imported from its declarations module, to journey() directly or through a loop over declarations.`,
        );
      shared.add(index);
      continue;
    }
    for (const id of ids) {
      const mine = owned.get(id) ?? new Set<number>();
      mine.add(index);
      owned.set(id, mine);
    }
  }
  const parsed = new Map<string, ReadonlyArray<Chunk>>([[input.file, chunks]]);
  return new Map(
    [...owned].map(([id, mine]) => [
      id,
      sliceModules(input, { path: input.file, chunks: new Set([...mine, ...shared]) }, parsed),
    ]),
  );
};

export const journeysNamedBy =
  (declared: ReadonlyArray<{ readonly id: string }>, load: (module: string) => unknown) =>
  (module: string, exported: string, property: string | undefined) => {
    if (!module.startsWith("journeys/src/journeys/")) return undefined;
    const namespace = load(module) as Record<string, unknown> | undefined;
    const value = namespace?.[exported];
    const chosen =
      property === undefined
        ? value
        : typeof value === "object" && value !== null && property in value
          ? (value as Record<string, unknown>)[property]
          : undefined;
    if (chosen === undefined) return undefined;
    const journeys = new Set<unknown>(declared);
    const ids = new Set<string>();
    const seen = new Set<unknown>();
    const collect = (candidate: unknown) => {
      if (typeof candidate !== "object" || candidate === null || seen.has(candidate)) return;
      seen.add(candidate);
      if (journeys.has(candidate)) ids.add((candidate as { readonly id: string }).id);
      else for (const inner of Object.values(candidate)) collect(inner);
    };
    collect(chosen);
    return [...ids];
  };
