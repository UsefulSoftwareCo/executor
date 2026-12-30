import type { JsonObject, JsonValue } from "./copied/contracts/schema.ts";

/** One JSON Pointer edit to a document, applied before it is compiled, as in today's format. */
export interface Patch {
  readonly op: "add" | "remove" | "replace";
  readonly path: string;
  readonly value?: JsonValue | undefined;
}

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The document with each patch applied in order, or the first patch that does not apply. */
export const applyPatches = (
  root: JsonObject,
  patches: ReadonlyArray<Patch>,
): { readonly document: JsonObject } | { readonly refused: Patch } => {
  let result = root;
  for (const patch of patches) {
    if (!patch.path.startsWith("/")) return { refused: patch };
    const path = patch.path
      .slice(1)
      .split("/")
      .map((part) => part.replace(/~1/gu, "/").replace(/~0/gu, "~"));
    if (path.some((part) => ["__proto__", "constructor", "prototype"].includes(part)))
      return { refused: patch };
    const update = (node: JsonObject, parts: ReadonlyArray<string>): JsonObject | undefined => {
      const [head, ...rest] = parts;
      if (head === undefined) return undefined;
      if (rest.length > 0) {
        const child = Object.hasOwn(node, head) ? node[head] : undefined;
        if (!isObject(child)) return undefined;
        const updated = update(child, rest);
        return updated === undefined ? undefined : { ...node, [head]: updated };
      }
      if (patch.op !== "add" && !Object.hasOwn(node, head)) return undefined;
      if (patch.op === "remove")
        return Object.fromEntries(Object.entries(node).filter(([name]) => name !== head));
      if (patch.value === undefined) return undefined;
      return { ...node, [head]: patch.value };
    };
    const next = update(result, path);
    if (next === undefined) return { refused: patch };
    result = next;
  }
  return { document: result };
};
