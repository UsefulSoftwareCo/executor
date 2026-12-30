import type { RpcCallError } from "alchemy/Rpc";
import type { Effect } from "effect";
import type { BuildReporting } from "./release.ts";

export type AuthoringReference = BuildReporting & {
  readonly files: () => Effect.Effect<Readonly<Record<string, string>>, RpcCallError>;
};
