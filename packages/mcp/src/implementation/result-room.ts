import { Effect } from "effect";
import { ToolResultTooLarge, type ResultLimits } from "../contracts/execute.ts";

const recordedBytes = 1_000_000;
const wide = /[^\0-\u00ff]/u;
const containerBytes = 32;
const slotBytes = 8;
const separatorBytes = 2;
const longTextLength = 1_024;

const stringBytes = (value: string) => value.length * (wide.test(value) ? 2 : 1);

export interface ResultSize {
  readonly text: number;
  readonly memory: number;
  readonly longText: number;
}

export const resultSize = (value: unknown): ResultSize => {
  let text = 0;
  let memory = 0;
  let longText = 0;
  const open: Array<Iterator<unknown>> = [];
  const enter = (next: unknown) => {
    text += separatorBytes;
    memory += slotBytes;
    if (typeof next === "string") {
      const bytes = stringBytes(next);
      text += bytes;
      memory += bytes;
      if (next.length >= longTextLength) longText += bytes;
      return;
    }
    if (typeof next !== "object" || next === null) {
      text += String(next).length;
      return;
    }
    memory += containerBytes;
    if (Array.isArray(next)) {
      open.push(next.values());
      return;
    }
    for (const key in next) {
      const bytes = stringBytes(key);
      text += bytes + separatorBytes;
      memory += bytes;
    }
    open.push(Object.values(next).values());
  };
  enter(value);
  for (let current = open.at(-1); current !== undefined; current = open.at(-1)) {
    const item = current.next();
    if (item.done === true) open.pop();
    else enter(item.value);
  }
  return { text, memory, longText };
};

const measured = new WeakMap<object, ResultSize>();

export const measuredSize = (value: unknown): ResultSize | undefined => {
  if (typeof value === "string")
    return {
      text: value.length,
      memory: value.length,
      longText: value.length >= longTextLength ? value.length : 0,
    };
  return typeof value === "object" && value !== null ? measured.get(value) : undefined;
};

export const makeResultRoom = (limits: ResultLimits | undefined) => {
  const held = new Set<{ readonly holder: WeakRef<object>; readonly bytes: number }>();
  const inMemory = () => {
    let bytes = 0;
    for (const entry of held)
      if (entry.holder.deref() === undefined) held.delete(entry);
      else bytes += entry.bytes;
    return bytes;
  };
  return (
    answer: { readonly value: unknown },
    arrived: (bytes: number) => void = () => {},
  ): Effect.Effect<void, ToolResultTooLarge> =>
    Effect.suspend(() => {
      if (limits === undefined) return Effect.void;
      const { value } = answer;
      const size = resultSize(value);
      const { text, memory } = size;
      if (typeof value === "object" && value !== null) measured.set(value, size);
      if (Math.max(text, memory) < recordedBytes) {
        arrived(memory);
        return Effect.void;
      }
      const others = inMemory();
      const alone = text > limits.singleBytes;
      const needed = memory + text * (limits.copiesWhileAnswering - 1);
      const refused = alone || needed + others > limits.memoryBytes;
      if (!refused) {
        arrived(memory);
        held.add({
          holder: new WeakRef(typeof value === "object" && value !== null ? value : answer),
          bytes: memory,
        });
      }
      return Effect.annotateCurrentSpan({
        "executor.tool.result_bytes": text,
        "executor.tool.results_held_bytes": others,
        ...(refused ? { "executor.tool.result_refused": alone ? "too-large" : "no-room" } : {}),
      }).pipe(
        Effect.andThen(
          refused
            ? Effect.fail(new ToolResultTooLarge({ megabytes: Math.ceil(text / 1_000_000), alone }))
            : Effect.void,
        ),
      );
    });
};
