import { Base64 } from "effect/encoding";

const percentEncoded = /(?:%[0-9a-f]{2})+/gi;
const maxDecodings = 3;

const percentDecoded = (text: string) =>
  text.replace(percentEncoded, (run) =>
    new TextDecoder().decode(
      Uint8Array.from(run.slice(1).split("%"), (byte) => Number.parseInt(byte, 16)),
    ),
  );

const readings = (text: string): ReadonlyArray<string> => {
  const found = new Set([text]);
  let latest: ReadonlyArray<string> = [text];
  for (let decoded = 0; decoded < maxDecodings && latest.length > 0; decoded += 1) {
    latest = [
      ...new Set(
        latest.flatMap((each) => [percentDecoded(each), percentDecoded(each.replaceAll("+", " "))]),
      ),
    ].filter((each) => !found.has(each));
    for (const each of latest) found.add(each);
  }
  return [...found];
};

const writings = (value: string): ReadonlyArray<string> => {
  const base64 = Base64.encode(value).replace(/=+$/u, "");
  return [value, base64, base64.replaceAll("+", "-").replaceAll("/", "_")];
};

export const containsValue = (text: string, value: string): boolean => {
  const present = value.trim();
  if (present === "") return false;
  const found = readings(text);
  return writings(present).some((written) => found.some((reading) => reading.includes(written)));
};
