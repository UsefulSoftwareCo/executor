export type Look = "here" | "gone" | "unknown";

export type Standing =
  | { readonly kind: "started"; readonly missed: boolean }
  | { readonly kind: "alone"; readonly until: number }
  | { readonly kind: "kept" }
  | { readonly kind: "lapsed" };

export const takeOverMs = 15 * 60_000;

export const savingMs = 5 * 60_000;

export const atStart: Standing = { kind: "started", missed: false };

export type Seen = {
  readonly look: Look;
  readonly wanted: boolean;
  readonly now: number;
  readonly deadline: number;
};

export const standingAfter = (before: Standing, seen: Seen): Standing => {
  if (before.kind === "kept" || before.kind === "lapsed") return before;
  if (before.kind === "started") {
    if (seen.look !== "gone") return atStart;
    if (!before.missed) return { kind: "started", missed: true };
    return seen.wanted
      ? { kind: "kept" }
      : {
          kind: "alone",
          until: Math.max(seen.now, Math.min(seen.now + takeOverMs, seen.deadline - savingMs)),
        };
  }
  if (seen.wanted) return { kind: "kept" };
  return seen.now >= before.until ? { kind: "lapsed" } : before;
};

export type Started = { readonly pid: number; readonly at: string };

export const lookAt = (starter: Started, now: string | undefined | "gone"): Look =>
  now === undefined ? "unknown" : now !== "gone" && now === starter.at ? "here" : "gone";

export const startedAt = (stat: string): string | undefined | "gone" => {
  const end = stat.lastIndexOf(")");
  const fields = stat
    .slice(end + 1)
    .trim()
    .split(" ");
  const [state, start] = [fields[0], fields[19]];
  if (end < 0 || start === undefined || !/^\d+$/u.test(start)) return undefined;
  return state === "Z" || state === "X" ? "gone" : start;
};

export const isWork = (path: string): boolean =>
  /^\/(?:[^/]+\/)*xnr-[A-Za-z0-9]{6}$/u.test(path) && !path.split("/").includes("..");

export const longestRootLength = 60;

export const workRoot = (temporary: string): string =>
  /^\/[\w./+-]*$/u.test(temporary) && temporary.length <= longestRootLength ? temporary : "/tmp";

export const workRoots = (temporary: string): ReadonlyArray<string> => [
  ...new Set([workRoot(temporary), "/tmp"]),
];

export const clearAfterMs = 60 * 60_000;

export const clearUnknownAfterMs = 7 * 60 * 60_000;

export type Left = {
  readonly age: number;
  readonly known: boolean;
  readonly looks: ReadonlyArray<Look>;
};

export const mayClear = ({ age, known, looks }: Left): boolean =>
  looks.length > 0 &&
  looks.every((look) => look === "gone") &&
  age >= (known ? clearAfterMs : clearUnknownAfterMs);

export const keepsOwnFolder = (standing: Standing) =>
  standing.kind === "alone" || standing.kind === "lapsed";
