const backslash = 0x5c;
const hex = "0123456789abcdef";
const window = 65_536;
const nonAscii = /[\u0080-￿]/;

/**
 * ASCII bytes as text. Decoders, workerd's and Node's alike, give ASCII-only input a one-byte
 * string, whatever representation the text it came from had.
 */
const oneByte = (codes: Uint8Array) => new TextDecoder().decode(codes);

const wideUnits = (text: string) => {
  if (!nonAscii.test(text)) return 0;
  let count = 0;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) >= 0x80) count++;
  return count;
};

/**
 * Write a JSON text's non-ASCII code units as `\u` escapes, window by window, carrying whether the
 * last character was an escaping backslash. A JSON document can hold non-ASCII characters only
 * inside its strings, where an escape parses to the same character. One right after an escaping
 * backslash cannot be part of valid JSON, so the text is then rejected rather than escaped into
 * something that parses.
 */
const asciiJson = () => {
  let escaping = false;
  const codes = new Uint8Array(window * 6);
  const encoder = new TextEncoder();
  return (text: string) => {
    if (!nonAscii.test(text)) {
      let run = 0;
      while (run < text.length && text.charCodeAt(text.length - 1 - run) === backslash) run++;
      escaping = (run === text.length && escaping) !== (run % 2 === 1);
      return oneByte(encoder.encode(text));
    }
    let length = 0;
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code < 0x80) {
        escaping = code === backslash && !escaping;
        codes[length++] = code;
        continue;
      }
      if (escaping) return undefined;
      codes[length++] = backslash;
      codes[length++] = 0x75;
      for (let shift = 12; shift >= 0; shift -= 4)
        codes[length++] = hex.charCodeAt((code >> shift) & 0xf);
    }
    return oneByte(codes.subarray(0, length));
  };
};

/**
 * Collect a downloaded document's text from its decoded chunks. It is JSON when its first character
 * other than whitespace is `{`. A JavaScript engine stores a string with even one non-ASCII
 * character at two bytes per character, so one accented letter in a 30 MB document makes its text
 * take 60 MB. A JSON document's non-ASCII characters are therefore written as six-byte `\u`
 * escapes when that makes its text smaller than two bytes per character; its text is then ASCII,
 * one byte per character, and parses to the same value. `text()` is undefined for JSON whose
 * escaping found it invalid.
 */
export const documentText = () => {
  const pieces: string[] = [];
  let length = 0;
  let wide = 0;
  const add = (text: string) => {
    if (text.length === 0) return;
    pieces.push(text);
    length += text.length;
    wide += wideUnits(text);
  };
  const text = () => {
    let json = false;
    for (const piece of pieces) {
      const start = piece.trimStart();
      if (start.length === 0) continue;
      json = start.startsWith("{");
      break;
    }
    if (!json || wide === 0 || wide * 4 >= length - wide) return { text: pieces.join(""), json };
    const ascii = asciiJson();
    const escaped: string[] = [];
    for (const [index, piece] of pieces.entries()) {
      for (let start = 0; start < piece.length; start += window) {
        const part = ascii(piece.slice(start, start + window));
        if (part === undefined) return undefined;
        escaped.push(part);
      }
      pieces[index] = "";
    }
    return { text: escaped.join(""), json };
  };
  return { add, text };
};
