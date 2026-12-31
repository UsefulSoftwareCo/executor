import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { olderData } from "../testing/older-data.ts";
import declarations from "./older-data.verifies.ts";

const profile = (accounts: string, enabled = true) => `insert into executor_installations (id, app,
    owner, subject, idempotency_key, accounts, webhook_config, revision, enabled, status, request,
    lease_until, created_at)
  values ('prof', 'app_notes', 'organization:team', 'ana', 'key', '${accounts}', '{}', 1,
    ${enabled}, 'ready', '{}', now(), now())`;
const linked = profile('{"service":"acc_home"}');
const savedClient = `insert into executor_oauth_clients values ('client', '\\x01')`;
const deployed = `insert into executor_deployments (id, code, owner, build, requirements, created_at,
    file_count)
  values ('dep', 'code', 'organization:team', 'build', '{"accounts":{}}', now(), 1)`;
const step = (name: string, pass: number, completed: boolean) => `insert into
    private_hosted_data_steps (name, run, mode, pass, completed_at)
  values ('${name}', 'apply', 'apply', ${pass}, ${completed ? "now()" : "null"})`;
const converted = step("10_profile_app_copies", 1, true);

const before = ["4.0.1", "4.0.7", "4.0.12", "4.0.17"] as const;
const Before = Schema.Literals(before);
const onlyNewerVersionsOpen = "4.0.18";

const stops: Readonly<Record<string, ReadonlyArray<string>>> = {
  "a linked account": [linked],
  "a saved sign-in client": [savedClient],
  "an app built before builds were converted": [deployed],
  "a conversion that has only just begun": [linked, step("1_app_framework_pin", 1, false)],
};
const starts: Readonly<Record<string, ReadonlyArray<string>>> = {
  "nothing to convert": [],
  "a profile without accounts": [profile("{}")],
  "a profile that is off": [profile('{"service":"acc_home"}', false)],
  "everything converted": [linked, savedClient, deployed, converted],
  [`accounts in storage ${onlyNewerVersionsOpen}`]: [linked],
  "a conversion the older version could not finish": [
    linked,
    step("1_app_framework_pin", 4, false),
  ],
};

tests(declarations, {
  "unconverted-data-stops-the-start": property(
    { version: Before },
    ({ version }) =>
      Effect.forEach(Object.entries(stops), ([holds, statements]) =>
        Effect.gen(function* () {
          const data = yield* olderData(version);
          yield* Effect.forEach(statements, data.run);
          const kept = yield* data.contents;
          for (const attempt of ["first", "second"]) {
            expect(yield* data.start, `${attempt} start with ${holds}`).toContain(
              "start 2.0.0-beta.85 on it once",
            );
            expect(yield* data.contents, `the data after the ${attempt} start`).toEqual(kept);
          }
        }).pipe(Effect.scoped),
      ),
    { runs: 2 },
  ),
  "other-data-starts": property(
    { version: Before },
    ({ version }) =>
      Effect.forEach(Object.entries(starts), ([holds, statements]) =>
        Effect.gen(function* () {
          const data = yield* olderData(
            holds.endsWith(onlyNewerVersionsOpen) ? onlyNewerVersionsOpen : version,
          );
          yield* Effect.forEach(statements, data.run);
          expect(yield* data.start, `a start with ${holds}`).toBe("started");
        }).pipe(Effect.scoped),
      ),
    { runs: 1 },
  ),
});
