import { Context, Fiber } from "effect";

export type Beside = Readonly<Record<string, unknown>>;

export interface ReplyParts {
  readonly text: string;
  readonly value: unknown;
  readonly beside: ReadonlyArray<Beside>;
}

export const CurrentReply = Context.Reference<
  ((value: unknown, beside: ReadonlyArray<Beside>) => ReplyParts | undefined) | undefined
>("executor/mcp/CurrentReply", { defaultValue: () => undefined });

export const replyParts = (value: unknown, beside: ReadonlyArray<Beside>): ReplyParts => {
  const fiber = Fiber.getCurrent();
  const keep = fiber === undefined ? undefined : Context.get(fiber.context, CurrentReply);
  return keep?.(value, beside) ?? { text: JSON.stringify(value), value, beside };
};
