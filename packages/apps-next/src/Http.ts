/**
 * The app's limits on its HTTP side, as Executor applies them. The name `Http` is provisional.
 *
 * ```ts
 * export const http = Http.declare({ firstResponse: "5 minutes" })
 * ```
 *
 * `firstResponse`: how long a response may take to begin (its status and headers), per request.
 * Executor cuts a request whose response has not begun by then. Undeclared, the host's default
 * (60 seconds); a host also has a ceiling, and a longer value is held to it. Once a response
 * has begun, its body streams with no such limit.
 */
import { Duration } from "effect";

export interface HttpDeclaration {
  readonly firstResponse?: Duration.Input;
}

/** What this bundle declared, for `describe()`. */
export const declarations: { firstResponseMs: number | null } = { firstResponseMs: null };

export const declare = (spec: HttpDeclaration): HttpDeclaration => {
  if (spec.firstResponse !== undefined) {
    const ms = Duration.toMillis(Duration.fromInputUnsafe(spec.firstResponse));
    if (!Number.isFinite(ms) || ms <= 0)
      throw new Error("Http.declare: firstResponse must be a positive, finite length of time");
    declarations.firstResponseMs = ms;
  }
  return spec;
};
