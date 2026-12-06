import { PGlite } from "@electric-sql/pglite";
import type { DatabaseSchema, DatabaseTable } from "../../contracts/surface.ts";

const userSchemas = `n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and n.nspname not like 'pg_temp%' and n.nspname not like 'pg_toast_temp%'`;

type Row = Record<string, unknown>;
const text = (row: Row, key: string) => {
  const value = row[key];
  return value === null || value === undefined ? null : String(value);
};
const required = (row: Row, key: string) => text(row, key) ?? "";

export const readDatabaseSchema = async (
  database: string,
  directory: string,
): Promise<DatabaseSchema> => {
  const client = await PGlite.create(directory);
  try {
    const query = async (sql: string) => (await client.query<Row>(sql)).rows;
    const tables = await query(`
      select n.nspname as schema, c.relname as name, c.oid::text as oid
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and ${userSchemas}`);
    const columns = await query(`
      select a.attrelid::text as oid, a.attname as name,
        format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as not_null,
        pg_get_expr(d.adbin, d.adrelid) as default_value
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p') and ${userSchemas}`);
    const constraints = await query(`
      select con.conrelid::text as oid, con.conname as name, pg_get_constraintdef(con.oid) as definition
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
      where ${userSchemas}`);
    const indexes = await query(`
      select i.indrelid::text as oid, ic.relname as name, pg_get_indexdef(i.indexrelid) as definition
      from pg_index i
      join pg_class ic on ic.oid = i.indexrelid
      join pg_class c on c.oid = i.indrelid
      join pg_namespace n on n.oid = c.relnamespace
      where ${userSchemas}`);
    const functions = await query(`
      select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') returns ' || pg_get_function_result(p.oid) as definition
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where ${userSchemas}`);
    const triggers = await query(`
      select pg_get_triggerdef(t.oid) as definition
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where not t.tgisinternal and ${userSchemas}`);
    const byTable = (rows: ReadonlyArray<Row>, oid: string) =>
      rows.filter((row) => text(row, "oid") === oid);
    const described: Array<DatabaseTable> = tables.map((table) => {
      const oid = required(table, "oid");
      return {
        schema: required(table, "schema"),
        name: required(table, "name"),
        columns: byTable(columns, oid).map((column) => ({
          name: required(column, "name"),
          type: required(column, "type"),
          nullable: column.not_null !== true,
          default: text(column, "default_value"),
        })),
        constraints: byTable(constraints, oid).map(
          (row) => `${required(row, "name")}: ${required(row, "definition")}`,
        ),
        indexes: byTable(indexes, oid).map(
          (row) => `${required(row, "name")}: ${required(row, "definition")}`,
        ),
      };
    });
    return {
      database,
      tables: described,
      functions: functions.map((row) => required(row, "definition")),
      triggers: triggers.map((row) => required(row, "definition")),
    };
  } finally {
    await client.close();
  }
};
