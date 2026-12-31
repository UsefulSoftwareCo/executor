import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { checkoutCli, property, scriptInstall, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { olderData } from "../testing/older-data.ts";
import declarations from "./older-data.verifies.ts";

const linked = `insert into executor_installations (id, app, owner, subject, idempotency_key,
    accounts, webhook_config, revision, enabled, status, request, lease_until, created_at)
  values ('prof', 'app_notes', 'local', 'local', 'key', '{"service":"acc_home"}', '{}', 1, true,
    'ready', '{}', now(), now())`;
const converted = `insert into private_local_data_steps (name, run, mode, completed_at)
  values ('10_profile_app_copies', 'apply', 'apply', now())`;
const Before = Schema.Literals(["4.0.1", "4.0.7", "4.0.12", "4.0.17"]);

tests(declarations, {
  "unconverted-data-stops-the-start": property(
    { version: Before },
    ({ version }) =>
      Effect.gen(function* () {
        const data = yield* olderData(version, [linked]);
        const kept = yield* data.contents;
        for (const attempt of ["first", "second"]) {
          const { said, accepted } = yield* data.start;
          expect(said, `${attempt} start`).toContain("older-data: Executor did not start");
          expect(said).toContain("npx executor@2.0.0-beta.85 serve");
          expect(accepted, "the other databases wait").toBe(false);
          expect(yield* data.contents, `the data after the ${attempt} start`).toEqual(kept);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 2 },
  ),
  "the-client-is-told-why": property(
    { version: Before },
    ({ version }) =>
      Effect.gen(function* () {
        const data = yield* olderData(version, [linked]);
        const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
        const refused = yield* cli.run(["serve", "--service"], {
          host: "none",
          environment: {
            EXECUTOR_DATA_DIR: data.directory,
            EXECUTOR_PORT: "0",
          },
        });
        expect(refused.exitCode, refused.stderr).toBe(1);
        expect(refused.stderr).toContain('{"executorService":"refused","reason":"older-data"}');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 1 },
  ),
  "newer-data-stops-the-start": property(
    { newer: Schema.Literals(["4.0.999", "4.1.0", "5.0.0"]) },
    ({ newer }) =>
      Effect.gen(function* () {
        const data = yield* olderData("4.0.17", [
          `update private_executor_settings set value = '${newer}' where key = 'version'`,
        ]);
        const kept = yield* data.contents;
        const { said, accepted } = yield* data.start;
        expect(said).toContain("newer-data: Executor did not start");
        expect(said).toContain("Update Executor");
        expect(accepted, "the other databases wait").toBe(false);
        expect(yield* data.contents, "the data after the start").toEqual(kept);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 1 },
  ),
  "the-data-decides-which-release-to-go-back-to": property(
    { current: Schema.Literals(["2.0.0-beta.999", "2.0.0", "2.1.0"]) },
    ({ current }) =>
      Effect.forEach(
        [
          {
            version: "4.0.12",
            previous: "2.0.0-beta.100",
            says: "only v2.0.0-beta.85 can bring it",
          },
          { version: "4.0.12", previous: "2.0.0-beta.85", says: "back to v2.0.0-beta.85" },
          { version: "4.0.17", previous: "2.0.0-beta.17", says: "v2.0.0-beta.49 and later" },
        ],
        ({ version, previous, says }) =>
          Effect.gen(function* () {
            const data = yield* olderData(version, [linked]);
            const kept = yield* data.contents;
            const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
            const install = yield* scriptInstall({ current, previous });
            const result = yield* cli.run(["upgrade", "--rollback", "--yes"], {
              host: "none",
              executable: install.executable,
              environment: {
                EXECUTOR_BUILD_VERSION: current,
                EXECUTOR_DATA_DIR: data.directory,
              },
            });
            expect(`${result.stdout}${result.stderr}`, `${version} back to ${previous}`).toContain(
              says,
            );
            expect(yield* data.contents, "the data after the command").toEqual(kept);
          }).pipe(Effect.scoped),
        { discard: true },
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 1 },
  ),
  "other-data-starts": property(
    { version: Before },
    ({ version }) =>
      Effect.forEach([[], [linked, converted]], (statements) =>
        Effect.gen(function* () {
          const data = yield* olderData(version, statements);
          expect(yield* data.start).toEqual({ said: "started", accepted: true });
        }).pipe(Effect.scoped),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 1 },
  ),
});
