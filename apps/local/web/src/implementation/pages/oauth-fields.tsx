import { usePageUrl } from "@executor-js/dashboard-start/page";
import type { AccountOAuthProps, OAuthSubmission } from "@executor-js/ui/contracts/credentials";
import type { FailureProps } from "@executor-js/ui/contracts/dashboard";
import { useAtomSet } from "@effect/atom-react";
import type { Atom } from "effect/reactivity";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import type { ComponentType, ReactNode } from "react";
import {
  OAuthClientUnavailable,
  OAuthSetupFailed,
  isOboMethod,
  oauthClientEntryReasons,
  providerMethod,
  type Account,
  type AppId,
  type Provider,
  type OAuthStartResult,
} from "@executor-js/sdk";
import { OAuthCallbackPath } from "@executor-js/local-server/contracts";
import type { ConnectionGrant } from "@executor-js/local-server/account-connections";
import { OAuthFields as SharedFields, OAuthSetup } from "@executor-js/ui/dashboard/oauth-fields";
import { oauthSetupAtom } from "../../contracts/oauth.ts";
import type { appConnectionAtoms } from "../../contracts/app-connections.ts";
import {
  startConnectionOAuthAtom,
  connectionOAuthSetupAtom,
} from "../../contracts/account-connections.ts";
import { openConnectionOAuth } from "../account-connections.ts";
import { openOAuth } from "../oauth.ts";
import { ConnectionLinkFailure, Failure } from "../components/common.tsx";
import { useSettled } from "@executor-js/ui/hooks/settle";

type FieldsProps = AccountOAuthProps & {
  readonly provider: Provider;
  readonly account?: Account;
  readonly access?: ReactNode;
};

export function AppOAuthFields({
  app,
  atoms,
  onSaved,
  ...props
}: FieldsProps & {
  readonly app: AppId;
  readonly atoms: ReturnType<typeof appConnectionAtoms>;
  readonly onSaved: (account: Account) => void;
}) {
  const start = useSettled(useAtomSet(atoms.startOAuth, { mode: "promiseExit" }));
  const reconnect = props.account !== undefined;
  return (
    <Fields
      {...props}
      query={oauthSetupAtom({
        provider: props.provider.id,
        method: props.method,
        ...(props.account === undefined ? {} : { reconnect: props.account.id }),
        offersSubjectAccounts: isOboMethod(providerMethod(props.provider.definition, props.method)),
      })}
      Failure={Failure}
      start={(client) => start({ method: props.method, ...client })}
      onSaved={onSaved}
      open={(authorizationUrl) => openOAuth(authorizationUrl, { app, reconnect })}
    />
  );
}

export function LinkOAuthFields({
  grant,
  onSaved,
  ...props
}: FieldsProps & {
  readonly grant: ConnectionGrant;
  readonly onSaved: (account: Account) => void;
}) {
  const start = useSettled(useAtomSet(startConnectionOAuthAtom, { mode: "promiseExit" }));
  return (
    <Fields
      {...props}
      query={connectionOAuthSetupAtom({ ...grant, method: props.method })}
      Failure={ConnectionLinkFailure}
      start={(client) => start({ ...grant, method: props.method, ...client })}
      onSaved={onSaved}
      open={(authorizationUrl) => openConnectionOAuth(authorizationUrl, grant)}
    />
  );
}

function Fields<E, S extends OAuthStartResult = OAuthStartResult>({
  provider,
  account,
  onSaved,
  onPendingChange,
  access,
  disabled,
  clientGuide,
  query,
  Failure,
  start,
  open,
}: FieldsProps & {
  readonly query: Parameters<typeof OAuthSetup>[0]["query"];
  readonly Failure: ComponentType<FailureProps<E>>;
  readonly start: (client: OAuthSubmission) => Promise<Exit.Exit<S, E>>;
  readonly onSaved: (account: Account, started: S) => void;
  readonly open: (authorizationUrl: string, started: S) => Effect.Effect<void>;
}) {
  const page = usePageUrl();
  return (
    <OAuthSetup<Atom.Failure<typeof query>> query={query}>
      {({ setup, action, refresh }) => (
        <SharedFields<S, E>
          providerName={provider.definition.name}
          clientGuide={clientGuide}
          subjectAccountsUnavailable="Sign in to the dashboard in this browser to choose a subject account."
          {...(account ? { account } : {})}
          Failure={Failure}
          setup={setup}
          setupAction={action}
          access={access}
          disabled={disabled}
          onPendingChange={onPendingChange}
          redirectUri={new URL(OAuthCallbackPath, page.origin).href}
          requiresClient={(cause) => {
            const failure = Cause.findErrorOption(cause);
            const required =
              Option.isSome(failure) &&
              (Schema.is(OAuthClientUnavailable)(failure.value) ||
                (Schema.is(OAuthSetupFailed)(failure.value) &&
                  oauthClientEntryReasons.has(failure.value.reason)));
            if (required) refresh();
            return required;
          }}
          start={start}
          onAuthorized={(value) => {
            refresh();
            if (value.status === "completed") {
              onSaved(value.account, value);
              return "done";
            }
            Effect.runSync(open(value.authorizationUrl, value));
            return "navigating";
          }}
        />
      )}
    </OAuthSetup>
  );
}
