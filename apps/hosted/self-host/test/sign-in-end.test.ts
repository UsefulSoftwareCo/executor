import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  everyEndingCancels,
  outlastsAnExpiredSignIn,
  renewsWithoutABurst,
} from "../../server/testing/sign-in-end.ts";
import { databaseHost } from "../testing/database-host.ts";
import declarations from "./sign-in-end.verifies.ts";

const changedPassword = {
  currentPassword: "password-123456",
  newPassword: "password-654321",
  revokeOtherSessions: true,
};

tests(declarations, {
  "outlasts-an-expired-sign-in": property(
    {},
    () => Effect.flatMap(databaseHost, outlastsAnExpiredSignIn),
    { runs: 1 },
  ),
  "early-renewal-makes-no-burst": property(
    {},
    () => Effect.flatMap(databaseHost, renewsWithoutABurst),
    { runs: 1 },
  ),
  "every-ending-still-cancels": property(
    {},
    () =>
      Effect.flatMap(databaseHost, (host) =>
        everyEndingCancels(host, {
          "a changed password": (app) =>
            Effect.flatMap(app.signInAgain, (elsewhere) =>
              elsewhere("/change-password", changedPassword),
            ),
        }),
      ),
    { runs: 1 },
  ),
});
