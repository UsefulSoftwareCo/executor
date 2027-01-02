import { Schema } from "effect";

export const Chunks = Schema.Record(
  Schema.String,
  Schema.Struct({
    bytes: Schema.Number,
    entryPoint: Schema.optional(Schema.String),
    inputs: Schema.Record(Schema.String, Schema.Struct({ bytesInOutput: Schema.Number })),
    imports: Schema.Array(Schema.Struct({ path: Schema.String, kind: Schema.String })),
  }),
);
export type Chunks = typeof Chunks.Type;

export const standaloneEntry = "scripts/releases/standalone-entry.ts";
export const serverModule = /(?:^|\/)server-process\.ts(?:-[A-Z0-9]+\.mjs)?$/u;
export const engineModule = /^packages\/(?:fumadb-effect|sdk\/src\/implementation)\//u;

const wholeCli =
  /(?:^|\/)(?:apps\/local\/server\/src\/implementation|packages\/app-management\/src)\/cli\.ts(?:\.mjs)?$|^cli\.ts-[A-Z0-9]+\.mjs$/u;
const wholeCliChunks = 2;

export const readWith = (chunks: Chunks, entry: string, loads: ReadonlyArray<string> = []) => {
  const pending = Object.keys(chunks).filter((file) => chunks[file]?.entryPoint === entry);
  if (pending.length !== 1) throw new Error(`The bundle has ${pending.length} chunks for ${entry}`);
  pending.push(...loads);
  const read = new Map<string, Chunks[string]>();
  for (const file of pending) {
    const chunk = chunks[file];
    if (chunk === undefined || read.has(file)) continue;
    read.set(file, chunk);
    for (const { path, kind } of chunk.imports)
      if (kind !== "dynamic-import" || chunk.entryPoint === entry) pending.push(path);
  }
  return read;
};

export const readAtStart = (chunks: Chunks, entry: string) => {
  const start = readWith(chunks, entry);
  const onDemand = [...start.values()].flatMap(({ imports }) =>
    imports.filter(({ kind }) => kind === "dynamic-import").map(({ path }) => path),
  );
  const cli = [...new Set(onDemand)].filter((file) =>
    wholeCli.test(chunks[file]?.entryPoint ?? ""),
  );
  if (cli.length !== wholeCliChunks)
    throw new Error(
      `The bundle has ${cli.length} of the ${wholeCliChunks} chunks that hold the whole CLI, so no check would cover what its commands read first. Teach readAtStart their names.`,
    );
  const started = [...readWith(chunks, entry, cli).values()];
  return {
    files: [...start.keys()],
    bytes: started.reduce((total, chunk) => total + chunk.bytes, 0),
    modules: [...new Set(started.flatMap((chunk) => Object.keys(chunk.inputs)))].toSorted(),
  };
};

export const startProblem = (modules: ReadonlyArray<string>, onDemand: ReadonlyArray<RegExp>) => {
  const early = modules.filter((module) => onDemand.some((pattern) => pattern.test(module)));
  return early.length === 0
    ? undefined
    : `Every executor command would first parse code that only some commands use: ${early.slice(0, 5).join(", ")}${early.length > 5 ? ` and ${early.length - 5} more` : ""}. Load it with import() where it is used, or import a contracts entry instead.`;
};
