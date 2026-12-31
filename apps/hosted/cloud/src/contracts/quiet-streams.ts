import { Schema } from "effect";

export const quietStreamsSetting = "EXECUTOR_MCP_QUIET_STREAMS";

export const QuietStreamShares = Schema.String.check(
  Schema.isPattern(/^(?:(?:[\w.-]+|\*)=(?:100|[1-9]?\d)(?:,(?!$)|$))*$/u),
  Schema.makeFilter((shares) => {
    const programs = shares.split(",").map((entry) => entry.split("=")[0]);
    return new Set(programs).size === programs.length || "a program is named twice";
  }),
);
