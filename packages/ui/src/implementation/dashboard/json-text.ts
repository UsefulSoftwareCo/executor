const token = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s"{}[\],:]+/gu;

const maxFormattedCharacters = 8 * 1024 * 1024;

export const formatJson = (text: string): string | undefined => {
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }
  const parts: string[] = [];
  let length = 0;
  let depth = 0;
  let opened = false;
  const add = (part: string) => {
    parts.push(part);
    length += part.length;
  };
  for (const [part] of text.matchAll(token)) {
    const closes = part === "}" || part === "]";
    if (closes) depth -= 1;
    const breaks = opened !== closes;
    if (length + part.length + (breaks ? depth * 2 : 0) > maxFormattedCharacters) return undefined;
    if (breaks) add(`\n${"  ".repeat(depth)}`);
    opened = part === "{" || part === "[";
    if (opened) depth += 1;
    add(part);
    if (part === ":") add(" ");
    if (part === ",") add(`\n${"  ".repeat(depth)}`);
  }
  return parts.join("");
};
