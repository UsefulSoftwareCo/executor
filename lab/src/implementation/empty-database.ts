import { readFile, writeFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Layer } from "effect";
import { pgliteLayer } from "fumadb-effect/pglite";
import { requireSession } from "./session.ts";

export const writeEmptyCluster = async (file: string) => {
  const database = await PGlite.create();
  try {
    const cluster = await database.dumpDataDir("none");
    await writeFile(file, new Uint8Array(await cluster.arrayBuffer()));
  } finally {
    await database.close();
  }
};

const readEmptyCluster = async () => new Blob([await readFile(requireSession().emptyCluster)]);

export const emptyPglite = Effect.acquireRelease(
  Effect.promise(async () => PGlite.create({ loadDataDir: await readEmptyCluster() })),
  (database) => Effect.promise(() => database.close()),
);

export const emptyDatabase = () =>
  Layer.unwrap(
    Effect.promise(() => readEmptyCluster()).pipe(
      Effect.map((loadDataDir) => pgliteLayer({ loadDataDir })),
    ),
  );
