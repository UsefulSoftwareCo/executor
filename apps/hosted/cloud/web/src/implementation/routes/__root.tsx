import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { clearSessionDisplay, sessionAtom } from "@executor-js/hosted-web/contracts/auth";
import { ExecutorDevtools } from "@executor-js/devtools";
import { ErrorReportingIdentity } from "../error-reporting.tsx";
import { AnalyticsIdentity } from "../analytics.tsx";
import { ClientOnly, createRootRoute, Outlet } from "@tanstack/react-router";
import { PageError, PageNotFound } from "@executor-js/hosted-web/route-fallbacks";
import { AuthBoundary } from "@executor-js/hosted-web/auth";
import { OrganizationResumeBoundary } from "@executor-js/hosted-web/organization";
import { TeamSetupBoundary, TeamSetupPending } from "../components/team-setup.tsx";
import { useLocation } from "@tanstack/react-router";
import { hostedPageTitle } from "@executor-js/hosted-web/contracts/navigation";
import { DocumentTitleProvider, productTitle } from "@executor-js/ui/hooks/document-title";
import { DashboardDocument } from "@executor-js/dashboard-start/shell";
import styles from "@executor-js/hosted-web/styles?url";
import { fontPreloads } from "@executor-js/ui/lib/fonts";
import { requireSession, restoreLastOrganization } from "@executor-js/hosted-web/document";
import { serverDocument } from "../document.ts";
import { documentBuild } from "@executor-js/dashboard-start/document-build";
import type { ReactNode } from "react";

function CloudDocument({ children }: { readonly children: ReactNode }) {
  return (
    <DashboardDocument build={import.meta.env.SSR ? serverDocument().build : documentBuild()}>
      {children}
    </DashboardDocument>
  );
}

export const Route = createRootRoute({
  head: () => ({
    links: [...fontPreloads, { rel: "stylesheet", href: styles }],
    meta: [{ title: "Executor" }],
  }),
  shellComponent: CloudDocument,
  beforeLoad: async ({ location }) => {
    if (!import.meta.env.SSR) return;
    requireSession(serverDocument(), location.pathname, [
      "/login",
      "/login/sso",
      "/email/unsubscribe",
    ]);
    await restoreLastOrganization(serverDocument(), location.pathname);
  },
  component: () => <Root />,
  pendingComponent: TeamSetupPending,
  notFoundComponent: PageNotFound,
  errorComponent: PageError,
});

function Root() {
  const session = useAtomValue(sessionAtom);
  const { pathname } = useLocation();
  const ssoSignIn = pathname === "/login/sso";
  if (pathname === "/email/unsubscribe" || pathname === "/email/unsubscribe/")
    return (
      <DocumentTitleProvider fallbackTitle={productTitle("Email preferences")}>
        <Outlet />
      </DocumentTitleProvider>
    );
  return (
    <DocumentTitleProvider
      fallbackTitle={productTitle(
        pathname === "/create"
          ? "Create your team"
          : hostedPageTitle(pathname, { billing: "Billing" }),
      )}
    >
      <AnalyticsIdentity />
      <ErrorReportingIdentity />
      {ssoSignIn ? (
        <Outlet />
      ) : (
        <AuthBoundary>
          <OrganizationResumeBoundary>
            <TeamSetupBoundary>
              <Outlet />
            </TeamSetupBoundary>
          </OrganizationResumeBoundary>
        </AuthBoundary>
      )}
      <ClientOnly>
        <ExecutorDevtools
          onSessionChange={clearSessionDisplay}
          identity={AsyncResult.isSuccess(session) && !session.waiting ? session.value : null}
        />
      </ClientOnly>
    </DocumentTitleProvider>
  );
}
