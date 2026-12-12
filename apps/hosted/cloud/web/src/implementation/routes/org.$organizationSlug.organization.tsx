import { Suspense } from "react";
import { useAtomValue } from "@effect/atom-react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { parseOrganizationSearch } from "@executor-js/hosted-web/contracts/navigation";
import { OrganizationPage, type MemberLimit } from "@executor-js/hosted-web/pages/organization";
import { useOrganizationRoute } from "@executor-js/hosted-web/organization";
import { Button } from "@executor-js/ui/components/button";
import { Option } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { DeleteOrganization } from "../components/delete-organization.tsx";
import { SsoSettings } from "../components/sso-settings.tsx";
import { PublishingIdentitySettings } from "../components/publishing-identity-settings.tsx";
import { BillingSettings } from "../components/billing-settings.tsx";
import { memberLimitAtom } from "../../contracts/billing.ts";

const noMemberLimit = Atom.make(AsyncResult.initial<{ readonly limit: number | null }>());

function useMemberLimit(): MemberLimit | undefined {
  const organization = useOrganizationRoute();
  const administrator = organization.role === "owner" || organization.role === "admin";
  const result = useAtomValue(
    administrator ? memberLimitAtom(organization.organization) : noMemberLimit,
  );
  const confirmed = Option.getOrUndefined(AsyncResult.value(result));
  if (confirmed === undefined) return undefined;
  return {
    limit: confirmed.limit,
    upgrade: (
      <Button asChild>
        <Link
          to="/org/$organizationSlug/billing"
          params={{ organizationSlug: organization.slug }}
          search={{ organization: "", plan: "" }}
        >
          Upgrade plan
        </Link>
      </Button>
    ),
  };
}

function CloudOrganizationPage() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <OrganizationPage
      emailInvitations
      memberLimit={useMemberLimit()}
      generalFooter={<DeleteOrganization />}
      extraTabs={[
        { id: "billing", label: "Billing", content: <BillingSettings /> },
        {
          id: "security",
          label: "Security",
          content: (
            <>
              <Suspense fallback={null}>
                <SsoSettings />
              </Suspense>
              <PublishingIdentitySettings />
            </>
          ),
        },
      ]}
      tab={tab}
      onTabChange={(next) => void navigate({ search: { tab: next }, replace: true })}
    />
  );
}

export const Route = createFileRoute("/org/$organizationSlug/organization")({
  validateSearch: parseOrganizationSearch,
  component: CloudOrganizationPage,
});
