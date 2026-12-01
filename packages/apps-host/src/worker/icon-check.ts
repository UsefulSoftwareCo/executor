import { SaxesParser } from "saxes";

export const ICON_BYTES = 64 * 1024;

export type IconType = "image/png" | "image/webp" | "image/svg+xml";

export type IconChecked =
  | { readonly ok: true; readonly mimeType: IconType; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: string };

const svgNamespace = "http://www.w3.org/2000/svg";

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, at = 0) =>
  prefix.every((byte, index) => bytes[at + index] === byte);

const signature = (bytes: Uint8Array): IconType | undefined =>
  startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    ? "image/png"
    : startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
      ? "image/webp"
      : undefined;

const svgProblem = (content: string): string | undefined => {
  let doctype = /<!(?:DOCTYPE|ENTITY)/iu.test(content);
  let malformed: string | undefined;
  let root: boolean | undefined;
  let instruction = false;
  let element: string | undefined;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", () => {
    malformed ??= "it could not be parsed";
  });
  parser.on("doctype", () => {
    doctype = true;
  });
  parser.on("processinginstruction", () => {
    instruction = true;
  });
  parser.on("opentag", (tag) => {
    if (root === undefined)
      root =
        tag.local === "svg" &&
        tag.uri === svgNamespace &&
        tag.attributes["xmlns"]?.value === svgNamespace;
    if (element !== undefined) return;
    const name = tag.local.toLowerCase();
    if (name === "script" || name === "foreignobject") {
      element =
        name === "script"
          ? "it has a script element, and an icon can't run scripts"
          : "it has a foreignObject element, and an icon can't embed other content";
      return;
    }
    for (const attribute of Object.values(tag.attributes)) {
      const attributeName = attribute.local.toLowerCase();
      if (attributeName.startsWith("on")) {
        element = "it has an event-handler attribute, and an icon can't run scripts";
        return;
      }
      if (attributeName === "href" && !attribute.value.trim().startsWith("#")) {
        element = "it links to another file, and an icon can't load other files";
        return;
      }
    }
  });
  try {
    parser.write(content).close();
  } catch {
    malformed ??= "it could not be read";
  }
  if (doctype) return "it declares a DOCTYPE or entities";
  if (malformed !== undefined || root === undefined)
    return `it is not well-formed XML: ${malformed ?? "it has no root element"}`;
  if (!root) return `it must be one <svg xmlns="${svgNamespace}"> element`;
  if (instruction) return "it has a processing instruction";
  return element;
};

const svgText = (bytes: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

export const checkIcon = (bytes: Uint8Array): IconChecked => {
  if (bytes.byteLength > ICON_BYTES)
    return {
      ok: false,
      reason: `it has ${bytes.byteLength} bytes, over the limit of ${ICON_BYTES}`,
    };
  const image = signature(bytes);
  if (image !== undefined) return { ok: true, mimeType: image, bytes };
  const text = svgText(bytes);
  if (text === undefined || !/<svg[\s>]/u.test(text))
    return { ok: false, reason: "its bytes are not a PNG, WebP or SVG image" };
  const problem = svgProblem(text);
  return problem === undefined
    ? { ok: true, mimeType: "image/svg+xml", bytes }
    : { ok: false, reason: problem };
};

export const dataBytes = (
  src: string,
):
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: string } => {
  const match = /^data:([^,]*?)(;base64)?,(.*)$/su.exec(src);
  if (match === null) return { ok: false, reason: "it is not a data: URI" };
  const body = match[3] ?? "";
  try {
    return match[2] !== undefined
      ? { ok: true, bytes: Uint8Array.from(atob(body), (char) => char.charCodeAt(0)) }
      : { ok: true, bytes: new TextEncoder().encode(decodeURIComponent(body)) };
  } catch {
    return { ok: false, reason: "its data could not be decoded" };
  }
};
