import { type App, AppProviderFailed, activeId } from "@executor-js/sdk";
import { Cause, Option, Schema } from "effect";
import { ProviderErrorNotice } from "@executor-js/ui/dashboard/provider-error-notice";
import { CompactFailure, ErrorNotice } from "@executor-js/ui/dashboard/error-notice";
import { UserFacingError } from "@executor-js/utils/user-facing-error";
import { ConnectionFailed, hasConnectionFailure } from "@executor-js/utils/connection-failure";
import { useCallback, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { DashboardProvider } from "@executor-js/ui/dashboard/context";
import type {
  AppLinkProps,
  AccountLinkProps,
  FailureProps,
} from "@executor-js/ui/contracts/dashboard";
import { Alert } from "@executor-js/ui/components/alert";
import { Button } from "@executor-js/ui/components/button";
import { dashboardAtoms } from "../../contracts/dashboard-bindings.ts";
import { catalogIconsAtom } from "@executor-js/ui/contracts/icons";
import { catalogAtom } from "../../contracts/api.ts";
import { useOrganizationRoute } from "./organization.tsx";
import { appError } from "../../contracts/apps.ts";
import type { HostedError } from "../../contracts/errors.ts";
import { useProductBrand } from "@executor-js/ui/hooks/product-brand";

const catalogIcons = catalogIconsAtom(catalogAtom);
export function useDashboardAtoms() {
  return dashboardAtoms(useOrganizationRoute().organization);
}

const AppLink = ({ app, view, tool, ...props }: AppLinkProps) => {
  const { slug: organizationSlug } = useOrganizationRoute();
  return (
    <Link
      to="/org/$organizationSlug/apps/$appId"
      params={{ organizationSlug, appId: app }}
      search={{ view, tool }}
      {...props}
    />
  );
};
const AccountLink = ({ account, children, ...props }: AccountLinkProps) => {
  const { slug: organizationSlug } = useOrganizationRoute();
  return (
    <Link
      to="/org/$organizationSlug/accounts"
      params={{ organizationSlug }}
      search={{ account }}
      {...props}
    >
      {children}
    </Link>
  );
};
export function HostedFailure({ cause, retry, retrying, layout }: FailureProps<HostedError>) {
  const brand = useProductBrand();
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error) && Schema.is(AppProviderFailed)(error.value))
    return (
      <ProviderErrorNotice
        error={error.value}
        context="While using this app and its accounts."
        retry={retry}
        retrying={retrying}
        layout={layout}
      />
    );
  if (Option.isSome(error) && UserFacingError.is(error.value))
    return (
      <ErrorNotice
        error={error.value}
        context={`While completing this action in ${brand.name}.`}
        retry={retry}
        retrying={retrying}
        layout={layout}
      />
    );
  if (hasConnectionFailure(cause))
    return (
      <ErrorNotice
        error={new ConnectionFailed()}
        context={`While completing this action in ${brand.name}.`}
        retry={retry}
        retrying={retrying}
        layout={layout}
      />
    );
  if (layout === "compact")
    return (
      <CompactFailure title="Unable to complete this request">
        <div>{appError(cause)}</div>
        {retry && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button variant="outline" size="xs" onClick={retry}>
              Retry
            </Button>
          </div>
        )}
      </CompactFailure>
    );
  return (
    <Alert className="error-state flex items-start gap-2.5 p-[15px] border border-border rounded-[7px] mb-4 [&_>_svg]:text-destructive [&_>_svg]:shrink-0 [&_>_svg]:mt-0.5 [&_>_div]:min-w-0 [&_>_div]:wrap-anywhere [&_>_div]:flex-1 [&_strong]:text-[13px] [&_strong]:font-medium [&_p]:text-[12px] [&_p]:text-muted-foreground [&_p]:mt-0.75 max-[740px]:flex-wrap max-[740px]:[&_>_div]:basis-[calc(100%_-_30px)] max-[740px]:[&_>_button]:ml-6.75">
      <div>
        <strong>Unable to complete this request</strong>
        <p>{appError(cause)}</p>
      </div>
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          Retry
        </Button>
      )}
    </Alert>
  );
}
export function HostedDashboard({ children }: { readonly children: ReactNode }) {
  const { id } = useOrganizationRoute();
  const appIconUrl = useCallback(
    (app: App) =>
      id === undefined
        ? undefined
        : `/api/organizations/${encodeURIComponent(id)}/apps/${encodeURIComponent(app.id)}/icon?version=${encodeURIComponent(activeId(app) ?? "")}`,
    [id],
  );
  return (
    <DashboardProvider
      catalogIcons={catalogIcons}
      AppLink={AppLink}
      AccountLink={AccountLink}
      appIconUrl={appIconUrl}
    >
      {children}
    </DashboardProvider>
  );
}
