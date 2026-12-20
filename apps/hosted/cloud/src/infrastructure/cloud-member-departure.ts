import { Context, Effect, Layer, Option, Schema } from "effect";
import { endLinksAfterDeparture } from "@executor-js/apps-host/portable";
import { HostedBackground } from "@executor-js/hosted-server";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export type MemberDeparted = (organization: string, member: string) => Effect.Effect<void, unknown>;

export const CloudMemberDeparted = Context.Reference<Effect.Effect<MemberDeparted> | undefined>(
  "executor/cloud/CloudMemberDeparted",
  { defaultValue: () => undefined },
);

const Departed = Schema.Struct({
  userId: Schema.NonEmptyString,
  organizationId: Schema.NonEmptyString,
});
const Removed = Schema.Struct({ member: Departed });

const departedMember = (path: string, answered: unknown) =>
  path === "/api/auth/organization/remove-member"
    ? Option.map(Schema.decodeUnknownOption(Removed)(answered), (removed) => removed.member)
    : path === "/api/auth/organization/leave"
      ? Schema.decodeUnknownOption(Departed)(answered)
      : Option.none();

const departurePaths = new Set([
  "/api/auth/organization/remove-member",
  "/api/auth/organization/leave",
]);

export const withMemberDeparture = <E, R, ROut, LE, RIn>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  product: Layer.Layer<ROut, LE, RIn>,
  memoMap: Layer.MemoMap,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const response = yield* handler;
    const path = new URL(request.url, "http://executor.internal").pathname;
    if (request.method !== "POST" || response.status !== 200 || !departurePaths.has(path))
      return response;
    const web = HttpServerResponse.toWeb(response);
    const answered = yield* Effect.promise(() =>
      web
        .clone()
        .json()
        .catch(() => undefined),
    );
    const member = departedMember(path, answered);
    if (Option.isNone(member)) return HttpServerResponse.fromWeb(web);
    yield* Effect.gen(function* () {
      const departure = yield* CloudMemberDeparted;
      if (departure === undefined) return;
      const departed = yield* departure;
      const background = yield* HostedBackground;
      if (background === undefined)
        return yield* Effect.logError("Cloud's product gave no background work for a departure");
      yield* endLinksAfterDeparture(departed, background)(
        member.value.organizationId,
        member.value.userId,
      );
    }).pipe(
      Effect.provide(product),
      Effect.provideService(Layer.CurrentMemoMap, memoMap),
      Effect.catchCause((cause) =>
        Effect.logError("A departed member's app links could not be scheduled to end", { cause }),
      ),
    );
    return HttpServerResponse.fromWeb(web);
  });
