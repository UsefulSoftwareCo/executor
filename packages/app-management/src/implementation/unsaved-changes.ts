import { isServedAsIsPath, type SourceFile } from "@executor-js/sdk/core";

export const compareCharacters = 600_000;

const longLine = 500;
const wordsCompared = 1_000_000;
const nearMatchesTried = 40;
const nearCandidates = 400;
const mostOfIt = 0.6;
const editOfPart = 0.5;
const editOfAll = 0.75;

type Texts = ReadonlyMap<string, string>;

const textsOf = (files: ReadonlyArray<SourceFile>): Texts =>
  new Map(
    files.flatMap((file) =>
      "content" in file && !("encoding" in file) && !isServedAsIsPath(true, file.path)
        ? [[file.path, file.content] as const]
        : [],
    ),
  );

export const sameTexts = (left: ReadonlyArray<SourceFile>, right: ReadonlyArray<SourceFile>) => {
  const [one, other] = [textsOf(left), textsOf(right)];
  return one.size === other.size && [...one].every(([path, text]) => other.get(path) === text);
};

const telling = /(?:[\p{L}\p{N}][^\p{L}\p{N}]*){4}/u;
const spaces = /\s{2,}|[^\S ]/u;

const linesOf = (text: string) => {
  const lines = new Set<string>();
  for (let from = 0; from <= text.length;) {
    const end = text.indexOf("\n", from);
    const line = text.slice(from, end === -1 ? text.length : end).trim();
    if (telling.test(line)) lines.add(spaces.test(line) ? line.replaceAll(/\s+/gu, " ") : line);
    from = end === -1 ? text.length + 1 : end + 1;
  }
  return lines;
};

const union = (sets: Iterable<ReadonlySet<string>>) => {
  const all = new Set<string>();
  for (const set of sets) for (const line of set) all.add(line);
  return all;
};

const wordsOf = (line: string) => new Set(line.match(/[\p{L}\p{N}_]+/gu) ?? []);

const alike = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.max(1, left.size + right.size - shared);
};
const couldBeAlike = (left: number, right: number, needed: number) =>
  Math.min(left, right) >= needed * Math.max(left, right);

const characters = (texts: Texts) =>
  [...texts.values()].reduce((total, text) => total + text.length, 0);

export const missingChanges = (
  sources: {
    readonly saved: ReadonlyArray<SourceFile>;
    readonly running: ReadonlyArray<SourceFile>;
    readonly next: ReadonlyArray<SourceFile>;
  },
  limit: number = compareCharacters,
): ReadonlyArray<string> | undefined => {
  const saved = textsOf(sources.saved);
  const running = textsOf(sources.running);
  const next = textsOf(sources.next);
  if (characters(saved) + characters(running) + characters(next) > limit) return undefined;
  const paths = [...new Set([...running.keys(), ...saved.keys(), ...next.keys()])].filter(
    (path) => running.get(path) !== saved.get(path) || running.get(path) !== next.get(path),
  );
  const changed = paths.filter((path) => running.get(path) !== saved.get(path));
  if (changed.length === 0) return [];
  const linesIn = (texts: Texts) =>
    new Map(paths.map((path) => [path, linesOf(texts.get(path) ?? "")] as const));
  const savedIn = linesIn(saved);
  const runningIn = linesIn(running);
  const savedLines = union(savedIn.values());
  const runningLines = union(runningIn.values());
  const nextLines = union(linesIn(next).values());
  const newLines = [...nextLines].filter(
    (line) => !savedLines.has(line) && !runningLines.has(line),
  );
  const longWritten = newLines.some((line) => line.length > longLine);
  const written = newLines
    .filter((line) => line.length <= longLine)
    .slice(0, nearCandidates)
    .map(wordsOf);
  let wordsLeft = wordsCompared;
  const edited = (line: string, needed: number) => {
    if (line.length > longLine) return longWritten;
    const words = wordsOf(line);
    return written.some((candidate) => {
      if (wordsLeft < 0 || !couldBeAlike(words.size, candidate.size, needed)) return false;
      wordsLeft -= words.size;
      return alike(words, candidate) >= needed;
    });
  };
  const counted = changed.map((path) => {
    const added = [...(runningIn.get(path) ?? [])].filter((line) => !savedLines.has(line));
    const removed = [...(savedIn.get(path) ?? [])].filter((line) => !runningLines.has(line));
    const gone = added.filter((line) => !nextLines.has(line));
    return {
      path,
      changes: added.length + removed.length,
      lost:
        gone.length -
        gone
          .slice(0, nearMatchesTried)
          .filter((line) => edited(line, gone.length < added.length ? editOfPart : editOfAll))
          .length +
        removed.filter((line) => nextLines.has(line)).length,
    };
  });
  if (wordsLeft < 0) return undefined;
  const total = (of: "changes" | "lost") => counted.reduce((sum, file) => sum + file[of], 0);
  if (total("lost") === 0 || total("lost") < total("changes") * mostOfIt) return [];
  return counted
    .filter(({ lost, changes }) => lost > 0 && lost >= changes * mostOfIt)
    .map(({ path }) => path)
    .toSorted();
};
