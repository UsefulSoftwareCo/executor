import type { DataStep } from "@executor-js/app-management/data-steps";
import {
  AccountId,
  AppId,
  isTextFile,
  sourceFilesEqual,
  StorageHost,
  VersionId,
  type Executor,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { OrganizationId, organizationOwner } from "../contracts/organization.ts";
import { lockAppLinks } from "./app-accounts.ts";
import { endManagedLinks } from "./executor-app-links.ts";
import { discoveredOrigin } from "./executor-app-origin.ts";

type Host = Pick<Executor, "apps" | "webhooks" | typeof StorageHost>;

const Metadata = Schema.fromJsonString(
  Schema.Struct({
    executorDefaults: Schema.optionalKey(
      Schema.Struct({
        app: Schema.optionalKey(Schema.NullOr(AppId)),
        deployment: Schema.optionalKey(Schema.NullOr(VersionId)),
      }),
    ),
    executorKeyAccounts: Schema.optionalKey(Schema.Record(Schema.String, AccountId)),
  }),
);
const Organizations = Schema.Array(Schema.Struct({ id: OrganizationId }));
const Stored = Schema.Array(Schema.Struct({ metadata: Schema.NullOr(Schema.String) }));
const Apps = Schema.Array(
  Schema.Struct({
    active: Schema.NullOr(VersionId),
    creator: Schema.NullOr(Schema.String),
    committed: Schema.Boolean,
  }),
);
const People = Schema.Array(Schema.Struct({ person: Schema.String }));

const changedVersion = (organization: OrganizationId, lock: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const locking = lock ? sql`for no key update` : sql``;
    const [stored] = yield* sql`select metadata::text as metadata from "organization"
      where id = ${organization} ${locking}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Stored)),
    );
    if (stored === undefined || stored.metadata === null) return "no-app" as const;
    const metadata = Schema.decodeUnknownOption(Metadata)(stored.metadata);
    if (Option.isNone(metadata)) return "unreadable" as const;
    const { executorDefaults: installed, executorKeyAccounts: accounts = {} } = metadata.value;
    if (installed?.app === undefined || installed.app === null) return "no-app" as const;
    const [app] = yield* sql`select a.active_deployment as active, p.creator_id as creator,
        d.source_commit is not null as committed
      from executor_apps a left join hosted_app_access p on p.id = a.id
        left join executor_deployments d on d.id = a.active_deployment
      where a.id = ${installed.app} and a.owner = ${organizationOwner(organization)}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Apps)),
    );
    if (app === undefined) return "removed" as const;
    if (app.active === null) return "undeployed" as const;
    if (installed.deployment === undefined || installed.deployment === null)
      return "unrecorded" as const;
    if (installed.deployment === app.active) return "unchanged" as const;
    if (!app.committed) return "uncommitted" as const;
    return {
      app: installed.app,
      supplied: installed.deployment,
      active: app.active,
      creator: app.creator,
      accounts,
    };
  });

const movedTo = (files: SourceFiles, from: string, to: string) =>
  files.map((file) =>
    isTextFile(file) ? { ...file, content: file.content.replaceAll(from, to) } : file,
  );

const suppliedSource = (
  executor: Host,
  organization: OrganizationId,
  origin: string,
  changed: { readonly app: AppId; readonly supplied: VersionId; readonly active: VersionId },
) =>
  Effect.gen(function* () {
    const files = (version: VersionId) =>
      Effect.map(
        executor.apps.source({
          owner: organizationOwner(organization),
          app: changed.app,
          version,
        }),
        (source) => source.files,
      );
    const supplied = yield* files(changed.supplied);
    const active = yield* files(changed.active);
    if (sourceFilesEqual(active, supplied)) return true;
    const from = discoveredOrigin(supplied);
    return from !== undefined && sourceFilesEqual(active, movedTo(supplied, from, origin));
  });

const onlyEditor = (
  organization: OrganizationId,
  creator: string | null,
  people: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const joined = yield* sql`select "userId" as person from member
        where "organizationId" = ${organization}
      union select email from invitation
        where "organizationId" = ${organization} and status = 'accepted'`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(People)),
    );
    const editors = new Set([
      ...people,
      ...joined.map(({ person }) => person),
      ...(creator === null ? [] : [creator]),
    ]);
    return editors.size === 1;
  });

const endChangedAppLinks = (
  executor: Host,
  origin: string,
  addressChecked: boolean,
  organization: OrganizationId,
  mode: "report" | "apply",
) =>
  Effect.gen(function* () {
    if (mode === "apply" && !addressChecked) return "waiting" as const;
    const sql = yield* SqlClient.SqlClient;
    const seen = yield* changedVersion(organization, false);
    if (typeof seen === "string") return seen;
    if (yield* suppliedSource(executor, organization, origin, seen)) return "unchanged" as const;
    return yield* Effect.gen(function* () {
      yield* lockAppLinks(sql, seen.app);
      const held = yield* changedVersion(organization, true);
      if (
        typeof held === "string" ||
        held.app !== seen.app ||
        held.active !== seen.active ||
        held.supplied !== seen.supplied
      )
        return "conflict" as const;
      const people = Object.keys(held.accounts);
      if (people.length === 0) return "no-automatic-links" as const;
      if (yield* onlyEditor(organization, held.creator, people)) return "one-editor" as const;
      if (mode === "report") return "end" as const;
      yield* endManagedLinks(sql, executor.webhooks, {
        organization,
        app: held.app,
        accounts: held.accounts,
        users: people,
      });
      return "ended" as const;
    }).pipe(executor[StorageHost].transaction, Effect.uninterruptible);
  }).pipe(
    Effect.tap((outcome) =>
      outcome === "ended"
        ? Effect.log(
            "The Executor app on this server was changed, so its automatic accounts were disconnected once. Owners and admins can connect an account again on the app's Accounts tab.",
          )
        : outcome === "waiting"
          ? Effect.log(
              "The check of the Executor app's address did not finish at this start, so its automatic accounts stay as they are. The next start checks again.",
            )
          : Effect.void,
    ),
  );

export const changedExecutorAppLinksStep = (
  executor: Host,
  origin: string,
  addressChecked: boolean,
): DataStep<SqlClient.SqlClient> => ({
  name: "17_end_automatic_links_of_changed_executor_apps",
  retry: ["conflict", "failed", "unreadable", "waiting"],
  items: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const organizations = yield* sql`select id from "organization"`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Organizations)),
    );
    return organizations.map(({ id }) => ({
      id,
      owner: organizationOwner(id),
      run: (mode) =>
        endChangedAppLinks(executor, origin, addressChecked, id, mode).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Could not check the Executor app's automatic accounts. They stay as they are, and the next start checks again.",
              cause,
            ).pipe(Effect.as("failed" as const)),
          ),
        ),
    }));
  }),
});
