import { PGlite } from "@electric-sql/pglite";
import { cp, mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const archive = process.argv[2];
if (archive === undefined) {
  process.stderr.write("usage: bun scripts/e2e-packaged/pglite-inventory.ts <export.tar>\n");
  process.exit(2);
}
const database = (await stat(archive)).isDirectory()
  ? await (async () => {
      const copy = await mkdtemp(join(tmpdir(), "pglite-inventory-"));
      await cp(archive, copy, { recursive: true });
      return new PGlite(copy);
    })()
  : new PGlite({ loadDataDir: new Blob([await readFile(archive)]) });
const tables = await database.query<{ table_schema: string; table_name: string }>(
  `select table_schema, table_name from information_schema.tables
   where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')
   order by 1, 2`,
);
const inventory: Record<
  string,
  {
    readonly columns: ReadonlyArray<string>;
    readonly rows: number;
    readonly byApp?: Record<string, number>;
    readonly byOwner?: Record<string, number>;
    readonly apps?: Record<string, { owner: string; name: string; active: string | null }>;
  }
> = {};
for (const { table_schema: schema, table_name: table } of tables.rows) {
  const columns = await database.query<{
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `select column_name, data_type, is_nullable from information_schema.columns
     where table_schema = $1 and table_name = $2 order by ordinal_position`,
    [schema, table],
  );
  const counted = await database.query<{ n: number }>(
    `select count(*)::int as n from "${schema.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}"`,
  );
  const appColumn = columns.rows.find(
    (row) => row.column_name === "app" || row.column_name === "app_id",
  );
  const byApp =
    appColumn === undefined
      ? undefined
      : Object.fromEntries(
          (
            await database.query<{ app: string; n: number }>(
              `select "${appColumn.column_name}"::text as app, count(*)::int as n from "${schema.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}" group by 1`,
            )
          ).rows.map((row) => [row.app, row.n]),
        );
  const quoted = `"${schema.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}"`;
  const byOwner = columns.rows.some((row) => row.column_name === "owner")
    ? Object.fromEntries(
        (
          await database.query<{ owner: string; n: number }>(
            `select owner::text as owner, count(*)::int as n from ${quoted} group by 1`,
          )
        ).rows.map((row) => [row.owner, row.n]),
      )
    : undefined;
  const apps =
    table === "executor_apps"
      ? Object.fromEntries(
          (
            await database.query<{
              id: string;
              owner: string;
              name: string;
              active: string | null;
            }>(`select id, owner, name, active_deployment as active from ${quoted}`)
          ).rows.map((row) => [row.id, { owner: row.owner, name: row.name, active: row.active }]),
        )
      : undefined;
  inventory[`${schema}.${table}`] = {
    columns: columns.rows.map((row) => `${row.column_name} ${row.data_type} ${row.is_nullable}`),
    rows: counted.rows[0]?.n ?? 0,
    ...(byApp === undefined ? {} : { byApp }),
    ...(byOwner === undefined ? {} : { byOwner }),
    ...(apps === undefined ? {} : { apps }),
  };
}
await database.close();
process.stdout.write(JSON.stringify(inventory));
