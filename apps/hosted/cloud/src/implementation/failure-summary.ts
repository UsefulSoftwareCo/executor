import { Cause } from "effect";

const summarized = (error: Error) => ({
  type: /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(error.name) ? error.name : "Error",
  summary: error.message
    .split("\n", 1)[0]
    ?.replace(/"[^"\n]*"|'[^'\n]*'/g, "<value>")
    .replace(/[A-Za-z0-9._~+/=-]{16,}/g, "<value>")
    .slice(0, 180),
  service: /^Service not found: ([A-Za-z0-9_/:. -]+)/.exec(error.message)?.[1],
  frames: (error.stack ?? "")
    .split("\n")
    .slice(1)
    .filter((line) => /^\s+at [A-Za-z0-9_.$<>]+ \([^\s?]+\.js:\d+:\d+\)$/.test(line))
    .slice(0, 4),
});

const causesOf = (error: Error) => {
  const chain: Array<Error> = [];
  let next: unknown = error.cause;
  while (next instanceof Error && chain.length < 3) {
    chain.push(next);
    next = next.cause;
  }
  return chain;
};

export const failureSummary = (cause: Cause.Cause<unknown>) =>
  Cause.prettyErrors(cause).map((error) => ({
    ...summarized(error),
    causes: causesOf(error).map(summarized),
  }));
