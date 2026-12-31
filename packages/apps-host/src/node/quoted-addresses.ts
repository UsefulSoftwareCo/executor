import { parseUrl } from "@executor-js/utils/url";

const addressesRead = 5_000;
const addressesCompared = 500;
const lineRead = 300;
export const codeCharacters = 1_000_000;

const isServerCode = (path: string) =>
  /\.[cm]?[jt]sx?$/u.test(path) &&
  !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) &&
  !path.startsWith("ui/");

const textBefore = (text: string, at: number) => text.slice(Math.max(0, at - lineRead), at);
const lastLine = (text: string) => text.slice(text.lastIndexOf("\n") + 1);

export interface Surroundings {
  readonly before: string;
  readonly after: string;
}

const blockComments = (text: string) => {
  const opening = /(?:^|[\s;,(){}[\]])\/\*/gu;
  const closing = /\*\//gu;
  let inside = false;
  const nextFrom = (index: number) => {
    const edge = inside ? closing : opening;
    edge.lastIndex = index;
    return edge.exec(text) === null ? Number.POSITIVE_INFINITY : edge.lastIndex;
  };
  let next = nextFrom(0);
  return (at: number) => {
    while (next <= at) {
      const from = next;
      inside = !inside;
      next = nextFrom(from);
    }
    return inside;
  };
};

interface Address {
  readonly path: string;
  readonly url: URL;
}

export const addressesIn = (
  files: Readonly<Record<string, string>>,
  {
    quoted,
    isWanted,
    keyOf,
    isPlaceholder = () => false,
  }: {
    readonly quoted: RegExp;
    readonly isWanted: (address: URL) => boolean;
    readonly keyOf: (address: URL) => string;
    readonly isPlaceholder?: (url: URL, around: Surroundings) => boolean;
  },
) => {
  const addresses = new Map<string, Address>();
  const code = Object.entries(files).filter(([path]) => isServerCode(path));
  if (code.reduce((sum, [, text]) => sum + text.length, 0) > codeCharacters) return addresses;
  const wanted = new Map<string, URL | undefined>();
  let read = 0;
  for (const [path, text] of code) {
    const isInBlockComment = blockComments(text);
    for (const found of text.matchAll(quoted)) {
      read += 1;
      if (read > addressesRead) return addresses;
      const written = (found[1] ?? "").toLowerCase();
      if (!wanted.has(written)) {
        if (wanted.size === addressesCompared) return addresses;
        const url = parseUrl(written);
        wanted.set(written, url !== null && isWanted(url) ? url : undefined);
      }
      const url = wanted.get(written);
      if (url === undefined || addresses.has(keyOf(url))) continue;
      const before = textBefore(text, found.index);
      if (isInBlockComment(found.index) || /(?:^|\s)\/\//u.test(lastLine(before))) continue;
      const end = found.index + found[0].length;
      if (!isPlaceholder(url, { before, after: text.slice(end, end + lineRead) }))
        addresses.set(keyOf(url), { path, url });
    }
  }
  return addresses;
};

export const short = (text: string, longest: number) =>
  text.length > longest ? `${text.slice(0, longest)}…` : text;
