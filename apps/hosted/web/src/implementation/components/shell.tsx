import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  OrganizationSwitcher,
  useOrganizationDetails,
  useOrganizationRoute,
} from "./organization.tsx";
import { DashboardFrame } from "./dashboard-frame.tsx";
import type { CommandBarItem } from "./command-bar.tsx";

export function DashboardShell({
  navigation,
  banner,
  support,
  notice,
  commandItems,
  news,
  children,
  allowCreateOrganization = true,
}: {
  readonly navigation: ReactNode;
  readonly banner?: ReactNode;
  readonly support?: ReactNode;
  readonly notice?: ReactNode;
  readonly commandItems?: ReadonlyArray<CommandBarItem> | undefined;
  readonly news?: ReactNode;
  readonly children: ReactNode;
  readonly allowCreateOrganization?: boolean;
}) {
  const { slug: organizationSlug } = useOrganizationRoute();
  const archived = useOrganizationDetails()?.archived === true;
  return (
    <DashboardFrame
      organizationSlug={organizationSlug}
      organization={<OrganizationSwitcher allowCreate={allowCreateOrganization} />}
      navigation={navigation}
      banner={
        archived ? (
          <>
            <ArchivedBanner />
            {banner}
          </>
        ) : (
          banner
        )
      }
      support={support}
      notice={notice}
      commandItems={commandItems}
      news={news}
    >
      {children}
    </DashboardFrame>
  );
}

function ArchivedBanner() {
  const organization = useOrganizationDetails();
  const { slug } = useOrganizationRoute();
  return (
    <div
      role="status"
      className="archived-organization-banner border-b bg-muted px-4 py-2 text-center text-[13px]"
    >
      {organization?.name ?? "This organization"} is archived. Agent connections are refused until
      an owner unarchives it in{" "}
      <Link
        to="/org/$organizationSlug/settings"
        params={{ organizationSlug: slug }}
        className="underline underline-offset-2"
      >
        organization settings
      </Link>
      .
    </div>
  );
}
