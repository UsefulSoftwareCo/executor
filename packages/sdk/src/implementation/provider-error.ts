import type { Effect } from "effect";
import type { ProviderError } from "apps/contracts";
import { providerReason } from "../contracts/provider-reason.ts";
import { providerDisplayName } from "../contracts/provider.ts";
import { AppProviderFailed, type RenewalFailure } from "../contracts/tools.ts";
import type { snapshot } from "./tools.ts";

export function appProviderFailure(
  state: Effect.Success<ReturnType<typeof snapshot>>,
  error: ProviderError,
  renewal?: "renewed" | RenewalFailure,
) {
  const selected = state.selections.flatMap(({ required, accounts }) =>
    accounts.map((account) => ({ account, provider: providerDisplayName(required.definition) })),
  );
  const match = selected.find(({ account }) => account.id === error.accountId);
  return new AppProviderFailed({
    app: state.app.id,
    version: state.version.id,
    reason: providerReason(error),
    status: error.status,
    ...(error.phase === undefined ? {} : { phase: error.phase }),
    ...(error.upstream === undefined ? {} : { upstream: error.upstream }),
    ...(renewal === undefined
      ? {}
      : renewal === "renewed"
        ? { credentialsRenewed: true as const }
        : { renewalFailure: renewal }),
    ...(match === undefined
      ? {}
      : {
          account: { id: match.account.id, label: match.account.label, provider: match.provider },
        }),
  });
}
