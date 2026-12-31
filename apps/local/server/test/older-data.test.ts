import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { checkoutCli, property, tests } from "@executor-js/lab";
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
