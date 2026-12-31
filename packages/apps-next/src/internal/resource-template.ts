const templatePieces = (template: string): ReadonlyArray<string> => {
  const pieces: Array<string> = [];
  let start = 0;
  let open = template.indexOf("{");
  while (open !== -1) {
    const close = template.indexOf("}", open);
    if (close === -1) break;
    if (close > open + 1) {
      pieces.push(template.slice(start, open), template.slice(open, close + 1));
      start = close + 1;
    }
    open = template.indexOf("{", close);
  }
  return [...pieces, template.slice(start)].filter((piece) => piece !== "");
};

const slash = 0x2f;
const isLineBreak = (unit: number) =>
  unit === 0x0a || unit === 0x0d || unit === 0x2028 || unit === 0x2029;
const isInsideCharacter = (text: string, index: number) =>
  (text.charCodeAt(index - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(index) & 0xfc00) === 0xdc00;

const literalEnds = (literal: string, text: string): ReadonlyArray<number> => {
  const restarts = new Uint32Array(literal.length);
  for (let index = 1, matched = 0; index < literal.length; index++) {
    while (matched > 0 && literal[index] !== literal[matched]) matched = restarts[matched - 1] ?? 0;
    if (literal[index] === literal[matched]) matched++;
    restarts[index] = matched;
  }
  const ends: Array<number> = [];
  for (let index = 0, matched = 0; index < text.length; index++) {
    while (matched > 0 && text[index] !== literal[matched]) matched = restarts[matched - 1] ?? 0;
    if (text[index] === literal[matched]) matched++;
    if (matched === literal.length) {
      ends.push(index + 1);
      matched = restarts[matched - 1] ?? 0;
    }
  }
  return ends;
};

/** Whether a URI is one of a template's: each `{name}` stands for one segment, `{+name}` for any text. */
export const matchesTemplate = (template: string, uri: string): boolean => {
  let reached = new Uint8Array(uri.length + 1);
  reached[0] = 1;
  for (const piece of templatePieces(template)) {
    const next = new Uint8Array(uri.length + 1);
    if (piece.startsWith("{")) {
      const anyText = piece.startsWith("{+");
      let filling = false;
      for (let index = 0; index < uri.length; index++) {
        const unit = uri.charCodeAt(index);
        filling =
          (filling || reached[index] === 1) && (anyText ? !isLineBreak(unit) : unit !== slash);
        if (filling && !isInsideCharacter(uri, index + 1)) next[index + 1] = 1;
      }
    } else
      for (const end of literalEnds(piece, uri))
        if (reached[end - piece.length] === 1 && !isInsideCharacter(uri, end)) next[end] = 1;
    reached = next;
  }
  return reached[uri.length] === 1;
};
