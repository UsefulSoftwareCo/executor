import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { HostedOrganizationArchiveApi } from "@executor-js/hosted-server/organization-archive";
import { Effect, Option, Result, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import declarations from "./organization-archive.verifies.ts";

const Failure = Schema.Struct({ _tag: Schema.String });
const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.result,
    Effect.map((result) =>
      Result.isSuccess(result)
        ? "succeeded"
        : Option.match(Schema.decodeUnknownOption(Failure)(result.failure), {
            onSome: (failure) => failure._tag,
            onNone: () => "unreadable",
          }),
    ),
  );

const Listed = Schema.Array(
  Schema.Struct({ id: Schema.String, archivedAt: Schema.optional(Schema.NullOr(Schema.String)) }),
);

const archiveHost = Effect.gen(function* () {
  const host = yield* hostedTestHost;
  const owner = yield* host.api(HostedOrganizationArchiveApi);
  const member = yield* (yield* host.member).api(HostedOrganizationArchiveApi);
  const session = yield* host.http();
  const params = { organization: OrganizationId.make(host.organization.id) };
  const archivedAt = Effect.gen(function* () {
    const response = yield* session.execute(HttpClientRequest.get("/api/auth/organization/list"));
    const listed = yield* HttpClientResponse.schemaBodyJson(Listed)(response);
    const found = listed.find((entry) => entry.id === host.organization.id);
    return found === undefined ? "missing" : (found.archivedAt ?? null);
  });
  return { owner, member, params, archivedAt };
});

tests(declarations, {
  "only-owners-archive": () =>
    Effect.gen(function* () {
      const { owner, member, params, archivedAt } = yield* archiveHost;
      expect(yield* archivedAt).toBeNull();

      expect(yield* refusal(member.organizationArchive.archive({ params }))).toBe(
        "OrganizationForbidden",
      );
      expect(yield* archivedAt).toBeNull();

      const archived = yield* owner.organizationArchive.archive({ params });
      expect(archived.archivedAt).toBeInstanceOf(Date);
      expect(yield* archivedAt).toBe(archived.archivedAt?.toISOString());

      expect(yield* refusal(member.organizationArchive.unarchive({ params }))).toBe(
        "OrganizationForbidden",
      );
      expect(yield* archivedAt).toBe(archived.archivedAt?.toISOString());

      const restored = yield* owner.organizationArchive.unarchive({ params });
      expect(restored.archivedAt).toBeNull();
      expect(yield* archivedAt).toBeNull();
    }),
  "archive-is-idempotent": () =>
    Effect.gen(function* () {
      const { owner, params, archivedAt } = yield* archiveHost;

      const live = yield* owner.organizationArchive.unarchive({ params });
      expect(live.archivedAt).toBeNull();

      const first = yield* owner.organizationArchive.archive({ params });
      const again = yield* owner.organizationArchive.archive({ params });
      expect(first.archivedAt).toBeInstanceOf(Date);
      expect(again.archivedAt?.getTime()).toBe(first.archivedAt?.getTime());
      expect(yield* archivedAt).toBe(first.archivedAt?.toISOString());

      const restored = yield* owner.organizationArchive.unarchive({ params });
      const restoredAgain = yield* owner.organizationArchive.unarchive({ params });
      expect(restored.archivedAt).toBeNull();
      expect(restoredAgain.archivedAt).toBeNull();
      expect(yield* archivedAt).toBeNull();
    }),
});
