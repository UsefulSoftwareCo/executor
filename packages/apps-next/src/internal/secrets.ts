import type { AccountOwner } from "../contract.ts";

export const REDACTED = "<redacted>";
export const SHORTEST_REDACTED = 4;

const held = new Map<string, Set<string>>();

const keyOf = (name: string, owner: AccountOwner) =>
  `${owner.kind === "user" ? `user:${owner.userId}` : "app"}:${name}`;

export const remember = (name: string, owner: AccountOwner, values: ReadonlyArray<string>) => {
  const kept = values.filter((value) => value.length >= SHORTEST_REDACTED);
  if (kept.length === 0) return;
  const key = keyOf(name, owner);
  const set = held.get(key) ?? new Set<string>();
  for (const value of kept) set.add(value);
  held.set(key, set);
};

export const rememberSetting = (name: string, value: string) => {
  if (value.length < SHORTEST_REDACTED) return;
  const key = `setting:${name}`;
  const set = held.get(key) ?? new Set<string>();
  set.add(value);
  held.set(key, set);
};

export const forget = (name: string, owner: AccountOwner) => {
  held.delete(keyOf(name, owner));
};

const longestFirst = () =>
  [...new Set([...held.values()].flatMap((set) => [...set]))].sort((a, b) => b.length - a.length);

export const redact = (text: string): string => {
  if (held.size === 0) return text;
  let out = text;
  for (const value of longestFirst())
    if (out.includes(value)) out = out.split(value).join(REDACTED);
  return out;
};

export const redactDeep = (value: unknown): unknown => {
  if (held.size === 0) return value;
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        redact(key),
        redactDeep(inner),
      ]),
    );
  return value;
};
