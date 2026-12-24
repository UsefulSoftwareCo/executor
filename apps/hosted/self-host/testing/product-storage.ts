import { PGlite } from "@electric-sql/pglite";
import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path } from "effect";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { PgliteFilesystem } from "../src/implementation/workerd/pglite-filesystem.ts";

const storageOver = (db: DatabaseSync) => {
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

const open = (db: DatabaseSync) =>
  Effect.acquireRelease(
    Effect.promise(() => PGlite.create({ fs: new PgliteFilesystem(storageOver(db)) })),
    (pg) => Effect.promise(() => pg.close()),
  );

export const productStorage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "self-host-storage-" });
  const database = (file: string) =>
    Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(path.join(directory, file))),
      (db) => Effect.sync(() => db.close()),
    );
  const db = yield* database("live.sqlite");
  const pg = yield* open(db);
  let crashes = 0;
  return {
    run: (statement: string) => Effect.promise(() => pg.exec(statement)),
    written: Effect.sync(() => Number(db.prepare("select total_changes() as n").get()?.["n"])),
    afterCrash: (query: string) =>
      Effect.gen(function* () {
        const file = `crash-${++crashes}.sqlite`;
        db.prepare("VACUUM INTO ?").run(path.join(directory, file));
        const recovered = yield* Effect.flatMap(database(file), open);
        return (yield* Effect.promise(() => recovered.query<Record<string, unknown>>(query))).rows;
      }).pipe(Effect.scoped),
  };
}).pipe(Effect.provide(NodeServices.layer));
