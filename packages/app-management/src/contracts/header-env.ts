import { Schema } from "effect";
import { Flag, GlobalFlag } from "effect/cli";

const headersTheCliSets = new Set([
  "authorization",
  "accept",
  "executor-wire-revision",
  "mcp-protocol-version",
  "mcp-session-id",
  "last-event-id",
  "host",
  "connection",
  "content-length",
  "content-type",
  "transfer-encoding",
]);

const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const headerEnvIssue = (headers: Readonly<Record<string, string>>) => {
  const seen = new Set<string>();
  for (const [header, variable] of Object.entries(headers)) {
    if (!headerName.test(header)) return `${JSON.stringify(header)} is not an HTTP header name`;
    const lower = header.toLowerCase();
    if (headersTheCliSets.has(lower)) return `the CLI sets the ${header} header itself`;
    if (seen.has(lower)) return `the ${header} header is named more than once`;
    seen.add(lower);
    if (!variableName.test(variable))
      return `${JSON.stringify(variable)} is not an environment variable name`;
  }
  return true;
};

export const HeaderEnv = Schema.Record(Schema.String, Schema.String).check(
  Schema.makeFilter(headerEnvIssue),
);
export type HeaderEnv = typeof HeaderEnv.Type;

export const headerEnvSetting = GlobalFlag.Setting("header-env")({
  flag: Flag.String("header-env").pipe(
    Flag.atLeast(1),
    Flag.map((pairs) =>
      pairs.map((pair) => {
        const split = pair.indexOf("=");
        return split < 0
          ? ([pair, ""] as const)
          : ([pair.slice(0, split), pair.slice(split + 1)] as const);
      }),
    ),
    Flag.filter(
      (pairs) => new Set(pairs.map(([header]) => header.toLowerCase())).size === pairs.length,
      () => "Each --header-env header must be named only once",
    ),
    Flag.map((pairs) => Object.fromEntries(pairs)),
    Flag.withSchema(HeaderEnv),
    Flag.withMetavar("HEADER=VARIABLE"),
    Flag.withDescription(
      "Send HEADER from environment variable VARIABLE only to the selected Executor origin. Repeat for each header, for example CF-Access-Client-Id=CF_ACCESS_CLIENT_ID. executor login saves the variable names for that host. Other commands override the saved list for one run",
    ),
    Flag.optional,
  ),
});
