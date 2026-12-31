export const charactersRead = 1_000_000;
export const returnsRead = 200;
export const placesNamed = 5;
const charactersBack = 20_000;
const levelsBack = 50;
const headCharacters = 600;
const longestPath = 200;

const notCode =
  /\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[^])*`?/gu;
const codeOnly = (text: string) => text.replace(notCode, (found) => found.replace(/[^\n]/gu, " "));

const returned = /\breturn[ \t]+HttpServerResponse\.(json|file|fileWeb)\(/gu;
const generator = /\bfunction\s?\*\s?[\w$]{0,80}\s?$/u;
const control = /\b(?:if|for|while|switch|catch)\s?$/u;
const block =
  /(?:^|[;{}]|\b(?:else|try|catch|finally|do)|\bcase\b[^\n;{}]{0,100}:|\bdefault\s?:)$/u;

type Scope = "generator" | "block" | "other";

const scopeOf = (head: string): Scope => {
  if (!head.endsWith(")")) return block.test(head) ? "block" : "other";
  let closed = 0;
  for (let index = head.length - 1; index >= 0; index -= 1) {
    if (head[index] === ")") closed += 1;
    else if (head[index] === "(" && (closed -= 1) === 0) {
      const before = head.slice(0, index);
      return generator.test(before) ? "generator" : control.test(before) ? "block" : "other";
    }
  }
  return "other";
};

const endsGenerator = (code: string, at: number) => {
  let closed = 0;
  let levels = 0;
  for (let index = at - 1; index >= Math.max(0, at - charactersBack); index -= 1) {
    if (code[index] === "}") closed += 1;
    else if (code[index] === "{" && closed > 0) closed -= 1;
    else if (code[index] === "{") {
      const scope = scopeOf(code.slice(Math.max(0, index - headCharacters), index).trimEnd());
      if (scope !== "block" || (levels += 1) > levelsBack) return scope === "generator";
    }
  }
  return false;
};

const lineOf = (text: string, at: number) => {
  let line = 1;
  for (let next = text.indexOf("\n"); next !== -1 && next < at; next = text.indexOf("\n", next + 1))
    line += 1;
  return line;
};

const unrun = (files: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const code = Object.entries(files).filter(
    ([path]) => /\.[cm]?ts$/u.test(path) && !path.startsWith("ui/") && !path.includes(".test."),
  );
  if (code.reduce((total, [, text]) => total + text.length, 0) > charactersRead) return [];
  const named: Array<string> = [];
  let made: string | undefined;
  let found = 0;
  let read = 0;
  for (const [path, text] of code) {
    if (read >= returnsRead) break;
    if (!text.includes("HttpServerResponse.")) continue;
    const readable = codeOnly(text);
    for (const match of readable.matchAll(returned)) {
      if ((read += 1) > returnsRead) break;
      if (!endsGenerator(readable, match.index)) continue;
      made ??= match[1];
      found += 1;
      if (found <= placesNamed)
        named.push(`${path.slice(-longestPath)} line ${lineOf(text, match.index)}`);
    }
  }
  if (made === undefined) return [];
  const more = found > placesNamed ? ` and at least ${found - placesNamed} more` : "";
  return [
    `${named.join(", ")}${more}: a "yield*" is missing. HttpServerResponse.${made} gives an Effect that makes the response, not the response, so a route that ends there answers 500. Write "return yield* HttpServerResponse.${made}(…)" and deploy again.`,
  ];
};

export const unrunResponses: typeof unrun = (files) => {
  try {
    return unrun(files);
  } catch {
    return [];
  }
};
