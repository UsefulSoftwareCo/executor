import { PGlite } from "@electric-sql/pglite";
import { amcheck } from "@electric-sql/pglite/contrib/amcheck";
import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path } from "effect";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { PgliteFilesystem } from "../src/implementation/workerd/pglite-filesystem.ts";

const storageOver = (db: DatabaseSync, stored: () => void = () => {}) => {
  const exec = (statement: string, ...values: ReadonlyArray<SQLInputValue>) => {
    if (values.length === 0 && !/^\s*select/i.test(statement)) {
      db.exec(statement);
      return { toArray: () => [] };
    }
    const rows = db.prepare(statement).all(...values);
    return {
      toArray: () =>
        rows.map((row) =>
          row["data"] instanceof Uint8Array
            ? { ...row, data: Uint8Array.from(row["data"]).buffer }
            : row,
        ),
    };
  };
  const storage: Pick<DurableObjectStorage, "sync"> & {
    readonly sql: { readonly exec: typeof exec };
    readonly transactionSync: <A>(run: () => A) => A;
  } = {
    sql: { exec },
    transactionSync: (run) => {
      db.exec("SAVEPOINT held");
      try {
        const result = run();
        db.exec("RELEASE held");
        stored();
        return result;
      } catch (error) {
        db.exec("ROLLBACK TO held; RELEASE held");
        throw error;
      }
    },
    sync: () => Promise.resolve(),
  };
  // external: the filesystem uses only these members of the object's storage.
  return storage as unknown as DurableObjectStorage;
};

const open = (db: DatabaseSync, stored?: () => void) =>
  Effect.acquireRelease(
    Effect.promise(() =>
      PGlite.create({
        fs: new PgliteFilesystem(storageOver(db, stored)),
        extensions: { amcheck },
        startParams: [...PGlite.defaultStartParams, "-c", "shared_buffers=4MB"],
      }),
    ),
    (pg) => Effect.promise(() => pg.close()),
  );

export const productStorage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "self-host-storage-" });
  const database = (file: string) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const db = new DatabaseSync(path.join(directory, file));
        // external: SQLite syncs the disk several times for every write, which takes minutes here
        // on a busy disk. A crash in these tests is a copy of the database, never a power cut.
        db.exec("PRAGMA synchronous = OFF");
        return db;
      }),
      (db) => Effect.sync(() => db.close()),
    );
  const db = yield* database("live.sqlite");
  let onStored: (() => void) | undefined;
  const pg = yield* open(db, () => onStored?.());
  let crashes = 0;
  const changes = () => Number(db.prepare("select total_changes() as n").get()?.["n"]);
  const copy = () => {
    const file = `crash-${++crashes}.sqlite`;
    db.prepare("VACUUM INTO ?").run(path.join(directory, file));
    return file;
  };
  const recovered = (file: string) => Effect.flatMap(database(file), (stored) => open(stored));
  return {
    live: pg,
    copy,
    recovered,
    copiesAfterWritesOf: <A, E, R>(blocks: number, work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const copies: Array<string> = [];
        let before = changes();
        onStored = () => {
          if (changes() - before >= blocks) copies.push(copy());
          before = changes();
        };
        yield* work;
        onStored = undefined;
        return copies;
      }),
    run: (statement: string) => Effect.promise(() => pg.exec(statement)),
    written: Effect.sync(changes),
    afterCrash: (query: string) =>
      Effect.gen(function* () {
        const after = yield* recovered(copy());
        return (yield* Effect.promise(() => after.query<Record<string, unknown>>(query))).rows;
      }).pipe(Effect.scoped),
  };
}).pipe(Effect.provide(NodeServices.layer));
