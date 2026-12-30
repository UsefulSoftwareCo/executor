import { createFileRoute } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { parseAccountSearch } from "@executor-js/hosted-web/contracts/navigation";
import { SecurityPending } from "@executor-js/hosted-web/account";
import { SecurityPage } from "@executor-js/hosted-web/pages/security";
import { ChangePassword, ChangePasswordPending } from "../components/change-password.tsx";
import { SelfHostPasskeys } from "../components/passkeys.tsx";
import { TwoFactor, TwoFactorPending } from "../components/two-factor.tsx";
import { ConnectSso } from "../components/connect-sso.tsx";

export const Route = createFileRoute("/account/security")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...parseAccountSearch(search),
    error: Option.getOrUndefined(Schema.decodeUnknownOption(Schema.NonEmptyString)(search.error)),
  }),
  pendingComponent: () => (
    <SecurityPending>
      <ChangePasswordPending />
      <TwoFactorPending />
    </SecurityPending>
  ),
  component: () => (
    <SecurityPage>
      <ChangePassword />
      <TwoFactor />
      <SelfHostPasskeys />
      <ConnectSso refused={Route.useSearch().error} />
    </SecurityPage>
  ),
});
