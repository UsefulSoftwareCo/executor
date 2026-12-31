import type { AccountOwner } from "../contract.ts";

export const REDACTED = "<redacted>";
export const SHORTEST_REDACTED = 4;

const held = new Map<string, Set<string>>();
const credentials = new Map<string, Set<string>>();

const keep = (into: Map<string, Set<string>>, key: string, values: ReadonlyArray<string>) => {
  const kept = values.filter((value) => value.trim() !== "");
  if (kept.length > 0) into.set(key, new Set([...(into.get(key) ?? []), ...kept]));
};

const keyOf = (name: string, owner: AccountOwner) =>
  `${owner.kind === "user" ? `user:${owner.userId}` : "app"}:${name}`;

/** `secret` is the part of `values` the provider does not declare plain. */
export const remember = (
  name: string,
  owner: AccountOwner,
  values: ReadonlyArray<string>,
  secret: ReadonlyArray<string> = values,
) => {
  keep(
    held,
    keyOf(name, owner),
    values.filter((value) => value.length >= SHORTEST_REDACTED),
  );
  keep(credentials, keyOf(name, owner), secret);
};

export const rememberSetting = (name: string, value: string) => {
  if (value.length >= SHORTEST_REDACTED) keep(held, `setting:${name}`, [value]);
  keep(credentials, `setting:${name}`, [value]);
};

export const forget = (name: string, owner: AccountOwner) => {
  held.delete(keyOf(name, owner));
  credentials.delete(keyOf(name, owner));
};

/** Every credential value this isolate holds. */
export const heldSecrets = (): ReadonlyArray<string> => [
  ...new Set([...credentials.values()].flatMap((set) => [...set])),
];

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
