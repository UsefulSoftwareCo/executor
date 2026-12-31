import type { PlatformFailure } from "../contracts/data-failure.ts";

const patterns: ReadonlyArray<readonly [RegExp, PlatformFailure]> = [
  [/Serialized RPC arguments or return values are limited to/i, "too-large"],
  [/exceeded (its )?memory limit/i, "memory"],
  [/exceeded (its )?CPU time limit/i, "cpu"],
  [/timed out|exceeded (a |its )?(time limit|timeout|wall)/i, "timeout"],
  [/overloaded/i, "overloaded"],
  [/Durable Object reset|object to be reset|code (was|has been) updated/i, "reset"],
  [/Network connection lost/i, "disconnected"],
  [/will never generate a response|Promise will never complete/i, "hung"],
  [/^(\w+: )?internal error/i, "internal"],
];

export const platformFailure = (text: string): PlatformFailure | undefined =>
  patterns.find(([pattern]) => pattern.test(text))?.[1];
