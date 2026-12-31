import { selfHostAuthOptions, selfHostAuthSettings } from "./auth-options.ts";
import { migrateHostedSchemas } from "@executor-js/hosted-server/migrations";
import {
  earlierRelease,
  earlierReleaseConverts,
  EarlierReleaseNeeded,
} from "@executor-js/app-management/data-steps";
import { pgliteUpkeep } from "@executor-js/sdk/pglite-upkeep";
import { Effect, Layer, Redacted } from "effect";
import { AuthDatabase } from "../contracts/database.ts";
import { makeAuthDatabase } from "./auth-database.ts";

const guide =
  "https://executor.sh/docs/run/self-host/storage-and-updates#update-from-an-older-beta";

const refuseUpdateThatLosesLinks = Effect.gen(function* () {
  if (yield* earlierReleaseConverts("private_hosted"))
    return yield* new EarlierReleaseNeeded({
      message: `Executor did not start, and it changed nothing in your data. An older version last used this data, and updating it straight to this version would lose linked accounts, profiles and saved sign-in clients. First back up the data volume. Then start ${earlierRelease} on it once: it is done when its log shows "12_store_agent_grant_modes" with "complete". Then start this version again. Guide: ${guide}`,
    });
});

export const selfHostDatabaseSchema = Layer.effect(
  AuthDatabase,
  Effect.gen(function* () {
    const db = yield* makeAuthDatabase;
    const database = AuthDatabase.of({ db, type: "postgres", transaction: true });
    const settings = yield* selfHostAuthSettings;
    yield* refuseUpdateThatLosesLinks;
    yield* migrateHostedSchemas({
      ...selfHostAuthOptions(settings, [], null),
      database,
      secret: Redacted.value(settings.secret),
    });
    yield* pgliteUpkeep;
    return database;
  }),
);
