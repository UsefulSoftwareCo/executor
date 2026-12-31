export type MatchPart = { readonly text: string } | "field" | "handle" | "base64";

export const handleSource = "exsec2?_[0-9a-f]+_";
export const maxMatchSteps = 8_000_000;

export interface MatchSteps {
  left: number;
}

const base64Run = /[A-Za-z0-9+/]+/gu;

const spend = (steps: MatchSteps, count: number) => {
  steps.left -= count;
  return steps.left >= 0;
};

const base64Ends = (received: string) => {
  const ends = new Uint32Array(received.length + 1);
  for (let at = 0; at < ends.length; at++) ends[at] = at;
  for (const { 0: run, index } of received.matchAll(base64Run))
    ends.fill(index + run.length, index, index + run.length);
  return ends;
};

const paddedEnd = (received: string, runEnd: number, fits: Uint8Array) => {
  const padding = received.startsWith("==", runEnd) ? 2 : received[runEnd] === "=" ? 1 : 0;
  for (let end = runEnd + padding; end >= runEnd; end--) if (fits[end] === 1) return end;
  return -1;
};

export const matchParts = (
  parts: readonly MatchPart[],
  received: string,
  steps: MatchSteps,
): readonly string[] | undefined => {
  const size = received.length + 1;
  if (!spend(steps, size)) return undefined;
  const handles = new Map(
    [...received.matchAll(new RegExp(handleSource, "gu"))].map(({ 0: handle, index }) => [
      index,
      index + handle.length,
    ]),
  );
  const runEnds = parts.includes("base64") ? base64Ends(received) : undefined;

  const fitting: Uint8Array[] = [];
  let fits = new Uint8Array(size);
  fits[received.length] = 1;
  for (const part of parts.toReversed()) {
    if (!spend(steps, size)) return undefined;
    fitting.push(fits);
    const rest = fits;
    fits = new Uint8Array(size);
    if (part === "field") fits.fill(1, 0, rest.lastIndexOf(1) + 1);
    else if (part === "handle") {
      for (const [start, end] of handles) fits[start] = rest[end]!;
    } else if (part === "base64") {
      let last = -1;
      for (let at = received.length; at >= 0; at--) {
        const runEnd = runEnds![at]!;
        if (at === runEnd) last = paddedEnd(received, runEnd, rest);
        else if (last < 0 && rest[at] === 1) last = at;
        if (last >= 0) fits[at] = 1;
      }
    } else
      for (let at = rest.indexOf(1, part.text.length); at !== -1; at = rest.indexOf(1, at + 1)) {
        if (!spend(steps, part.text.length)) return undefined;
        if (received.startsWith(part.text, at - part.text.length)) fits[at - part.text.length] = 1;
      }
  }
  if (fits[0] !== 1) return undefined;

  const taken: string[] = [];
  let at = 0;
  for (const part of parts) {
    const rest = fitting.pop()!;
    const start = at;
    if (part === "field") at = rest.indexOf(1, start);
    else if (part === "handle") at = handles.get(start)!;
    else if (part === "base64") {
      const runEnd = runEnds![start]!;
      const padded = paddedEnd(received, runEnd, rest);
      at = padded >= 0 ? padded : rest.lastIndexOf(1, runEnd);
    } else {
      at += part.text.length;
      continue;
    }
    taken.push(received.slice(start, at));
  }
  return taken;
};
