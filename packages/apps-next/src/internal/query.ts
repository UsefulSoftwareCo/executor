import type { QueryRequest, QueryResult, Result } from "../contract.ts";

export interface QueryStorage {
  readonly sql: { exec(query: string, ...bindings: Array<unknown>): SqlCursorLike };
  transactionSync<T>(closure: () => T): T;
}

interface SqlCursorLike extends Iterable<Record<string, unknown>> {
  readonly columnNames: ReadonlyArray<string>;
  readonly rowsRead: number;
  readonly rowsWritten: number;
  raw(): Iterable<ReadonlyArray<unknown>>;
}

class Rollback extends Error {}

const failure = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

export const hasSecondStatement = (sql: string): boolean => {
  let ended = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (/\s/u.test(c)) continue;
    if (ended) return true;
    if (c === ";") {
      ended = true;
      continue;
    }
    const close = c === "'" ? "'" : c === '"' ? '"' : c === "`" ? "`" : c === "[" ? "]" : undefined;
    if (close !== undefined) {
      const end = sql.indexOf(close, i + 1);
      i = end === -1 ? sql.length : end;
    }
  }
  return false;
};

const cell = (value: unknown, maxChars: number): unknown => {
  if (typeof value === "string")
    return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
  if (value instanceof ArrayBuffer) return { bytes: value.byteLength };
  if (ArrayBuffer.isView(value)) return { bytes: value.byteLength };
  return value;
};

export const readOnlyQuery = (
  storage: QueryStorage,
  request: QueryRequest,
): Result<QueryResult> => {
  const sql = request.sql.trim();
  if (sql.length === 0) return failure("QueryRefused", "The query is empty.");
  // external: storage.sql.exec runs every statement it is given and returns only the last one's rows.
  if (hasSecondStatement(sql)) {
    return failure(
      "QueryRefused",
      "Only one SQL statement may be run at a time. Remove everything after the first `;`.",
    );
  }
  let result: QueryResult | undefined;
  let wrote = false;
  try {
    // external: measured on workerd 1.20261125.1 in a host object and in a facet: a throw out of
    // transactionSync undoes INSERT, DELETE and DROP TABLE; COMMIT, ROLLBACK and SAVEPOINT are refused
    // inside it; ATTACH, writing PRAGMAs and load_extension fail with SQLITE_AUTH.
    storage.transactionSync(() => {
      const cursor = storage.sql.exec(sql, ...(request.params ?? []));
      const columns = [...cursor.columnNames];
      const rows: Array<ReadonlyArray<unknown>> = [];
      let bytes = 0;
      let truncated = false;
      for (const raw of cursor.raw()) {
        if (rows.length >= request.maxRows) {
          truncated = true;
          break;
        }
        const row = raw.map((value) => cell(value, request.maxCellChars));
        bytes += JSON.stringify(row).length;
        if (bytes > request.maxBytes && rows.length > 0) {
          truncated = true;
          break;
        }
        rows.push(row);
      }
      wrote = cursor.rowsWritten > 0;
      result = { columns, rows, truncated, rowsRead: cursor.rowsRead };
      throw new Rollback();
    });
  } catch (cause) {
    if (!(cause instanceof Rollback)) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return failure("QueryFailed", message.slice(0, 1_000));
    }
  }
  if (wrote)
    return failure(
      "QueryRefused",
      "The query wrote to the database. Queries are read-only; what it wrote was rolled back.",
    );
  if (result === undefined) return failure("QueryFailed", "The query returned nothing.");
  return { ok: true, value: result };
};
