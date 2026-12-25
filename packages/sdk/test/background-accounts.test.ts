import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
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
import {
  accountOf,
  backgroundApp,
  foreignVersion,
  pairedVersion,
  providers,
  sharedBackgroundApps,
  statementsOf,
  undeployedApp,
  versionOf,
} from "../testing/background-apps.ts";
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
const link = (requirement: string, account: AccountId) => ({
  requirement,
  account,
  provider: account === outdated ? earlier : current,
});

const Selection = {
  app: Schema.Literals(["deployed", "undeployed", "missing"]),
  version: Schema.Literals(["unnamed", "active", "inactive", "foreign", "unknown"]),
  linked: Schema.Literals(["neither", "app", "both"]),
};
const Paired = { cardinality: Schema.Literals(["one", "many"]), reversed: Schema.Boolean };
const appIds = {
  deployed: backgroundApp,
  undeployed: undeployedApp,
  missing: AppId.make("app_missing"),
};
const versionIds = (target: AppId) => ({
  unnamed: undefined,
  active: versionOf(target, "active"),
  inactive: versionOf(target, "inactive"),
  foreign: foreignVersion,
  unknown: VersionId.make("dpl_unknown"),
});
const selections = Object.fromEntries(
  Selection.app.literals.flatMap((app) =>
    Selection.version.literals.flatMap((version) =>
      Selection.linked.literals.map((linked) => [
        `${app}, ${version}, ${linked} linked`,
        { app, version, linked },
      ]),
    ),
  ),
);
const select = Effect.fnUntraced(function* (
  { chosen }: Effect.Success<ReturnType<typeof sharedBackgroundApps>>,
  selection: (typeof selections)[string],
) {
  const target = appIds[selection.app];
  const named = versionIds(target)[selection.version];
  const asked: Array<string> = [];
  const links = (requirement: string, linked: boolean) => () =>
    Effect.sync(() => {
      asked.push(requirement);
      return linked ? [link(requirement, fits)] : [];
    });
  const { value, sent } = yield* statementsOf(
    Effect.result(
      chosen(
        {
          appLinks: links("team", selection.linked !== "neither"),
          userLinks: links("own", selection.linked === "both"),
        },
        { app: target, actor: "actor", version: named },
      ),
    ),
  );
  return { target, named, outcome: value, asked, sent };
});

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
              appLinks: () => Effect.succeed(linked.map((account) => link("team", account))),
              userLinks: () => Effect.succeed(linked.map((account) => link("own", account))),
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
  "each-requirement-its-own-accounts": property(
    Paired,
    ({ cardinality, reversed }, { setup: host }) =>
      Effect.gen(function* () {
        const links = (slots: ReadonlyArray<string>) => () =>
          Effect.succeed(
            (reversed ? slots.toReversed() : slots).map((requirement) => ({
              requirement,
              account: accountOf(requirement),
              provider: providers.current,
            })),
          );
        expect(
          yield* host.chosen(
            {
              appLinks: links(["source", "destination"]),
              userLinks: links(["mine", "yours"]),
            },
            { actor: "actor", version: pairedVersion[cardinality] },
          ),
        ).toEqual({
          app: { source: [accountOf("source")], destination: [accountOf("destination")] },
          user: { mine: [accountOf("mine")], yours: [accountOf("yours")] },
        });
      }),
    {
      runs: 1,
      setup: sharedBackgroundApps(owner),
      regressions: Object.fromEntries(
        Paired.cardinality.literals.flatMap((cardinality) =>
          [false, true].map((reversed) => [
            `${cardinality}, ${reversed ? "newest" : "oldest"} first`,
            { cardinality, reversed },
          ]),
        ),
      ),
    },
  ),
  "app-and-version-in-one-read": property(
    Selection,
    (selection, { setup: host }) =>
      Effect.gen(function* () {
        const { sent } = yield* select(host, selection);
        const from = (table: string) => sent.filter((text) => text.includes(`from "${table}"`));
        const alone =
          selection.app !== "missing" &&
          selection.version !== "unnamed" &&
          (selection.app === "undeployed" || selection.version !== "active");

        expect(from("executor_apps")).toHaveLength(1);
        expect(from("executor_deployments")).toHaveLength(alone ? 1 : 0);
        expect(sent).toHaveLength(alone ? 2 : 1);
      }),
    { runs: 6, setup: sharedBackgroundApps(owner), regressions: selections },
  ),
  "says-what-is-missing": property(
    Selection,
    (selection, { setup: host }) =>
      Effect.gen(function* () {
        const { target, named, outcome, asked } = yield* select(host, selection);
        const { app: kind, version, linked } = selection;
        const refused = (failure: object) => ({ failure });
        const single = version === "inactive";
        const accounts = (has: boolean) => (has ? [fits] : []);

        if (kind === "missing") {
          expect(outcome).toMatchObject(refused({ _tag: "AppNotFound", app: target }));
          expect(asked).toEqual([]);
        } else if (version === "unnamed" && kind === "undeployed") {
          expect(outcome).toMatchObject(refused({ _tag: "AppNotDeployed", app: target }));
          expect(asked).toEqual([]);
        } else if (version === "foreign" || version === "unknown") {
          expect(outcome).toMatchObject(
            refused({ _tag: "VersionNotFound", app: target, version: named }),
          );
          expect(asked).toEqual([]);
        } else if (single && linked !== "both") {
          const [slot, scope] = linked === "neither" ? ["team", "app"] : ["own", "user"];
          expect(outcome).toMatchObject(
            refused({ _tag: "AccountRequired", app: target, version: named, slot, scope }),
          );
        } else
          expect(outcome).toMatchObject({
            success: {
              app: { team: accounts(linked !== "neither") },
              user: { own: accounts(linked === "both") },
            },
          });
      }),
    { runs: 6, setup: sharedBackgroundApps(owner), regressions: selections },
  ),
});
