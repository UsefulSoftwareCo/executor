import type { Effect, Redacted } from "effect";
import { Schema } from "effect";
import type { AccountId, AppId, OwnerId, ProviderId } from "./shared.ts";
import type { Account, CredentialCheck, ManagedAccountInputs } from "./account.ts";
import type { Executor } from "./executor.ts";

/**
 * Where an account field's value is kept when Executor does not keep it: a password manager on
 * this computer, for example. Only the pointer is saved. `source` names the kind of store,
 * `connection` the sign-in of that store to read it with, and `reference` the value within it, in
 * the source's own notation. The SDK gives the last two no meaning; the host's
 * {@link CredentialSource} does.
 */
export const CredentialReference = Schema.Struct({
  source: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  connection: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  reference: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
});
export type CredentialReference = typeof CredentialReference.Type;

/** One pointer per account field. A field that is not here has a value of its own. */
export const CredentialReferences = Schema.Record(Schema.String, CredentialReference);
export type CredentialReferences = typeof CredentialReferences.Type;

/**
 * One kind of store a host can read values from. A host lists the ones it has in
 * `ExecutorInputs.credentialSources`; a host that lists none refuses every account that has a
 * pointer.
 */
export interface CredentialSource {
  /** Whether a pointer has the source's notation. Nothing is read. */
  readonly accepts: (reference: CredentialReference) => boolean;
  /**
   * The current values, by field. `rejected` holds what a service just refused, so a value the
   * source remembers is read again. May wait for a person; the SDK never calls it inside a
   * database transaction. Fails with a `CredentialsError` that has `unavailable` set.
   */
  readonly read: (input: {
    readonly references: CredentialReferences;
    readonly rejected?: Readonly<Record<string, Redacted.Redacted<string>>>;
  }) => Effect.Effect<
    Readonly<Record<string, Redacted.Redacted<string>>>,
    import("./shared.ts").CredentialsError
  >;
}
export type CredentialSources = Readonly<Record<string, CredentialSource>>;

export const CredentialReferenceHost = Symbol("executor.CredentialReferenceHost");
type SubmitInput = Parameters<Executor["accountConnections"]["submit"]>[0];
type SubmitError = Effect.Error<ReturnType<Executor["accountConnections"]["submit"]>>;
/**
 * Host-only, and absent from the HTTP API and the Promise SDK: the only way to save a pointer. A
 * product calls these for a person it has identified in its own pages, never for an agent or an
 * app. An ordinary field is always a plain value, whatever it looks like.
 */
export interface CredentialReferenceHost {
  /** `accountConnections.submit` with some fields kept elsewhere. Reads them first. */
  readonly submit: (
    input: SubmitInput & { readonly references: CredentialReferences },
  ) => Effect.Effect<Account, SubmitError>;
  /** `apps.checkCredentials` with some fields kept elsewhere. */
  readonly checkCredentials: (input: {
    readonly app: AppId;
    readonly owner?: OwnerId | undefined;
    readonly provider: ProviderId;
    readonly method: string;
    readonly fields: SubmitInput["fields"];
    readonly references: CredentialReferences;
  }) => Effect.Effect<
    CredentialCheck | null,
    | Effect.Error<ReturnType<Executor["apps"]["checkCredentials"]>>
    | import("./shared.ts").CredentialsError
  >;
  /**
   * Save an account without reading the values its pointers name, for an import from a store of
   * pointers. Checks the fields' names and types and the pointers' notation.
   */
  readonly add: (
    input: typeof ManagedAccountInputs.add.Type & { readonly references: CredentialReferences },
  ) => ReturnType<Executor["managedAccounts"]["add"]>;
  /** The pointers an account was saved with, to show a person where its values come from. */
  readonly references: (input: {
    readonly account: AccountId;
    readonly owner?: OwnerId | undefined;
  }) => Effect.Effect<
    CredentialReferences,
    Effect.Error<ReturnType<Executor["managedAccounts"]["replaceCredentials"]>>
  >;
}
