import { betterAuth } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { Effect } from "effect";
import { answeredAuthErrors } from "../src/implementation/recorded-auth-error.ts";

export const failures = {
  "a thrown error": () => new TypeError("Invalid token"),
  "an answered failure with a cause": () =>
    APIError.from(
      "INTERNAL_SERVER_ERROR",
      { code: "FAILED", message: "Failed for Alice" },
      { cause: new RangeError("Invalid token") },
    ),
  "an answered failure": () => new APIError("INTERNAL_SERVER_ERROR", { message: "Invalid token" }),
  "a refusal": () => new APIError("BAD_REQUEST", { message: "Invalid token" }),
} as const;

export const statusOfFailingAuth = (
  failure: keyof typeof failures,
  record: (error: unknown) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const recorded = (error: unknown) =>
      Effect.runPromise(record(error).pipe(Effect.provideContext(context)));
    const auth = betterAuth({
      secret: "a-secret-only-this-test-uses-0123456789",
      baseURL: "http://localhost",
      logger: { disabled: true },
      onAPIError: { onError: recorded },
      plugins: [
        answeredAuthErrors(recorded),
        {
          id: "failing",
          endpoints: {
            fails: createAuthEndpoint("/fails", { method: "GET" }, async () => {
              throw failures[failure]();
            }),
          },
        },
      ],
    });
    const response = yield* Effect.promise(() =>
      auth.handler(new Request("http://localhost/api/auth/fails")),
    );
    return response.status;
  });
