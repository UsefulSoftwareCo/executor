import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { everyEndingCancels, outlastsAnExpiredSignIn } from "../../server/testing/sign-in-end.ts";
import { authDatabaseHost } from "../testing/auth-database-host.ts";
import declarations from "./sign-in-end.verifies.ts";

tests(declarations, {
  "outlasts-an-expired-sign-in": property(
    {},
    () => Effect.flatMap(authDatabaseHost, outlastsAnExpiredSignIn),
    { runs: 1 },
  ),
  "every-ending-still-cancels": property(
    {},
    () => Effect.flatMap(authDatabaseHost, (host) => everyEndingCancels(host)),
    { runs: 1 },
  ),
});
