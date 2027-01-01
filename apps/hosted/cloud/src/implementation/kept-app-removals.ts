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

const Kept = Schema.Tuple([Schema.Struct({ keep: Schema.Boolean })]);

export class AppErasePaused extends Schema.TaggedError<AppErasePaused>()("AppErasePaused", {
  app: Schema.String,
}) {}

export const keepingRemovedData = (
  sql: SqlClient.SqlClient,
  mode: OrganizationErase,
  removals: ReturnType<typeof appsHostRemovals>,
): typeof removals =>
  removals && {
    ...removals,
    begin: (app) =>
      Effect.gen(function* () {
        const [{ keep }] = yield* sql`select exists (select 1 from executor_apps
          join hosted_organization_removal removal
            on executor_apps.owner = 'organization:' || removal.organization_id
          where executor_apps.id = ${app}) as keep`.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Kept)),
        );
        if (keep && mode === "paused") return yield* new AppErasePaused({ app });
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

// external: a host from before this change asks to delete the files of an app whose data is kept.
export const purgeKeeping = async (
  buckets: HostDataBuckets | undefined,
  app: string,
  purge: () => Promise<Response>,
  begin: (request: Request) => Promise<Response>,
): Promise<Response> => {
  if (buckets === undefined) return purge();
  const kept = await hasRestorePoint(buckets, app).catch(() => undefined);
  if (kept === false) return purge();
  // external: such a host doesn't ask again before it goes on, so whether erasing is paused is asked here.
  const goesOn = kept === true && (await begin(goingOn(app)).catch(() => undefined))?.ok === true;
  return goesOn ? answered(app, holdHostData(buckets, app)) : new Response(null, { status: 503 });
};
