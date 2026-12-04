/** A least-recently-used memory bounded by how many entries it keeps and how large they are. */

/** A value kept in memory, with its size in the unit its {@link Bound} counts. */
export interface Sized<A> {
  readonly value: A;
  readonly size: number;
}

/** How many entries a memory keeps, and how large they may be between them. */
export interface Bound {
  readonly entries: number;
  readonly size: number;
}

/**
 * Keep `entry` under `key` as the most recently used in `memory`, then let go of the least
 * recently used until `memory` fits `bound`. An entry larger than the whole bound is not kept at
 * all, so one oversized value never pushes out everything else; it is returned all the same.
 */
export const keep = <A>(
  memory: Map<string, Sized<A>>,
  key: string,
  entry: Sized<A>,
  bound: Bound,
): A => {
  memory.delete(key);
  if (entry.size > bound.size) return entry.value;
  memory.set(key, entry);
  let held = 0;
  for (const kept of memory.values()) held += kept.size;
  for (const [oldest, kept] of memory) {
    if (memory.size <= bound.entries && held <= bound.size) break;
    held -= kept.size;
    memory.delete(oldest);
  }
  return entry.value;
};
