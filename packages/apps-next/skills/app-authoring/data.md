# Data: SQL, migrations, files, key-value

Each installed app has its own SQLite database and its own file system. Both
survive deploys and rollbacks, and go when the app is removed.

## SQL

`SqlClient` from `effect/sql`, with tagged templates (values are bound, never
spliced).

<!-- sample: samples/data.ts#sql -->

```ts
export const countItems = (userId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      n: number;
    }>`SELECT count(*) AS n FROM items WHERE user_id = ${userId}`;
    return rows[0]?.n ?? 0;
  });
```

<!-- /sample -->

Inside `sql.withTransaction`, a statement that fails doesn't by itself undo the
transaction: if your code catches that statement's error, the transaction goes
on and commits the statements around it. Let the error reach `withTransaction`
when the whole transaction should roll back.

## Migrations

Files in `migrations/`, named `0001_name.sql` or `0001_name.ts`, run in order
at deploy, before the new version takes traffic, all in one transaction: a
failed migration fails the deploy and leaves the schema as it was. They run
forward only: a deploy runs the migrations numbered above the last one the
app's database ran. Activating an earlier version deploys that version's kept
source again. It runs no migration, so its code meets the newer schema, and a
query that names a changed column fails. Its answer warns that the newer
migrations stay. Keep every applied migration in the source, and go back by
deploying the old code with the newer migrations kept. A `.sql` migration may hold several statements: each runs, including strings with semicolons,
comments and a trigger's body. A `.ts` migration default-exports an Effect:

<!-- sample: samples/migrations/0002_add_done.ts#migration-ts -->

```ts
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE items ADD COLUMN done INTEGER NOT NULL DEFAULT 0`;
});
```

<!-- /sample -->

**A migration adds; it doesn't take away what the running version reads.** A
deploy can stop after its migrations ran and before the new version takes
over, and then the previous version goes on answering over the new schema.
The same happens when an older source is deployed again. So write each
migration so the version before it still works on the result:

- add tables and columns (with a default, or nullable), and add indexes;
- remove or rename a column, or a table, the previous version reads only in a
  later deploy, once the version that no longer reads it is the one running.

If a version does run over migrations it doesn't have, Executor says so and
doesn't stop it. The warning `UnknownMigrations` names those migrations in
the deploy's answer, on the app's health and in its records. Deploying the
version that has them clears it.

**A migration is known by its number, not its contents.** Executor runs Effect's
migrator, which records each migration's number and name and runs only numbers
above the last one recorded. An applied migration that is edited, or renamed
under the same number, isn't run again and isn't detected: the database keeps
what the first version made. Change the schema with a new, higher-numbered
migration instead. An applied migration removed from the source is reported as
`UnknownMigrations`, as above.

## Files

Effect's `FileSystem`, rooted at the app's own storage. Read, write, stream,
stat, list, copy, rename and remove work; `chmod`, links, `watch` and temporary
files fail with a clear error. Files are served only through the app's own
routes.

<!-- sample: samples/data.ts#files -->

```ts
export const saveReport = (name: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory("/reports", { recursive: true });
    yield* fs.writeFileString(`/reports/${name}.txt`, text);
    return yield* fs.readDirectory("/reports");
  });
```

<!-- /sample -->

**Limits, on every Executor:** one write (or one sink) may be at most 100 MiB,
and an app's files at most 5 GiB in all. Past either, the write fails with
`TooLarge`, naming the limit, and nothing of it is kept. A path is absolute
within the app's files; `.` and `..` segments, backslashes and NUL are refused
with `BadResource`, so no path reaches another app's files.

**Where Executor Cloud differs.** Cloud keeps an app's files in object storage,
which has no directories, renames or appends of its own:

- **Renaming or copying a directory goes one file at a time** and can stop
  halfway, for example if the platform restarts the app. The call then fails
  with `BadResource`, and its message says how far it got: "Renaming /src to
  /moved stopped after 2 of 3 objects … The files already moved are under
  /moved; the rest are still under /src." Both directories then hold part of
  the files. Move the rest by hand: rename what is left under the old
  directory, file by file. Renaming one file copies it and then removes the
  old one, so if that stops in between the file is under both names.
- **An append rewrites the whole file**, so it costs the file's size each time.
  Writing a large file in many appends costs the square of its size; use
  `fs.sink` (one write, streamed) instead, as for spooling a request body.
  Measured on Cloud: 16 appends building a 1 MiB file took 17 s, while an
  8 MiB sink took about 3 s and a 20 MiB body of unknown length about 5 s.
  128 appends building an 8 MiB file did not finish inside one call's 60 s.
  When that happens the app's code gets no error at all: the call is cut and
  the code stops where it was (in that run, after 45 of the 128 appends). The
  file keeps every append that finished, and nothing tells the code how far it
  got, so record progress yourself if you need it. The caller gets
  `ToolCallFailed` wrapping "MCP HTTP status 504", which says to try once
  more; the same call stops the same way.
- **A write appears whole or not at all.** A body of unknown length streams
  up in parts, and nothing is visible under the file's name until the last
  part is in.
- **A path is at most about 1,000 bytes** (the storage's key limit), counted
  after the app's own prefix. A longer one fails with `BadResource`.
- **Writes to the same file at once.** The storage documents about one write
  per second to the same file; past that it refuses writes made at the same
  time. Measured on Cloud, ten writes to one file one after another (each
  about 0.6 s) all succeeded. A refused write fails with `BadResource`
  carrying the storage's own words. Writes from several calls at once to one
  file were not measured; write each piece to its own file instead.

## The app's own source files

A file the app knows when it is built is an import
(`import guide from "./guides/setup.md"`). A path chosen at run time, or a
folder's contents, is `apps/source` (`import * as Source from "apps/source"`),
which reads this deployed version's own text files:

- `Source.read(path)` gives the text of one file by its path from the app's
  root, such as `"guides/setup.md"`. It fails with `SourceFileNotFound` for
  anything not served, an absolute path or one with `..` included.
- `Source.list(dir)` gives the names directly inside a folder, sorted, a
  subfolder's with a trailing `/` (`["billing.md", "deep/", "setup.md"]`).
  `""` is the app's root, and a folder with nothing served lists as `[]`.
- Served are the files whose extension is in `Source.textExtensions`
  (`.md`, `.txt`, `.json` and the like), outside `ui/`, `node_modules/` and
  `skills/`, and not named like a secret.

## Key-value store

Effect's `KeyValueStore`, kept in a table of the app's database, so Effect's
caching helpers work.

<!-- sample: samples/data.ts#kv -->

```ts
export const lastSync = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const previous = yield* store.get("last-sync");
  yield* store.set("last-sync", new Date().toISOString());
  return previous ?? null;
});
```

<!-- /sample -->
