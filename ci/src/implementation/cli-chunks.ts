import type { Chunks } from "./cli-start.ts";

const trailer = Buffer.from("\n---- Bun! ----\n");
const tableBytes = 32;
const chunkBytes = 52;
const codeAt = 8;
const precompiledAt = 24;
const moduleInfoAt = 32;

export interface EmbeddedChunk {
  readonly start: number;
  readonly code: Buffer;
  readonly record: number;
  readonly precompiled: number;
}

export interface EmbeddedChunks {
  readonly entry: string;
  readonly directory: string;
  readonly chunks: ReadonlyMap<string, EmbeddedChunk>;
}

// external: Bun ends a compiled executable's code with this table (StandaloneModuleGraph, Bun 1.4); a Bun that writes another one fails here.
export const embeddedChunks = (executable: Uint8Array): EmbeddedChunks => {
  const file = Buffer.from(executable.buffer, executable.byteOffset, executable.byteLength);
  const table = file.lastIndexOf(trailer) - tableBytes;
  const span = (at: number, base: number, end: number) => {
    const start = base + file.readUInt32LE(at);
    const stop = start + file.readUInt32LE(at + 4);
    if (stop > end) throw new Error("The executable's code table points outside its code");
    return { start, bytes: file.subarray(start, stop) };
  };
  if (table < 0) throw new Error("The executable holds no code from bun build --compile");
  const base = table - Number(file.readBigUInt64LE(table));
  if (base < 0) throw new Error("The executable's code is cut short");
  const list = span(table + 8, base, table);
  if (list.bytes.length === 0 || list.bytes.length % chunkBytes !== 0)
    throw new Error("The executable's code table is not the one Bun 1.4 writes");
  const chunks = new Map<string, EmbeddedChunk>();
  for (let at = list.start; at < list.start + list.bytes.length; at += chunkBytes) {
    const code = span(at + codeAt, base, table);
    chunks.set(span(at, base, table).bytes.toString("utf8"), {
      start: code.start,
      code: code.bytes,
      record: at,
      precompiled: span(at + precompiledAt, base, table).bytes.length,
    });
  }
  const entry = [...chunks.keys()][file.readUInt32LE(table + 16)];
  if (entry === undefined) throw new Error("The executable's code table names no first chunk");
  return { entry, directory: entry.slice(0, entry.lastIndexOf("/") + 1), chunks };
};

const matches = (code: string, pattern: RegExp) =>
  Array.from(code.matchAll(pattern), ([, name = ""]) => name);

const strayWrappers = (code: string) => {
  const defined = new Set(matches(code, /\b(?:var|function) ((?:require|init)_[\w$]+)/gu));
  const called = new Set(matches(code, /(?<![\w$.])((?:require|init)_[\w$]+)\(/gu));
  return [...called].filter((name) => !defined.has(name));
};

export const chunkProblems = (
  { entry, directory, chunks }: EmbeddedChunks,
  built: Chunks,
  entryPoint: string,
) => {
  const nameOf = (file: string) =>
    built[file]?.entryPoint === entryPoint
      ? entry
      : `${directory}${file.slice(file.lastIndexOf("/") + 1)}`;
  return Object.entries(built).flatMap(([file, { bytes, imports }]) => {
    const own = nameOf(file);
    const chunk = chunks.get(own);
    if (chunk === undefined) return [`${own} is not in the executable`];
    if (chunk.code.length !== bytes)
      return [`${own} holds ${chunk.code.length} of its ${bytes} bytes`];
    if (chunk.precompiled === 0)
      return [`${own} is not precompiled, so every start would compile it again`];
    return [
      ...imports.flatMap(({ path }) => {
        const name = nameOf(path);
        if (name === own) return [`${own} imports itself`];
        return chunks.has(name) && chunk.code.includes(`"${name}"`)
          ? []
          : [`${own} does not reach ${name}`];
      }),
      ...strayWrappers(chunk.code.toString("utf8")).map(
        (wrapper) => `${own} calls ${wrapper}, which it does not define`,
      ),
    ];
  });
};

export const onDemandChunks = ({ entry, directory, chunks }: EmbeddedChunks) => {
  const read = (pattern: RegExp) =>
    new Map(
      [...chunks].map(([name, { code }]) => [
        name,
        matches(code.toString("utf8"), pattern).filter((path) => path.startsWith(directory)),
      ]),
    );
  const loadedBy = read(/\bimport\("([^"]+)"\)/gu);
  const [cli, ...others] = loadedBy.get(entry) ?? [];
  if (cli === undefined || others.length > 0)
    throw new Error("The executable's first chunk must load the CLI's chunk and nothing else");
  const onDemand = new Set([...loadedBy.values()].flat());
  const withImporter = new Set([...read(/\b(?:from|import) ?"([^"]+)"/gu).values()].flat());
  const unread = [...chunks.keys()].filter(
    (name) => name !== entry && !onDemand.has(name) && !withImporter.has(name),
  );
  if (unread.length > 0)
    throw new Error(
      `Nothing in the executable is seen to load ${unread.slice(0, 5).join(", ")}${unread.length > 5 ? ` and ${unread.length - 5} more` : ""}, so no check would cover it. Teach onDemandChunks how it is loaded.`,
    );
  return { cli, onDemand: [...onDemand].toSorted() };
};

const loader = `// @bun
const exit = process.exit.bind(process);
process.exit = () => undefined;
const [bun, self, ...chunks] = process.argv;
process.argv = [bun, self, "--version"];
try {
  for (const chunk of chunks) await import(chunk);
} catch (error) {
  console.error(error);
  exit(1);
}
exit(0);
`;

export const chunkLoader = (executable: Uint8Array): Uint8Array => {
  const { entry, chunks } = embeddedChunks(executable);
  const first = chunks.get(entry);
  if (first === undefined || first.code.length < loader.length)
    throw new Error("The executable's first chunk has no room for the loader");
  const copy = Uint8Array.from(executable);
  copy.set(Buffer.from(loader.padEnd(first.code.length)), first.start);
  copy.fill(0, first.record + precompiledAt, first.record + moduleInfoAt + 8);
  return copy;
};
