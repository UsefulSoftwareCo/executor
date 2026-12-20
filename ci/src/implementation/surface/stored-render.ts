import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSchema } from "../../contracts/surface.ts";
import { textFile } from "./files.ts";
import { sortLines } from "./schema-lines.ts";

export type StoredRead = {
  readonly columns: ReadonlyArray<string>;
  readonly shapes: ReadonlyArray<string>;
};

const structured = new Set(["json", "jsonb", "bytea"]);

export const readStoredRecords = async (
  root: string,
  run: (command: string, args: ReadonlyArray<string>, label: string) => Promise<void>,
) => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-stored-"));
  try {
    const report = join(scratch, "stored.json");
    await run(
      process.execPath,
      [join(root, "ci/src/implementation/surface/stored-records.ts"), root, report],
      "The stored record reading",
    );
    const read: StoredRead = JSON.parse(readFileSync(report, "utf8"));
    return read;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

export const storedFile = (
  read: StoredRead,
  hosts: ReadonlyArray<{
    readonly label: string;
    readonly databases: ReadonlyArray<DatabaseSchema>;
  }>,
) => {
  const placed = new Map<string, Map<string, Array<string>>>();
  for (const host of hosts)
    for (const database of host.databases)
      for (const table of database.tables)
        for (const column of table.columns) {
          if (!structured.has(column.type)) continue;
          const key = `${table.name}.${column.name}`;
          const byType = placed.get(key) ?? new Map<string, Array<string>>();
          byType.set(column.type, [
            ...(byType.get(column.type) ?? []),
            `${host.label}:${database.database}`,
          ]);
          placed.set(key, byType);
        }
  const derived = new Map<string, Array<string>>();
  for (const line of read.columns) {
    const key = line.slice(0, line.indexOf("  "));
    derived.set(key, [...(derived.get(key) ?? []), line]);
  }
  const lines: Array<string> = [];
  for (const [key, byType] of placed) {
    for (const [type, where] of byType) lines.push(`${key}  ${type} in ${where.sort().join(", ")}`);
    lines.push(
      ...(derived.get(key) ?? [
        `${key}  no shape derived: no read through the Executor ORM decodes it`,
      ]),
    );
  }
  for (const [key, found] of derived)
    if (!placed.has(key)) lines.push(`${key}  in no host's database`, ...found);
  return textFile(
    "database/stored.txt",
    [
      "Shapes of the structured values hosts keep inside columns: every json, jsonb and bytea column in the database",
      "snapshots, then the schemas the product decodes it with. Derived with the TypeScript checker from the read path:",
      "each read of a structured column of an Executor ORM table, followed to the schema that decodes it (directly, after",
      "Credentials.decrypt, or as part of a whole-row decode). `record` lines are those schemas, one member per line.",
    ],
    [...sortLines(lines), ...sortLines(read.shapes)],
  );
};
