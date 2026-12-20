export const storeFailedError = "The proof store failed";

const operationOf = (method: string, segments: ReadonlyArray<string>) => {
  if (segments[0] === "contract") return "read the contract";
  if (segments[0] === "scoreboard") return `${method} the scoreboard`;
  if (segments[0] === "b") return "serve a proof file";
  if (segments[0] !== "api" || segments[1] !== "bundles") return `${method} ${segments[0] ?? "/"}`;
  if (segments.length === 2) return "create a bundle";
  if (segments[3] === "seal") return "seal a bundle";
  if (segments[3] === "files") return "upload a file";
  return `${method} a bundle`;
};

const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export const storeFailureOf = (input: {
  readonly requestId: string;
  readonly method: string;
  readonly pathname: string;
  readonly cause: string;
}) => {
  const segments = input.pathname.split("/").slice(1);
  const bundle =
    segments[0] === "api" ? segments[2] : segments[0] === "b" ? segments[1] : undefined;
  const fileStart = segments[0] === "api" ? 4 : 2;
  const file =
    segments.length > fileStart ? segments.slice(fileStart).map(decoded).join("/") : undefined;
  return {
    status: 500 as const,
    body: { error: storeFailedError, requestId: input.requestId },
    log: {
      message: "a proof store request failed",
      requestId: input.requestId,
      operation: operationOf(input.method, segments),
      ...(bundle === undefined ? {} : { bundle: bundle.slice(0, 8) }),
      ...(file === undefined || file === "" ? {} : { file }),
      cause: input.cause,
    },
  };
};
