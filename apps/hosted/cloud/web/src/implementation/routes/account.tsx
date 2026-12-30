import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ErrorTrackingProvider } from "@executor-js/ui/dashboard/error-tracking";
import { AccountPending, AccountShell } from "@executor-js/hosted-web/account";
import { CloudSupport } from "../components/support.tsx";
import { PasskeysPending } from "@executor-js/hosted-web/passkeys";
import { passkeyHint } from "../passkey-hint.ts";

export const Route = createFileRoute("/account")({
  component: AccountLayout,
  pendingComponent: () => (
    <AccountPending support={<CloudSupport />} security={<PasskeysPending hint={passkeyHint} />} />
  ),
});

function AccountLayout() {
  return (
    <ErrorTrackingProvider>
      <AccountShell support={<CloudSupport />}>
        <Outlet />
      </AccountShell>
    </ErrorTrackingProvider>
  );
}
