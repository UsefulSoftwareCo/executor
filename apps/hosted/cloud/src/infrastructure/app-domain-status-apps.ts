import type { AppsHostOptions } from "@executor-js/apps-host/portable";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Clock, Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import {
  AppDomainDatabase,
  hasFlatAddresses,
  readAppDomainRecord,
} from "../implementation/app-domain-records.ts";

export type CloudAddressStatus = Effect.Success<
  ReturnType<NonNullable<AppsHostOptions["addressStatus"]>>
>;

export interface CloudTeam {
  readonly id: string;
  readonly slug: string;
}

export interface CloudAddressOf {
  readonly flat: (team: CloudTeam) => Effect.Effect<boolean>;
  readonly status: (team: CloudTeam) => Effect.Effect<CloudAddressStatus>;
}

interface CoordinatorNamespace {
  readonly getByName: (name: string) => { readonly wake: () => Promise<void> };
}

const Coordinator = Schema.declare(
  (value): value is CoordinatorNamespace =>
    typeof value === "object" &&
    value !== null &&
    "getByName" in value &&
    typeof value.getByName === "function",
);

const recheckAfterMs = 15 * 60_000;

export const cloudAddressStatus = (coordinator: unknown, base: string | undefined, flat: boolean) =>
  Effect.gen(function* () {
    const domains = yield* Schema.decodeUnknownEffect(Coordinator)(coordinator).pipe(
      Effect.mapError(
        () => new Error("The AppDomainCoordinator binding is missing from this Worker"),
      ),
      Effect.orDie,
    );
    const suffix =
      base === undefined || new URL(base).protocol !== "https:"
        ? undefined
        : new URL(base).hostname;
    const flatAddresses = hasFlatAddresses(flat);
    const wake = Effect.tryPromise(() => domains.getByName("domains").wake()).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("The app domain coordinator could not be asked to provision", {
          cause: String(cause),
        }),
      ),
      Effect.ignore,
    );
    const flatOf = (sql: SqlClient.SqlClient) => (team: CloudTeam) =>
      Schema.decodeUnknownEffect(OrganizationId)(team.id).pipe(
        Effect.flatMap((id) => flatAddresses({ id, slug: team.slug })),
        Effect.provideService(AppDomainDatabase, Effect.succeed(sql)),
        Effect.orDie,
      );
    const statusOf = (sql: SqlClient.SqlClient) => (team: CloudTeam) =>
      Effect.gen(function* () {
        if (yield* flatOf(sql)(team)) return "ready" as const;
        if (suffix === undefined) return "ready" as const;
        if (`*.${team.slug}.${suffix}`.length > 64)
          return { status: "failed", reason: "too_long" } as const;
        const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(team.id).pipe(
          Effect.orDie,
        );
        const record = yield* readAppDomainRecord(organization).pipe(
          Effect.provideService(AppDomainDatabase, Effect.succeed(sql)),
          Effect.orDie,
        );
        if (record === undefined || record.slug !== team.slug) {
          yield* Effect.annotateCurrentSpan("app_domains.record", "missing");
          yield* wake;
          return "pending" as const;
        }
        const ageMs = (yield* Clock.currentTimeMillis) - record.checked_at.getTime();
        yield* Effect.annotateCurrentSpan({
          "app_domains.record": record.status,
          "app_domains.record_age_ms": ageMs,
        });
        if (record.status === "pending" || ageMs > recheckAfterMs) yield* wake;
        return record.status === "failed"
          ? ({ status: "failed", reason: "certificate" } as const)
          : record.status;
      }).pipe(Effect.withSpan("app_domains.address_status"));
    return (sql: SqlClient.SqlClient): CloudAddressOf => ({
      flat: flatOf(sql),
      status: statusOf(sql),
    });
  });
