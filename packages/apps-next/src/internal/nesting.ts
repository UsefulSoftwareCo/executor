/** How deep a remote's JSON may nest before a part refuses it, in objects and arrays. */
export const maxNesting = 256;

/** Whether `root` nests at most `max` objects and arrays deep, walked without recursion. An object reached again no deeper than before is not walked again, so a YAML alias graph costs its size, not its expansion. */
export const nestsWithin = (root: unknown, max = maxNesting) => {
  const deepest = new WeakMap<object, number>();
  const pending: Array<readonly [unknown, number]> = [[root, 1]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [value, depth] = next;
    if (typeof value !== "object" || value === null) continue;
    if (depth > max) return false;
    if ((deepest.get(value) ?? 0) >= depth) continue;
    deepest.set(value, depth);
    for (const child of Array.isArray(value) ? value : Object.values(value))
      if (typeof child === "object" && child !== null) pending.push([child, depth + 1]);
  }
  return true;
};
