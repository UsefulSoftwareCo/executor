import type { Effect } from "effect";
import type { HttpServerRequest } from "effect/http";
import type { AppId, OwnerId } from "@executor-js/sdk/core";

/**
 * What a request to a new-format app's pages' endpoints wants to do. The product decides, for the
 * signed-in person, whether they may. On local Executor every answer is yes: one operator owns
 * every app and every account. A hosted product must check, for each action:
 *
 * - `accounts.read`: the person may use the app. They see the app's own (`app`) links, and other
 *   members' links only if they may manage the app (`seesEveryMember`).
 * - `accounts.connect`, `accounts.link`: for an `app` account, they may manage the app; for a
 *   `user` account, they may use the app and `member` is themselves. For `accounts.link`, the
 *   account must also be one they may use (`usableAccounts`).
 * - `accounts.unlink`: for an `app` account, they may manage the app; for a `user` account,
 *   `member` is themselves, or they may manage the app.
 * - `accounts.check`: they may manage the app, or the account is their own.
 * - `accounts.uses` (which apps used one account, across apps): the account is their own, or
 *   shared with them and they may manage it.
 * - `settings.read`, `settings.write`, `settings.check`: they may manage the app.
 * - `members.endLinks`: they may manage the organisation's members (or, with `app`, that app).
 *   It ends every link `member` made in that organisation's apps, running each unlink hook.
 * - `connections.return`: who is asking to be sent back to the app after completing a link. A
 *   hosted product answers with the signed-in person and fails when nobody is signed in; the
 *   endpoint hands the return only to `startedBy`. On local Executor the connection's token
 *   already proves the operator, so it answers with the operator without a session.
 */
export type PagesAction =
  | "accounts.read"
  | "accounts.connect"
  | "accounts.link"
  | "accounts.unlink"
  | "accounts.check"
  | "accounts.uses"
  | "settings.read"
  | "settings.write"
  | "settings.check"
  | "members.endLinks"
  | "connections.return";

export type PagesRequest =
  | AppPagesRequest
  | AccountPagesRequest
  | MemberPagesRequest
  | ReturnPagesRequest;

/** An action on one app. */
export interface AppPagesRequest {
  readonly app: { readonly id: AppId; readonly owner: OwnerId };
  readonly action: Exclude<
    PagesAction,
    "accounts.uses" | "members.endLinks" | "connections.return"
  >;
  /** The account's kind, for account actions on one declared account. */
  readonly scope?: "user" | "app" | undefined;
  /** The member a `user` account action is for, when it names someone other than the asker. */
  readonly member?: string | undefined;
}

/** An account that a page never checks by itself. */
export interface GuardedAccount {
  /** Whether reading its key can ask the person for permission. */
  readonly asks: boolean;
  /** Why its key could not be read last time, and what to do. */
  readonly unread?: string;
}

/** Who is asking, as the product knows them, once it has allowed the action. */
export interface PagesPerson {
  readonly userId: string;
  /** Whether they may see every member's links to the app, not only their own and the app's. */
  readonly seesEveryMember: boolean;
  /** Of these accounts, the ones they may use, so a page offers only those. */
  readonly usableAccounts: (
    accounts: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlySet<string>, unknown>;
  /**
   * Of these accounts, the ones a page never checks again by itself, only when a person asks:
   * another program guards their key, or it is not known where their key is. With `asks`, reading
   * the key can ask the person for permission. An app's check of one account may use its others, so
   * a page of an app that has such an account checks none of them by itself. `unread` says why the
   * key could not be read last time; the page shows it in place of an earlier check.
   */
  readonly guardedAccounts?: (
    accounts: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, GuardedAccount>, unknown>;
}

/** The product's check for the pages' endpoints. Fail to refuse; the endpoint answers 403. */
export type PagesAccess = (
  request: PagesRequest,
) => Effect.Effect<PagesPerson, unknown, HttpServerRequest.HttpServerRequest>;

/** An action on one account, across apps. */
export interface AccountPagesRequest {
  readonly action: "accounts.uses";
  readonly account: { readonly id: string; readonly owner: OwnerId };
}

/** Ending a member's links: every app of an organisation, or one app. */
export interface MemberPagesRequest {
  readonly action: "members.endLinks";
  readonly owner: OwnerId;
  readonly member: string;
  readonly app?: { readonly id: AppId; readonly owner: OwnerId } | undefined;
}

/** Being sent back to the app a link was started from, once the link is complete. */
export interface ReturnPagesRequest {
  readonly action: "connections.return";
  readonly app: { readonly id: AppId; readonly owner: OwnerId };
  /** Who started the connection; only they are sent back. */
  readonly startedBy: string;
}
