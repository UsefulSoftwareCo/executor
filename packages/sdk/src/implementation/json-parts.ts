import { putEntry } from "@executor-js/utils/schema-definitions";

export class JsonPartsInvalid extends Error {}

const deepest = 8;

const quote = 34;
const backslash = 92;
const isSpace = (code: number) => code === 32 || code === 10 || code === 13 || code === 9;
const opens = (code: number) => code === 123 || code === 91;
const closes = (code: number) => code === 125 || code === 93;

const stringEnd = (text: string, from: number) => {
  let at = from + 1;
  while (true) {
    const end = text.indexOf('"', at);
    if (end < 0) return -1;
    let before = end - 1;
    while (text.charCodeAt(before) === backslash) before -= 1;
    if ((end - before) % 2 === 1) return end + 1;
    at = end + 1;
  }
};
const valueEnd = (text: string, from: number) => {
  const first = text.charCodeAt(from);
  if (first === quote) return stringEnd(text, from);
  let at = from;
  if (!opens(first)) {
    while (at < text.length) {
      const code = text.charCodeAt(at);
      if (code === 44 || closes(code) || isSpace(code)) return at;
      at += 1;
    }
    return -1;
  }
  let depth = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (code === quote) {
      at = stringEnd(text, at);
      if (at < 0) return -1;
      continue;
    }
    at += 1;
    if (opens(code)) depth += 1;
    else if (closes(code) && --depth === 0) return at;
  }
  return -1;
};

export const parseJsonParts = async (
  next: () => Promise<string | undefined>,
  partChars = 512 * 1024,
): Promise<unknown> => {
  let text = "";
  let at = 0;
  let ended = false;
  const more = async (chars: number) => {
    const parts = [text.slice(at)];
    let length = parts[0]!.length;
    at = 0;
    while (!ended && length < chars) {
      const part = await next();
      if (part === undefined) ended = true;
      else {
        parts.push(part);
        length += part.length;
      }
    }
    text = parts.join("");
  };
  const code = async () => {
    while (true) {
      while (at < text.length && isSpace(text.charCodeAt(at))) at += 1;
      if (at < text.length) return text.charCodeAt(at);
      if (ended) return -1;
      await more(1);
    }
  };
  const expect = async (wanted: string) => {
    if ((await code()) !== wanted.charCodeAt(0)) throw new JsonPartsInvalid();
    at += 1;
  };
  const value = async (depth: number): Promise<unknown> => {
    const first = await code();
    while (true) {
      const end = valueEnd(text, at);
      if (end >= 0 || ended) {
        const whole = JSON.parse(text.slice(at, end < 0 ? text.length : end)) as unknown;
        at = end < 0 ? text.length : end;
        return whole;
      }
      const held = text.length - at;
      if (held >= partChars && depth < deepest && opens(first))
        return first === 91 ? array(depth) : object(depth);
      await more(Math.max(held * 2, 1));
    }
  };
  const array = async (depth: number) => {
    const items: Array<unknown> = [];
    await expect("[");
    if ((await code()) === 93) {
      at += 1;
      return items;
    }
    while (true) {
      items.push(await value(depth + 1));
      if ((await code()) === 93) {
        at += 1;
        return items;
      }
      await expect(",");
    }
  };
  const object = async (depth: number) => {
    const entries: Record<string, unknown> = {};
    await expect("{");
    if ((await code()) === 125) {
      at += 1;
      return entries;
    }
    while (true) {
      if ((await code()) !== quote) throw new JsonPartsInvalid();
      const key = (await value(deepest)) as string;
      await expect(":");
      putEntry(entries, key, await value(depth + 1));
      if ((await code()) === 125) {
        at += 1;
        return entries;
      }
      await expect(",");
    }
  };
  const whole = await value(0);
  if ((await code()) !== -1) throw new JsonPartsInvalid();
  return whole;
};
