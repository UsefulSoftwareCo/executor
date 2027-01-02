import { defaultUrlPolicy, parseEndpoint } from "@executor-js/utils/url-policy";
import { ApiError } from "@executor-js/utils/api-error";
import {
  AppId,
  AppNotDeployed,
  AppNotFound,
  VersionNotFound,
  HttpUrl,
  RequestRejection,
  StorageError,
  type Runtime,
} from "@executor-js/sdk/contracts";
import {
  AppReturnPath,
  AppSignInCode,
  AppSignInFailure,
  AppSignInId,
} from "apps/ui/auth/contracts";
import { NewFormatReturnPath } from "@executor-js/apps-host/contracts/return-path";
import { GrantId } from "@executor-js/mcp-auth/grants";
import { UiFailed, UiForbidden, UiUnauthorized } from "apps/ui/contracts";
import { Context, Duration, type Effect, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { Principal } from "./auth.ts";
import { DesktopReadable } from "./authorization.ts";
import {
  LimitedAccessRefusal,
  OrganizationForbidden,
  OrganizationId,
  OrganizationReference,
  OrganizationSlug,
  RequireOrganization,
  type OrganizationAccess,
} from "./organization.ts";
export { AppSignInFailure, AppSignInId } from "apps/ui/auth/contracts";

/**
 * How long an app page's live stream stays open before it ends and the page opens a new one.
 * Each stream draws its own time, so pages opened together do not all come back together.
 * external: Cloudflare limits the CPU time of a whole request and cuts it off there. A stream
 * checks access every 5 seconds, so one left open for hours reaches that limit.
 */
export const appPageStreamLife = {
  shortest: Duration.minutes(25),
  longest: Duration.minutes(30),
} as const;

export const AppUiTarget = Schema.Struct({
  app: AppId,
  organization: OrganizationId,
  slug: OrganizationSlug,
  origin: HttpUrl,
});
export type AppUiTarget = typeof AppUiTarget.Type;
export const AppUiBaseUrl = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = parseEndpoint(value, defaultUrlPolicy);
    return (
      url !== undefined &&
      url.origin === value &&
      /^[a-z0-9.-]+$/.test(url.hostname) &&
      !/^[\d.]+$/.test(url.hostname)
    );
  }),
).pipe(Schema.brand("AppUiBaseUrl"));
export type AppUiBaseUrl = typeof AppUiBaseUrl.Type;
export const AppUiHostnameLabel = Schema.String.check(
  Schema.isMaxLength(63),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u),
).pipe(Schema.brand("AppUiHostnameLabel"));
export const AppUiAddressInvalid = ApiError.define({
  tag: "AppUiAddressInvalid",
  status: 422,
  fields: { reason: Schema.Literals(["too_long", "invalid_slug"]) },
  message: ({ reason }) =>
    reason === "too_long"
      ? "The app or organization name makes the app's address longer than a DNS name allows. Shorten one of them."
      : "The app or organization name cannot form a valid app address. Rename one of them.",
});
export type AppUiAddressInvalid = typeof AppUiAddressInvalid.Type;
export const AppUiUnavailable = ApiError.define({
  tag: "AppUiUnavailable",
  status: 503,
  message: "Executor could not read the app's page build or domain right now. Try again.",
});
export type AppUiUnavailable = typeof AppUiUnavailable.Type;
export const AppUiLocation = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    url: HttpUrl,
    name: Schema.String.annotate({ description: "The app's name, for a window or launcher." }),
    icon: Schema.Boolean.annotate({
      description:
        "Whether the active version has ui/icon.svg, served at <url>/_executor/icon.svg.",
    }),
    menuBar: Schema.Boolean.annotate({
      description:
        "Whether the active version has ui/menubar.html, a desktop menu-bar page served at <url>/_executor/menubar.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    url: Schema.Null,
    reason: Schema.Literals(["no_ui", "no_app_domain"]).annotate({
      description:
        "no_ui: the active version has no UI (no index.html), as for tool-only apps. no_app_domain: this Executor has no app domain configured, so no app UI has an address.",
    }),
  }),
  Schema.Struct({ status: Schema.Literals(["pending", "failed"]), url: Schema.Null }),
]);
export const AppUiAttempt = Schema.Struct({
  kind: Schema.Literal("attempt"),
  target: AppUiTarget,
  returnTo: NewFormatReturnPath,
  proof: Schema.String,
});
export const AppUiParent = Schema.Union([
  Principal.fields.sessionId,
  Schema.Struct({ grant: GrantId }),
]);
export type AppUiParent = typeof AppUiParent.Type;
export const AppUiGrant = Schema.Struct({
  kind: Schema.Literal("grant"),
  request: AppSignInId,
  target: AppUiTarget,
  parent: AppUiParent,
  user: Principal.fields.userId,
});
export const AppUiSession = Schema.Struct({
  kind: Schema.Literal("session"),
  target: AppUiTarget,
  parent: AppUiParent,
  user: Principal.fields.userId,
});
export const AppUiRecord = Schema.Union([AppUiAttempt, AppUiGrant, AppUiSession]);

export class HostedAppSessions extends Context.Service<
  HostedAppSessions,
  {
    readonly organization: (
      find:
        | { readonly id: OrganizationId }
        | { readonly slug: OrganizationSlug }
        | { readonly reference: typeof OrganizationReference.Type },
    ) => Effect.Effect<
      { readonly id: OrganizationId; readonly slug: OrganizationSlug },
      UiForbidden | UiFailed
    >;
    readonly access: (
      parent: AppUiParent,
      user: Principal["userId"],
      target: Pick<AppUiTarget, "organization">,
    ) => Effect.Effect<OrganizationAccess, UiUnauthorized | UiForbidden | UiFailed>;
    readonly begin: (
      target: AppUiTarget,
      returnTo: AppReturnPath,
    ) => Effect.Effect<
      { readonly request: AppSignInId; readonly proof: typeof AppSignInCode.Type },
      UiFailed
    >;
    readonly pending: (
      request: AppSignInId,
    ) => Effect.Effect<
      Pick<typeof AppUiAttempt.Type, "target" | "returnTo">,
      UiUnauthorized | UiFailed
    >;
    readonly grant: (
      request: AppSignInId,
      target: AppUiTarget,
      parent: AppUiParent,
      user: Principal["userId"],
    ) => Effect.Effect<typeof AppSignInCode.Type, UiFailed>;
    readonly complete: (
      target: AppUiTarget,
      request: AppSignInId,
      code: typeof AppSignInCode.Type,
      proof: typeof AppSignInCode.Type,
    ) => Effect.Effect<
      {
        readonly token: typeof AppSignInCode.Type;
        readonly returnTo: AppReturnPath;
        readonly expiresAt: Date;
      },
      UiUnauthorized | UiForbidden | UiFailed
    >;
    readonly current: (
      target: AppUiTarget,
      token: typeof AppSignInCode.Type,
    ) => Effect.Effect<
      { readonly userId: string; readonly impersonatedBy?: string },
      UiUnauthorized | UiForbidden | UiFailed
    >;
  }
>()("hosted/AppSessions") {}

export class HostedAppRuntime extends Context.Service<HostedAppRuntime, Pick<Runtime, "asset">>()(
  "hosted/AppRuntime",
) {}

export const AppSignInRefused = ApiError.define({
  tag: "AppSignInRefused",
  status: 403,
  fields: { reason: AppSignInFailure },
  message: ({ reason }) =>
    reason === "ended"
      ? "This app sign-in request has ended or was already used. Open the app again."
      : reason === "forbidden"
        ? "This token cannot sign in to this app page. Use an OAuth grant with full access to the app's organization."
        : "Executor could not finish the app sign-in right now. Try again.",
});
export type AppSignInRefused = typeof AppSignInRefused.Type;

export class AppNotSharedRefused extends AppSignInRefused {
  override get message() {
    return "You do not have access to this app. Ask someone who manages it to share it with you.";
  }
}

const limitedConnection =
  "A limited connection cannot open app pages. Use a sign-in with full access to the app's organization.";
export class LimitedConnectionForbidden extends OrganizationForbidden {
  override get description() {
    return limitedConnection;
  }
  override get message() {
    return limitedConnection;
  }
  override get recovery() {
    return {
      action: "Sign in again with full access, then open the app.",
      instructions:
        "The token's access is limited, so it cannot open app pages. Ask the user to sign in with full access. Do not widen the limited connection yourself.",
    };
  }
}

export const HostedAppUi = HttpApiGroup.make("appUi")
  .add(
    HttpApiEndpoint.get("location", "/api/organizations/:organization/apps/:app/ui", {
      params: { organization: OrganizationReference, app: AppId },
      success: AppUiLocation,
      error: [
        OrganizationForbidden,
        StorageError,
        AppNotFound,
        AppNotDeployed,
        VersionNotFound,
        AppUiAddressInvalid,
        AppUiUnavailable,
      ],
    })
      .annotate(
        OpenApi.Description,
        "Get the canonical private app URL. Fails with AppNotDeployed until the app's first deploy. Returns null when the deployed app has no UI or the host has no app domain. Open the returned URL in a browser to sign in; no separate publish step is needed.",
      )
      .annotate(DesktopReadable, true)
      .middleware(RequireOrganization),
  )
  .add(
    HttpApiEndpoint.get("icon", "/api/organizations/:organization/apps/:app/icon", {
      params: { organization: OrganizationReference, app: AppId },
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: [
        OrganizationForbidden,
        StorageError,
        AppNotFound,
        AppNotDeployed,
        VersionNotFound,
        AppUiAddressInvalid,
        AppUiUnavailable,
      ],
    })
      .annotate(
        OpenApi.Description,
        "Get the active version's ui/icon.svg for an app the caller can use, for dashboards. Answers 404 when the app has no deployed icon.",
      )
      .middleware(RequireOrganization),
  )
  .add(
    HttpApiEndpoint.post("signIn", "/api/organizations/:organization/app-sign-ins", {
      params: { organization: OrganizationReference },
      payload: Schema.Struct({ request: AppSignInId }),
      success: Schema.Struct({ location: HttpUrl }),
      error: [OrganizationForbidden, AppSignInRefused],
    })
      .annotate(
        OpenApi.Description,
        "Approve a pending private app sign-in for a native client. A web view that opens an app page is sent to /app-auth?request=…; the client passes that request here with its OAuth access token and loads the returned location in the same web view, which then holds the app session. Needs an OAuth grant with full access to the app's organization, for a user who has access to the app; limited connections, cookies and API keys are refused.",
      )
      .annotate(OpenApi.Override, { security: [{ oauth: ["executor"] }] })
      .annotate(LimitedAccessRefusal, () => new LimitedConnectionForbidden())
      .middleware(RequireOrganization),
  );
export const HostedAppUiApi = HttpApi.make("executor-hosted")
  .add(HostedAppUi)
  .middleware(RequestRejection);
