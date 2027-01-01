import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  endsEveryOtherSignIn,
  listsEveryAgent,
  listsEveryOrganization,
  listsEverySavedConnection,
  listsEverySignIn,
  listsEveryWayIn,
} from "../../server/testing/long-lists.ts";
import { authDatabaseHost } from "../testing/auth-database-host.ts";
import declarations from "./long-lists.verifies.ts";

const once = { runs: 1 };

tests(declarations, {
  "every-agent-is-listed": property(
    {},
    () => Effect.flatMap(authDatabaseHost, listsEveryAgent),
    once,
  ),
  "every-saved-connection-is-listed": property(
    {},
    () => Effect.flatMap(authDatabaseHost, listsEverySavedConnection),
    once,
  ),
  "every-other-sign-in-ends": property(
    {},
    () => Effect.flatMap(authDatabaseHost, endsEveryOtherSignIn),
    once,
  ),
  "every-organization-and-invitation-is-listed": property(
    {},
    () => Effect.flatMap(authDatabaseHost, listsEveryOrganization),
    once,
  ),
  "every-sign-in-is-listed": property(
    {},
    () => Effect.flatMap(authDatabaseHost, listsEverySignIn),
    once,
  ),
  "every-way-in-is-listed": property(
    {},
    () =>
      Effect.flatMap(
        authDatabaseHost,
        listsEveryWayIn({
          account: "/list-accounts",
          passkey: "/passkey/list-user-passkeys",
        }),
      ),
    once,
  ),
});
