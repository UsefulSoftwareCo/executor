import { Redacted } from "effect";
const uuid = String.raw`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`;
const hex = String.raw`[0-9a-fA-F]{32,}`;
const prefixed = String.raw`[a-z]+_(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{12,}`;
const cuid = String.raw`[a-z](?=[a-z0-9]*[0-9])[a-z0-9]{23,31}`;
const iso = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})`;
const loopback = String.raw`(?:127\.0\.0\.1|localhost|\[::1\])(?::|%3A)\d{1,5}`;
const callReference = String.raw`call_[0-9a-hjkmnp-tv-z]{14}`;
const generated = String.raw`(?:[a-z]+_)?[A-Za-z0-9]{32}`;
const escapedQuote = String.raw`%(?:25)*22`;
const publisherId = String.raw`(?<=publishers[:/])[a-z2-7]{24}`;

const token = new RegExp(
  `(?<iso>${iso})|(?<loopback>${loopback})|(?:(?<=${escapedQuote})|(?<![A-Za-z0-9_-])(?!(?<=%)(?:25)*22))(?<id>(?:[a-z]+_)?(?:${uuid})|${hex}|${callReference}|${prefixed}|${cuid}|${generated}|${publisherId})(?![A-Za-z0-9_-])`,
  "g",
);
const month = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const clock = String.raw`\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM)`;
const shownTime = new RegExp(
  String.raw`\b${month} \d{1,2}(?:, \d{4})?(?:,? ${clock})?|\b\d{1,2}/\d{1,2}/\d{4}(?:, ${clock})?|(?<![\d:])\b${clock}\b`,
  "g",
);
const shownCode = /^(\s*- code: )"?([0-9a-f]{7,12})"?$/gm;
const shortCommit = /(?<![\w-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,12}(?![\w-])/g;
const keyStart = /\b(exp_)[A-Za-z0-9_-]{1,8}…/g;
const keyValue = /\b(exp_)[A-Za-z0-9_-]{48,}(?![A-Za-z0-9_-])/g;
const sessionAddress = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?= · Last active)/g;
const relativePhrase = String.raw`(?:now|yesterday|last (?:month|year)|\d+ (?:minute|hour|day|month|year)s? ago)`;
const shownRelative = new RegExp(String.raw`^(\s*- time: )${relativePhrase}$`, "gm");

const durationKey = /(?:^d|D)uration(?:Ms|Seconds)?$/;
const shownDuration = /(?<![\w.])(?:\d+ ms|\d+\.\d s)(?![\w.])/g;
const timestampKey = /(?:At|_at|Time|_time|timestamp|Timestamp|expires|Expires)$/;
const shortRevision = /^[0-9a-f]{12}$/;
const shownRevision = /("revision":\s*")([0-9a-f]{12})"/g;
const tenYears = 10 * 366 * 24 * 60 * 60_000;

export const shownVolatileText: ReadonlyArray<readonly [string, string]> = [
  [shownTime.source, "<time>"],
  [shownDuration.source, "<duration>"],
  [String.raw`^\s*(?=[0-9a-f]*\d)[0-9a-f]{7,12}\s*$`, "<commit>"],
  [String.raw`^\s*${relativePhrase}\s*$`, "<time>"],
];

const units: ReadonlyArray<readonly [string, number]> = [
  ["d", 24 * 60 * 60_000],
  ["h", 60 * 60_000],
  ["m", 60_000],
  ["s", 1_000],
  ["ms", 1],
];

export const relativeTime = (millis: number, t0: number) => {
  const delta = millis - t0;
  if (delta === 0) return "<t:+0>";
  const sign = delta < 0 ? "-" : "+";
  const magnitude = Math.abs(delta);
  const [unit, size] = units.find(([, size]) => magnitude % size === 0) ?? ["ms", 1];
  return `<t:${sign}${magnitude / size}${unit}>`;
};

export interface Normaliser {
  readonly value: (input: unknown) => unknown;
  readonly text: (input: string) => string;
  readonly id: (raw: string) => string;
}

export const makeNormaliser = (options: {
  readonly t0: number | undefined;
  readonly time?: "relative" | "wall";
  readonly paths?: Readonly<Record<string, string>>;
}): Normaliser => {
  const paths = Object.entries(options.paths ?? {}).toSorted(
    ([left], [right]) => right.length - left.length,
  );
  const time = (millis: number) =>
    options.time === "wall"
      ? "<t:wall>"
      : options.t0 === undefined
        ? "<time>"
        : relativeTime(millis, options.t0);
  const ids = new Map<string, number>();
  const addresses = new Map<string, number>();
  const addressFor = (raw: string) => {
    const known = addresses.get(raw) ?? addresses.size + 1;
    addresses.set(raw, known);
    return `<address:${known}>`;
  };
  const idFor = (raw: string) => {
    const key = raw.toLowerCase();
    const known = ids.get(key);
    if (known !== undefined) return `<id:${known}>`;
    const next = ids.size + 1;
    ids.set(key, next);
    return `<id:${next}>`;
  };
  const text = (input: string) =>
    paths
      .reduce((replaced, [path, label]) => replaced.replaceAll(path, label), input)
      .replace(keyValue, (match, prefix: string) =>
        options.t0 === undefined ? `${prefix}<key>` : match,
      )
      .replace(token, (match, ...rest) => {
        const groups = rest.at(-1) as Record<string, string | undefined>;
        if (groups.iso !== undefined) return time(Date.parse(match));
        if (groups.loopback !== undefined) return "<loopback>";
        return idFor(match);
      })
      .replace(shownTime, (match) => (options.t0 === undefined ? "<time>" : match))
      .replace(shownRelative, (match, lead: string) =>
        options.t0 === undefined ? `${lead}<time>` : match,
      )
      .replace(shownDuration, (match) => (options.t0 === undefined ? "<duration>" : match))
      .replace(shownCode, (match, lead: string, commit: string) =>
        options.t0 === undefined ? `${lead}${idFor(commit)}` : match,
      )
      .replace(
        shownRevision,
        (_match, lead: string, revision: string) => `${lead}${idFor(revision)}"`,
      )
      .replace(shortCommit, (match) => (options.t0 === undefined ? idFor(match) : match))
      .replace(keyStart, (match, prefix: string) =>
        options.t0 === undefined ? `${prefix}<key-start>…` : match,
      )
      .replace(sessionAddress, (match) => (options.t0 === undefined ? addressFor(match) : match));
  const value = (input: unknown, key?: string): unknown => {
    if (typeof input === "string")
      return key === "revision" && shortRevision.test(input) ? idFor(input) : text(input);
    if (
      typeof input === "number" &&
      key !== undefined &&
      timestampKey.test(key) &&
      (options.time === "wall" || Math.abs(input - (options.t0 ?? input)) < tenYears)
    )
      return time(input);
    if (
      typeof input === "number" &&
      key !== undefined &&
      options.t0 === undefined &&
      durationKey.test(key)
    )
      return "<duration>";
    if (Redacted.isRedacted(input)) return "<redacted>";
    if (input instanceof Date) return time(input.getTime());
    if (Array.isArray(input)) return input.map((item) => value(item));
    if (input !== null && typeof input === "object")
      return Object.fromEntries(
        Object.entries(input).map(([entry, item]) => [text(entry), value(item, entry)]),
      );
    return input;
  };
  return { value: (input) => value(input), text, id: idFor };
};
