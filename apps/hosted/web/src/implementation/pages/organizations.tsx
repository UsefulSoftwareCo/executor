import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { Button } from "@executor-js/ui/components/button";
import {
  organizationArchived,
  organizationsAtom,
  type OrganizationSummary,
} from "../../contracts/organization.ts";
import { HostedEntry, HostedEntryLoading } from "../components/entry.tsx";
import { OrganizationAvatar } from "../components/organization.tsx";

function OrganizationGroup({
  heading,
  empty,
  organizations,
}: {
  readonly heading: string;
  readonly empty: string;
  readonly organizations: ReadonlyArray<OrganizationSummary>;
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={heading}>
      <h2 className="text-[13px] font-medium text-muted-foreground">{heading}</h2>
      {organizations.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{empty}</p>
      ) : (
        <ul className="divide-y rounded-[6px] border" aria-label={`${heading} organizations`}>
          {organizations.map((organization) => (
            <li key={organization.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <OrganizationAvatar name={organization.name} logo={organization.logo} />
              <span className="min-w-0 flex-1 truncate font-medium">{organization.name}</span>
              <Button variant="outline" size="sm" asChild>
                <Link
                  to="/org/$organizationSlug"
                  params={{ organizationSlug: organization.slug }}
                  aria-label={`Open ${organization.name}`}
                >
                  Open
                </Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function OrganizationsPage() {
  const organizations = useAtomValue(organizationsAtom);
  const retry = useAtomRefresh(organizationsAtom);
  if (AsyncResult.isInitial(organizations)) return <HostedEntryLoading />;
  if (AsyncResult.isFailure(organizations))
    return (
      <HostedEntry title="Organizations" wide>
        <div role="alert" className="flex items-center justify-between gap-2 text-sm">
          <span className="text-destructive">Could not load your organizations.</span>
          <Button variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      </HostedEntry>
    );
  const archived = organizations.value.filter(organizationArchived);
  const active = organizations.value.filter((organization) => !organizationArchived(organization));
  return (
    <HostedEntry
      title="Organizations"
      description="Every organization you belong to. Archived organizations refuse agent connections until an owner unarchives them."
      wide
    >
      <div className="flex flex-col gap-6">
        <OrganizationGroup
          heading="Active"
          empty="You have no active organizations."
          organizations={active}
        />
        <OrganizationGroup
          heading="Archived"
          empty="You have no archived organizations."
          organizations={archived}
        />
      </div>
    </HostedEntry>
  );
}
