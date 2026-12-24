import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import type { ResourceLifecycle } from "../src/contracts/executor.ts";
import {
  AccountId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ProviderId,
  VersionId,
} from "../src/contracts/shared.ts";
import { backgroundAccounts } from "../src/implementation/background-accounts.ts";
import { database } from "../src/implementation/database.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import declarations from "./background-accounts.verifies.ts";

const app = AppId.make("app_one");
const owner = OwnerId.make("owner");
const code = AppCodeId.make("code_one");
const version = VersionId.make("dpl_one");
const current = ProviderId.make("prv_current");
const earlier = ProviderId.make("prv_earlier");
const fits = AccountId.make("acc_fits");
const other = AccountId.make("acc_other");
const outdated = AccountId.make("acc_outdated");
const definition = { name: "Desk", auth: {} };
const slots = { team: "app", own: "user" } as const;

tests(declarations, {
  "outdated-accounts-left-out": property(
    {},
    () =>
      Effect.gen(function* () {
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const db = database(storage);
        const requirement = (scope: "app" | "user") => ({
          scope,
          provider: current,
          definition,
          cardinality: "many",
        });
        for (const id of [current, earlier]) yield* db.create("providers", { id, definition });
        yield* db.create("deployments", {
          id: version,
          code,
          owner,
          build: BuildId.make("bld_one"),
          requirements: {
            accounts: { team: requirement(slots.team), own: requirement(slots.own) },
          },
          createdAt: new Date(0),
          sourceCommit: null,
          fileCount: 1,
        });
        yield* db.create("apps", {
          id: app,
          code,
          repository: null,
          owner,
          name: "One",
          activeDeployment: version,
          copiedFrom: null,
          createdAt: new Date(0),
          slug: AppSlug.make("one"),
        });
        for (const [id, provider] of [
          [fits, current],
          [other, current],
          [outdated, earlier],
        ] as const)
          yield* db.create("accounts", {
            id,
            owner,
            provider,
            method: "token",
            label: id,
            encryptedCredentials: new Uint8Array([1]),
            createdAt: new Date(0),
          });
        const resolved = (linked: readonly AccountId[], source?: AccountId) =>
          backgroundAccounts(
            db,
            {
              appLinks: () =>
                Effect.succeed(linked.map((account) => ({ requirement: "team", account }))),
              userLinks: () =>
                Effect.succeed(linked.map((account) => ({ requirement: "own", account }))),
            } as unknown as ResourceLifecycle,
            { app, actor: "actor", source },
          );
        const both = (accounts: readonly AccountId[]) => ({
          app: { team: accounts },
          user: { own: accounts },
        });
        expect(yield* resolved([outdated, fits, other])).toEqual(both([fits, other]));
        expect(yield* resolved([outdated, fits], fits)).toEqual(both([fits]));
        expect(yield* resolved([outdated, fits], outdated)).toEqual(both([outdated, fits]));
        expect(yield* resolved([outdated])).toEqual(both([outdated]));
        expect(yield* resolved([])).toEqual(both([]));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    { runs: 1 },
  ),
});
