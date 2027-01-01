export const asciiJson = (text: string) => {
  let wide = 0;
  for (let at = 0; at < text.length; at++) if (text.charCodeAt(at) > 0x7f) wide++;
  if (wide === 0) return text;
  const bytes = new Uint8Array(text.length + wide * 5);
  let out = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code <= 0x7f) {
      bytes[out++] = code;
      continue;
    }
    bytes[out++] = 0x5c;
    bytes[out++] = 0x75;
    for (const digit of code.toString(16).padStart(4, "0")) bytes[out++] = digit.charCodeAt(0);
  }
  return new TextDecoder().decode(bytes);
};

const beyondOneByte = /[\u0100-\uffff]/;
export const memoryBytes = (text: string) => text.length * (beyondOneByte.test(text) ? 2 : 1);

// external: Workers RPC refuses messages over 32 MiB, two bytes per character here. Shrunk to fit, a longer text would exhaust its reader.
const messageBytes = 32 * 1024 * 1024;
const messageHeaderBytes = 64;
export const fitsInMessage = (text: string) =>
  memoryBytes(text) <= messageBytes - messageHeaderBytes;
const mostWideUnits = (messageBytes - messageHeaderBytes) / 2;

export const smallestJson = (text: string) => {
  if (text.length > mostWideUnits || !beyondOneByte.test(text)) return text;
  const most = text.length / 5;
  let wide = 0;
  for (let at = 0; at < text.length; at++)
    if (text.charCodeAt(at) > 0x7f && ++wide >= most) return text;
  return asciiJson(text);
};
