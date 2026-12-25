import type { GenericEndpointContext } from "@better-auth/core";
import { authCall, runAuth, sessionGrantResource } from "@executor-js/mcp-auth/oauth";
import { APIError, getSessionFromCtx } from "better-auth/api";
import { Effect, Option } from "effect";

export const outsideOrganizationCode = "SESSION_ORGANIZATION_ONLY";

export const outsideOrganization = () =>
  new APIError("FORBIDDEN", {
    code: outsideOrganizationCode,
    message:
      "This window is signed in to one organization from the Executor desktop app, so it can't open or change another.",
  });

const desktopWindowOrganization = (context: GenericEndpointContext) =>
  Effect.gen(function* () {
    const session = yield* authCall(() => getSessionFromCtx(context));
    return session === null
      ? Option.none<string>()
      : yield* sessionGrantResource(context.context.adapter, session.session.id);
  });

export const pinnedOrganization = (context: GenericEndpointContext) =>
  runAuth(desktopWindowOrganization(context)).then(Option.getOrUndefined);

export const requireSessionOrganization = (context: GenericEndpointContext, organization: string) =>
  desktopWindowOrganization(context).pipe(
    Effect.flatMap((pinned) =>
      Option.isSome(pinned) && pinned.value !== organization
        ? Effect.fail(outsideOrganization())
        : Effect.void,
    ),
  );
