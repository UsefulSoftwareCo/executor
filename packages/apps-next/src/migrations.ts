/** Migrations as the build step and `apps/testing` load them. No runtime imports. */
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * A `.sql` migration file, run as one script. On Executor the app's database is a Durable
 * Object's SQLite, whose `exec` runs every statement in the text.
 */
export const sqlMigration = (text: string): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) => Effect.asVoid(sql.unsafe(text).raw));

/**
 * The statements of a SQL script, split where SQLite itself would end each one
 * (`sqlite3_complete`'s rule): at a semicolon outside quotes, identifiers and comments, and,
 * inside `CREATE TRIGGER`, only at `; END ;`. Comments and blank text between statements are
 * dropped.
 */
export const sqlStatements = (text: string): Array<string> => {
  const statements: Array<string> = [];
  let start = 0;
  let i = 0;
  let words: Array<string> = [];
  let trigger = false;
  let afterSemicolon = false;
  let afterEnd = false;
  const end = (at: number) => {
    const statement = text.slice(start, at).trim();
    if (statement.replace(/;\s*$/u, "").trim() !== "") statements.push(statement);
    start = at;
    words = [];
    trigger = false;
    afterSemicolon = false;
    afterEnd = false;
  };
  while (i < text.length) {
    const c = text[i]!;
    if (c === "-" && text[i + 1] === "-") {
      const newline = text.indexOf("\n", i);
      i = newline === -1 ? text.length : newline + 1;
      if (words.length === 0) start = i;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? text.length : close + 2;
      if (words.length === 0) start = i;
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === close) {
          if (close !== "]" && text[j + 1] === close) j += 2;
          else break;
        } else j += 1;
      }
      i = j + 1;
      words.push("");
      afterSemicolon = false;
      afterEnd = false;
      continue;
    }
    if (c === ";") {
      i += 1;
      if (!trigger || afterEnd) end(i);
      else {
        afterSemicolon = true;
        afterEnd = false;
      }
      continue;
    }
    if (/[A-Za-z_]/u.test(c)) {
      let j = i;
      while (j < text.length && /[\w$]/u.test(text[j]!)) j += 1;
      const word = text.slice(i, j).toUpperCase();
      words.push(word);
      if (words.length <= 4 && words[0] === "CREATE" && word === "TRIGGER") trigger = true;
      afterEnd = trigger && afterSemicolon && word === "END";
      afterSemicolon = false;
      i = j;
      continue;
    }
    if (!/\s/u.test(c)) {
      words.push(c);
      afterSemicolon = false;
      afterEnd = false;
    }
    i += 1;
  }
  end(text.length);
  return statements;
};

/**
 * A `.sql` migration for a SQLite driver that runs one statement per call (Node's, under
 * `apps/testing`): every statement, in order, in the migration's own transaction.
 */
export const sqlMigrationByStatement = (
  text: string,
): Effect.Effect<void, unknown, SqlClient.SqlClient> =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    Effect.forEach(sqlStatements(text), (statement) => sql.unsafe(statement).raw, {
      discard: true,
    }),
  );

/** A migration file's key for `Migrator.fromRecord`, or `undefined` when the file is not one. */
export const migrationKey = (file: string): string | undefined =>
  /^\d+_[\w-]+\.(sql|ts)$/u.test(file) ? file.replace(/\.(sql|ts)$/u, "") : undefined;
