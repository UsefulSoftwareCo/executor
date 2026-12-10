/**
 * What a statement on an app's SQLite database changes that its host hears about.
 *
 * Effect Cluster keeps the app's background work in `cluster_messages` and `cluster_replies`,
 * which `status()` reads for its next wake and pending work. Its sharding bookkeeping
 * (`cluster_runners`, `cluster_locks`), both stores' migration history, the migrator's own table
 * and the run records change neither the app's status nor anything a page shows.
 */

/** `work`: the app's background work changed. `data`: the app's own tables changed. */
export type SqlWrite = "work" | "data" | "none";

/** A statement that writes: `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, or one of those after `WITH`. */
const writes =
  /^\s*(insert|update|delete|replace|with\b[\s\S]*\b(insert|update|delete|replace))\b/iu;

const work = /\bcluster_(?:messages|replies)\b/iu;

const runtimeOnly =
  /\b(?:cluster_(?:runners|locks|migrations|runner_migrations)|effect_sql_migrations|apps_runs)\b/iu;

export const sqlWrite = (query: string): SqlWrite =>
  !writes.test(query)
    ? "none"
    : work.test(query)
      ? "work"
      : runtimeOnly.test(query)
        ? "none"
        : "data";
