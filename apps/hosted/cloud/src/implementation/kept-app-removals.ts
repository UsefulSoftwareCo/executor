import type { appsHostRemovals } from "@executor-js/apps-host/portable";
import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import type { OrganizationErase } from "../contracts/organization-erase.ts";
import { failureSummary } from "./failure-summary.ts";
import {
  hasRestorePoint,
  holdHostData,
  saveRestorePoint,
  type HostDataBuckets,
} from "./held-host-data.ts";

const Kept = Schema.Tuple([Schema.Struct({ keep: Schema.Boolean, listed: Schema.Boolean })]);

export class AppErasePaused extends Schema.TaggedError<AppErasePaused>()("AppErasePaused", {
  app: Schema.String,
}) {}

export const keepingRemovedData = (
  sql: SqlClient.SqlClient,
  mode: OrganizationErase,
  held: {
    readonly isOn: Effect.Effect<boolean, unknown>;
    readonly hasKeptHost: (app: string) => Effect.Effect<boolean, unknown>;
  },
  removals: ReturnType<typeof appsHostRemovals>,
): typeof removals =>
  removals && {
    ...removals,
    begin: (app) =>
      Effect.gen(function* () {
        const [{ keep, listed }] = yield* sql`select
          exists (select 1 from executor_apps where id = ${app}) as listed,
          exists (select 1 from executor_apps join hosted_organization_removal removal
            on executor_apps.owner = 'organization:' || removal.organization_id
          where executor_apps.id = ${app}) as keep`.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Kept)),
        );
        // external: an app that was given back has only its host, until it is erased again.
        const erased = keep || (!listed && (yield* held.hasKeptHost(app)));
        if (erased && (mode === "paused" || (mode !== "records" && (yield* held.isOn))))
          return yield* new AppErasePaused({ app });
        yield* removals.begin(app);
        return { keep };
      }),
  };

export const answered = <E>(app: string, work: Effect.Effect<object, E>) =>
  Effect.runPromise(
    work.pipe(
      Effect.map((value) => Response.json({ ok: true, value })),
      Effect.catchCause((cause) =>
        Effect.as(
          Effect.logWarning("What is kept of an app could not be moved; it is tried again", {
            app,
            errors: failureSummary(cause),
          }),
          new Response(null, { status: 503 }),
        ),
      ),
    ),
  );

interface BeginAnswer {
  readonly ok: boolean;
  readonly value?: { readonly keep?: boolean } | null;
}

export const beginKeeping = async (
  buckets: HostDataBuckets | undefined,
  app: string,
  request: Request,
  forward: (request: Request) => Promise<Response>,
): Promise<Response> => {
  const { restorePoint = null } = (await request.clone().json()) as {
    readonly restorePoint?: string | null;
  };
  const response = await forward(request);
  if (!response.ok) return response;
  const answer = (await response.clone().json()) as BeginAnswer;
  if (answer.value?.keep !== true) return response;
  if (buckets === undefined) return new Response(null, { status: 503 });
  return answered(
    app,
    Effect.map(saveRestorePoint(buckets, app, restorePoint), (saved) => ({ keep: true, saved })),
  );
};

const goingOn = (app: string) =>
  new Request(`https://control.internal/apps/${encodeURIComponent(app)}/removal/begin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ restorePoint: null }),
  });

type Begin = (request: Request) => Promise<Response>;

// external: a host doesn't ask again before each turn, so whether it may go on is asked here.
export const holdKeeping = async (
  buckets: HostDataBuckets,
  app: string,
  begin: Begin,
): Promise<Response> =>
  (await begin(goingOn(app)).catch(() => undefined))?.ok === true
    ? answered(app, holdHostData(buckets, app))
    : new Response(null, { status: 503 });

// external: a host from before this change asks to delete the files of an app whose data is kept.
export const purgeKeeping = async (
  buckets: HostDataBuckets | undefined,
  app: string,
  purge: () => Promise<Response>,
  begin: Begin,
): Promise<Response> => {
  if (buckets === undefined) return purge();
  const kept = await hasRestorePoint(buckets, app).catch(() => undefined);
  if (kept === false) return purge();
  return kept === true ? holdKeeping(buckets, app, begin) : new Response(null, { status: 503 });
};
