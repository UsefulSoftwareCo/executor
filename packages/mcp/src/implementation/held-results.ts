import type { ResultSize } from "./result-room.ts";

const mostPieces = 32;
const sampled = 8;
const deepest = 4;

interface Tracked {
  readonly bytes: number;
  readonly pieces: ReadonlyArray<WeakRef<object>>;
  readonly text: boolean;
}

const evenly = (items: ReadonlyArray<unknown>) =>
  items.length <= sampled
    ? items
    : Array.from(
        { length: sampled },
        (_, at) => items[Math.floor((at * (items.length - 1)) / (sampled - 1))],
      );

const piecesOf = (value: object) => {
  const pieces: Array<WeakRef<object>> = [];
  let level: ReadonlyArray<object> = [value];
  for (let depth = 0; depth < deepest && level.length > 0; depth += 1) {
    const next: Array<object> = [];
    for (const piece of level) {
      if (pieces.length === mostPieces) return pieces;
      pieces.push(new WeakRef(piece));
      for (const item of evenly(Array.isArray(piece) ? piece : Object.values(piece)))
        if (typeof item === "object" && item !== null) next.push(item);
    }
    level = next;
  }
  return pieces;
};

export interface HeldBytes {
  readonly alive: number;
  readonly text: number;
}

export const makeHeldResults = () => {
  let tracked: Array<Tracked> = [];
  return {
    add: (value: unknown, { memory, longText }: ResultSize) => {
      tracked.push({
        bytes: memory,
        pieces: typeof value === "object" && value !== null ? piecesOf(value) : [],
        text: longText * 2 >= memory,
      });
    },
    bytes: (): HeldBytes => {
      let alive = 0;
      let text = 0;
      tracked = tracked.filter((result) => {
        if (result.pieces.some((piece) => piece.deref() !== undefined)) {
          alive += result.bytes;
          return true;
        }
        if (result.text) text += result.bytes;
        return result.text;
      });
      return { alive, text };
    },
  };
};
export type HeldResults = ReturnType<typeof makeHeldResults>;
