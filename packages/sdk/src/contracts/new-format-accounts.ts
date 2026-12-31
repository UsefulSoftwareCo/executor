import { Effect, Redacted, Schema } from "effect";
import { UserFacingError } from "@executor-js/utils/user-facing-error";
import type { AccountConnectionId } from "./shared.ts";
import { AccountId, AppId, OwnerId, ProviderId, type StorageError } from "./shared.ts";
import type { AccountScope } from "./apps.ts";
import type { ProviderDefinition } from "./provider.ts";
import type {
  AccountCheckRefused,
  AccountCheckWarning,
  AccountConnectionRefused,
  AccountConnectionTargetChanged,
} from "./account-connection.ts";
import type { JsonObject } from "./shared.ts";

/**
 * Apps of the new format (`apps` major 2 or higher) keep their links between accounts and apps
 * outside the SDK, in the app host's own tables. The SDK still owns the accounts themselves (the
 * keychain): their credentials, OAuth grants and renewal, and the link flow that creates them.
 *
 * A product that runs new-format apps sets `ResourceLifecycle.newFormatAccounts`. The SDK then
 * asks it, never the app's deployments, for a new-format app's requirement when someone links an
 * account; records the completed link through `connected` instead of `appAccountConnected`, so no
 * link row of the old format is written; and releases credentials to a new-format app only for an
 * account `linked` reports, checked inside {@link BrokeredAccounts} before and again after any
 * renewal.
 */
export interface NewFormatAccounts {
  /**
   * The account a new-format app declares under `name`. Asked only for an app with no active
   * deployment of the old format, so it never decides an old-format link. `undefined` when the app
   * has no new-format deployment either; `null` when it has one that declares no account under
   * that name.
   */
  readonly requirement: (
    app: { readonly id: AppId; readonly owner: OwnerId },
    name: string,
  ) => Effect.Effect<NewFormatRequirement | null | undefined, StorageError>;
  /**
   * A link someone completed for a new-format app's requirement saved its account. Called in the
   * same transaction as the account save, under the app's lock, in place of
   * `ResourceLifecycle.appAccountConnected`, after the SDK checked that the account's owner is the
   * app's owner and that the app still declares the requirement with the same provider, scope and
   * format the connection was started for. The product must re-authorise here, as
   * `appAccountConnected` does: that the person completing the link may link this account to this
   * app, for this `connection`, in this `scope`. Fail with `AccountConnectionRefused` or
   * `AccountConnectionTargetChanged` to roll the save back.
   *
   * On local Executor each of these is trivially true: one operator owns everything. A hosted
   * product has to make each one real:
   *
   * - The person completing the link comes from their signed-in session, not a constant.
   * - They are a member of the organisation that owns the app (`app.owner`).
   * - The `connection` is theirs: they started it, and its target is this app, this requirement
   *   and this `scope`.
   * - For an `app` account, linked for everyone, they may manage the app; for a `user` account,
   *   they may use it.
   * - They have access to `account` itself: it is their own, or shared with them.
   */
  readonly connected: (input: {
    readonly connection: AccountConnectionId;
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly requirement: string;
    readonly scope: AccountScope;
    readonly account: { readonly id: AccountId; readonly owner: OwnerId };
  }) => Effect.Effect<
    void,
    StorageError | AccountConnectionTargetChanged | AccountConnectionRefused
  >;
  /**
   * Run the app's check on a credential before it is saved, for a connection to this app's
   * requirement. Fail with `AccountCheckRefused` to refuse the save, leaving the connection open;
   * succeed with what the check found when it let the save go ahead with a warning, or with
   * nothing when it passed. A host with no check omits it.
   */
  readonly checkCredential?: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly requirement: string;
    readonly method: string;
    readonly fields: Readonly<Record<string, string>>;
  }) => Effect.Effect<AccountCheckWarning | undefined, StorageError | AccountCheckRefused>;
  /**
   * Whether this new-format app has this account linked, under any name it declares and for any of
   * its members. The SDK passes an app it has loaded by id and owner.
   */
  readonly linked: (
    app: { readonly id: AppId; readonly owner: OwnerId },
    account: AccountId,
  ) => Effect.Effect<boolean, StorageError>;
  /**
   * An account is about to be removed from Executor, before any of its credentials are deleted:
   * unlink it from every new-format app and run their unlink hooks while it still works. Waits
   * for them, for a bounded time; the removal goes ahead either way.
   */
  readonly accountRemoving?: (account: AccountId) => Effect.Effect<void, StorageError>;
  /**
   * Whether any new-format app has the account linked. An account removal asks this first, so
   * removing an account no new-format app uses runs only today's statements and this one.
   */
  readonly accountLinked?: (account: AccountId) => Effect.Effect<boolean, StorageError>;
}

export interface NewFormatRequirement {
  readonly scope: AccountScope;
  readonly provider: ProviderId;
  readonly definition: ProviderDefinition;
}

/**
 * The account is not linked to the app that asked for its credentials, or no longer exists. Not a
 * storage failure: the app host turns it into "link the account".
 */
export class AccountNotLinkedToApp extends Schema.TaggedError<AccountNotLinkedToApp>()(
  "AccountNotLinkedToApp",
  { app: AppId, account: AccountId },
) {}

/** What a new-format app is handed: the account's current credential fields and their expiry. */
export interface BrokeredCredential {
  readonly account: AccountId;
  readonly provider: ProviderId;
  readonly method: string;
  /** The credential fields as stored: an OAuth token response without refresh material, or the secrets a person entered. */
  readonly fields: Redacted.Redacted<JsonObject>;
  /** Epoch milliseconds when an OAuth access token expires, when the provider said. */
  readonly expiresAt: number | undefined;
  /** Increases when a person reconnects the account; renewal keeps it. */
  readonly generation: number;
}

/**
 * Host-only: credentials for new-format apps, the accounts broker's only way into the keychain.
 * Each call names the app (id and owner) and the account. The SDK loads the app by both, refuses
 * an app it cannot find or one with an active deployment of the old format, checks
 * `NewFormatAccounts.linked` for that app before reading credentials and again after waiting on or
 * performing a renewal, and reads the account only within the app's owner. Every refusal is the
 * same `AccountNotLinkedToApp`. Nothing here consults the old format's links.
 */
export interface BrokeredAccounts {
  /** A fresh credential: renewed first when an OAuth token expires within 30 seconds. */
  readonly resolve: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly account: AccountId;
  }) => Effect.Effect<BrokeredCredential, BrokeredCredentialError>;
  /**
   * The credential of an account about to be linked, so the app's check can run on it before the
   * link is saved. The same checks as `resolve`, except that the account need not be linked yet:
   * instead its owner is the app's owner and its provider is the one `NewFormatAccounts.requirement`
   * names for `requirement`. The product authorises the person linking it first.
   */
  readonly resolveForLink: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly requirement: string;
    readonly account: AccountId;
  }) => Effect.Effect<BrokeredCredential, BrokeredCredentialError>;
  /**
   * The provider rejected `rejected` (the fields the app was handed). The outcome says what
   * happened, so the caller can tell a rejection that needs a person from one that does not:
   *
   * - `renewed`: `rejected` was current, and a renewal it triggered produced `credential`.
   * - `newer`: `rejected` is no longer current; `credential` is the newer one. Nothing renewed.
   * - `unrenewable`: `rejected` is current and cannot be renewed (an API key, or an OAuth grant
   *   with nothing to refresh with).
   * - `unchanged`: `rejected` is what the store the account points to still holds. A person can
   *   change it there at any time, so the account is not finished: the next call reads it again.
   * - `deferred`: a renewal triggered by a rejection started less than 30 seconds ago, whether or
   *   not it succeeded, so none is started now; try again after `retryAfterMs`. An app cannot
   *   drive the provider's token endpoint faster than that. The window is checked on the grant
   *   just read, before a renewal is claimed, and is the grant's own record of the last
   *   rejection-triggered renewal, not the time it was last written.
   *
   * A renewal that fails for a passing reason (a 5xx, a rate limit) fails with
   * `OAuthRenewalFailed`; it still counts towards the window. A refused one fails with
   * `OAuthReconnectRequired`.
   */
  readonly renewRejected: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly account: AccountId;
    readonly rejected: Redacted.Redacted<JsonObject>;
  }) => Effect.Effect<BrokeredRenewal, BrokeredCredentialError>;
}

export type BrokeredRenewal =
  | {
      readonly outcome: "renewed" | "newer" | "unrenewable" | "unchanged";
      readonly credential: BrokeredCredential;
    }
  | { readonly outcome: "deferred"; readonly retryAfterMs: number };

export type BrokeredCredentialError =
  | AccountNotLinkedToApp
  | StorageError
  | import("./shared.ts").CredentialsError
  | import("./oauth.ts").OAuthReconnectRequired
  | import("./oauth.ts").OAuthRenewalFailed;

/**
 * Today's account endpoints refuse an app built with apps 2 or later: its accounts are declared in
 * its code and linked on its own Accounts page, through the app host, not as today's requirements.
 */
export const NewFormatAppAccounts = UserFacingError.define({
  tag: "NewFormatAppAccounts",
  status: 409,
  fields: { app: AppId },
  title: "This app links its accounts on its own Accounts page",
  description:
    "The app is built with apps 2 or later: it declares its accounts in its code, and they are linked on the app's Accounts page, not through today's account requirements.",
  recovery: {
    action: "Open the app's Accounts page and link the account there.",
    instructions:
      "Link accounts of an app built with apps 2 or later through the app's Accounts page, or the app host's endpoints under /dashboard/api/apps-host/apps/<app>/accounts; today's requirement endpoints refuse it.",
  },
});
export type NewFormatAppAccounts = typeof NewFormatAppAccounts.Type;
