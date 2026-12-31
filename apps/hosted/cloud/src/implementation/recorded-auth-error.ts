import { annotateRequestSpan } from "@executor-js/telemetry/http";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { Effect } from "effect";
import { savedErrorKinds, savedMessageWords } from "../contracts/recorded-auth-error.ts";

const kindOf = (error: unknown) => {
  const { _tag, name } = Object(error) as { readonly _tag?: unknown; readonly name?: unknown };
  const kind = typeof _tag === "string" ? _tag : name;
  return typeof kind === "string" && savedErrorKinds.has(kind) ? kind : "Unknown";
};

const joinedWithin = (limit: number, words: ReadonlyArray<string>) => {
  let joined = "";
  for (const word of words) {
    const next = joined === "" ? word : `${joined} ${word}`;
    if (next.length > limit) break;
    joined = next;
  }
  return joined;
};

const cleaned = (message: string) =>
  joinedWithin(
    200,
    message
      .slice(0, 500)
      .split(/\s+/u)
      .map((word) => word.replace(/^[("'`[]+|[)"'`\].,:;!?]+$/gu, "").toLowerCase())
      .map((word) => (savedMessageWords.has(word) ? word : "…"))
      .filter((word, index, all) => word !== "…" || all[index - 1] !== "…"),
  );

export const recordedAuthError = (error: unknown) => {
  const message: unknown = error instanceof Error ? error.message : undefined;
  return {
    "auth.error.type": kindOf(error),
    "auth.error.message": cleaned(typeof message === "string" ? message : ""),
  };
};

export const recordAuthError = (error: unknown) =>
  Effect.suspend(() => {
    if (!isAPIError(error)) return annotateRequestSpan(recordedAuthError(error));
    return error.status === "INTERNAL_SERVER_ERROR"
      ? annotateRequestSpan(recordedAuthError(error.cause ?? error))
      : Effect.void;
  }).pipe(Effect.catchDefect(() => annotateRequestSpan(recordedAuthError(undefined))));

// external: Better Auth calls onAPIError only for what an endpoint throws. A failure it answers itself reaches only the after hooks.
export const answeredAuthErrors = (
  record: (error: unknown) => Promise<unknown>,
): BetterAuthPlugin => ({
  id: "cloud-answered-errors",
  hooks: {
    after: [
      {
        matcher: () => true,
        handler: createAuthMiddleware(async (ctx) => {
          if (isAPIError(ctx.context.returned)) await record(ctx.context.returned);
        }),
      },
    ],
  },
});
