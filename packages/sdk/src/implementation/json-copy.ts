import type { Json } from "effect/Schema";

const maxDepth = 256;
const notPlain = Symbol("notPlain");

const copyPlain = (value: unknown, depth: number): Json | typeof notPlain => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) && !Object.is(value, -0) ? value : notPlain;
  if (typeof value !== "object" || depth === maxDepth) return notPlain;
  if (typeof (value as { readonly toJSON?: unknown }).toJSON === "function") return notPlain;
  if (Array.isArray(value)) {
    const items: Array<Json> = [];
    for (let index = 0; index < value.length; index++) {
      const item = copyPlain(value[index], depth + 1);
      if (item === notPlain) return notPlain;
      items.push(item);
    }
    return items;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return notPlain;
  const copy: Record<string, Json> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "__proto__") return notPlain;
    const item = copyPlain(entry, depth + 1);
    if (item === notPlain) return notPlain;
    copy[key] = item;
  }
  return copy;
};

const tryPlain = (value: unknown) => {
  try {
    return copyPlain(value, 0);
  } catch {
    return notPlain;
  }
};

export const copyJson = (value: unknown): Json | undefined => {
  const copy = tryPlain(value);
  if (copy !== notPlain) return copy;
  const raw = JSON.stringify(value);
  return raw === undefined ? undefined : (JSON.parse(raw) as Json);
};
