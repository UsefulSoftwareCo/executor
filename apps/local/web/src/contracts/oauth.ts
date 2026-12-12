import { settles } from "@executor-js/ui/hooks/settle";
import { hydrated } from "@executor-js/ui/contracts/http";
import { revalidated, revalidatedOnMount } from "@executor-js/ui/contracts/refresh";
import { Data, Effect, Option, Schema, type Redacted } from "effect";
import { Atom } from "effect/reactivity";
import { AppId, type AccountId, type ProviderId } from "@executor-js/sdk";
import { DashboardClient, appAtom, toolsAtom } from "./api.ts";
import { refreshAppLinks } from "./app-accounts.ts";
import { accountCredentialsChanged } from "./accounts.ts";
import { invalidate } from "@executor-js/ui/contracts/mutations";

class OAuthSetupKey extends Data.Class<{
  readonly provider: ProviderId;
  readonly method: string;
  readonly reconnect?: AccountId | undefined;
}> {}
const setupQuery = Atom.family((key: OAuthSetupKey) =>
  DashboardClient.query("dashboard", "oauthSetup", hydrated({ payload: key })).pipe(
    Atom.setIdleTTL("5 minutes"),
    revalidated,
    settles,
  ),
);
const subjectAccountsSetupQuery = Atom.family((key: OAuthSetupKey) =>
  DashboardClient.query("dashboard", "oauthSetup", hydrated({ payload: key })).pipe(
    Atom.setIdleTTL("5 minutes"),
    revalidatedOnMount,
    settles,
  ),
);
export const oauthSetupAtom = ({
  offersSubjectAccounts,
  ...key
}: {
  readonly provider: ProviderId;
  readonly method: string;
  readonly reconnect?: AccountId | undefined;
  readonly offersSubjectAccounts: boolean;
}) => (offersSubjectAccounts ? subjectAccountsSetupQuery : setupQuery)(new OAuthSetupKey(key));

export const oauthCallbackAtom = Atom.make<Redacted.Redacted<string> | undefined>(undefined).pipe(
  Atom.keepAlive,
);
export const OAuthReturn = Schema.Struct({
  app: AppId,
  reconnect: Schema.Boolean,
});
export const completeOAuthAtom = settles(
  DashboardClient.runtime.atom((get) =>
    Effect.gen(function* () {
      const callbackUrl = get.once(oauthCallbackAtom);
      if (callbackUrl === undefined) return undefined;
      const client = yield* DashboardClient;
      const target = Schema.decodeUnknownOption(Schema.fromJsonString(OAuthReturn))(
        sessionStorage.getItem("executor.oauth.return"),
      );
      const savedAccount = yield* client.dashboard.completeOAuth({ payload: { callbackUrl } });
      accountCredentialsChanged(get, savedAccount);
      if (Option.isSome(target)) {
        invalidate(get, appAtom(target.value.app));
        get.refresh(toolsAtom({ app: target.value.app }));
        refreshAppLinks(get, target.value.app);
      }
      return savedAccount;
    }),
  ),
).pipe(Atom.keepAlive);
