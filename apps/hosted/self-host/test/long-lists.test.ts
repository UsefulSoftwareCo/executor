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
import { databaseHost } from "../testing/database-host.ts";
import declarations from "./long-lists.verifies.ts";

const once = { runs: 1 };

tests(declarations, {
  "every-agent-is-listed": property({}, () => Effect.flatMap(databaseHost, listsEveryAgent), once),
  "every-saved-connection-is-listed": property(
    {},
    () => Effect.flatMap(databaseHost, listsEverySavedConnection),
    once,
  ),
  "every-other-sign-in-ends": property(
    {},
    () => Effect.flatMap(databaseHost, endsEveryOtherSignIn),
    once,
  ),
  "every-organization-and-invitation-is-listed": property(
    {},
    () => Effect.flatMap(databaseHost, listsEveryOrganization),
    once,
  ),
  "every-sign-in-is-listed": property(
    {},
    () => Effect.flatMap(databaseHost, listsEverySignIn),
    once,
  ),
  "every-way-in-is-listed": property(
    {},
    () => Effect.flatMap(databaseHost, listsEveryWayIn({ account: "/list-accounts" })),
    once,
  ),
});
