import { Effect, Schema } from "effect";

export class LocalServerUnavailable extends Schema.TaggedError<LocalServerUnavailable>()(
  "LocalServerUnavailable",
  { message: Schema.String },
) {}
export class CliModuleUnavailable extends Schema.TaggedError<CliModuleUnavailable>()(
  "CliModuleUnavailable",
  { module: Schema.String, message: Schema.String },
) {}
export const relayModule = "the MCP relay";
export const loadModule = <M>(module: string, load: () => Promise<M>) =>
  Effect.tryPromise({
    try: load,
    catch: (cause) =>
      new CliModuleUnavailable({
        module,
        message: `Executor could not load ${module} (${cause instanceof Error ? cause.message : String(cause)}). Reinstall the CLI: npm i -g executor@beta --include=optional`,
      }),
  });
