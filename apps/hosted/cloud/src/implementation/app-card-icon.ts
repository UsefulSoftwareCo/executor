const largestIconSide = 2048;

const inlineIcon = /^data:image\/(png|jpeg|svg\+xml);base64,([A-Za-z0-9+/]*={0,2})$/u;

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

const pngSize = (bytes: Uint8Array) => {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, index) => bytes[index] !== byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

const jpegFrameMarkers = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

const jpegSize = (bytes: Uint8Array) => {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1] ?? 0;
    if (jpegFrameMarkers.has(marker))
      return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    offset += 2 + view.getUint16(offset + 2);
  }
  return undefined;
};

const sizeProblem = (size: { width: number; height: number } | undefined) =>
  size === undefined
    ? "its image header is unreadable"
    : size.width > largestIconSide || size.height > largestIconSide
      ? `it is ${size.width}x${size.height}, over ${largestIconSide} pixels a side`
      : undefined;

export const iconProblem = (src: string | undefined): string | undefined => {
  if (src === undefined) return undefined;
  const [, format, base64 = ""] = inlineIcon.exec(src) ?? [];
  if (format === undefined) return "it is not an inline PNG, JPEG or SVG image";
  const bytes = bytesOf(base64);
  if (format === "png") return sizeProblem(pngSize(bytes));
  if (format === "jpeg") return sizeProblem(jpegSize(bytes));
  return /<(?:image|foreignObject)\b/iu.test(new TextDecoder().decode(bytes))
    ? "its SVG embeds other images"
    : undefined;
};

export const drawableIcon = (src: string | undefined) =>
  src !== undefined && iconProblem(src) === undefined ? src : undefined;
