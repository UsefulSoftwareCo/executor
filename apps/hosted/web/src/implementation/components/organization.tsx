import { usePreload } from "@executor-js/ui/dashboard/context";
import { useGuardedPreload } from "@executor-js/dashboard-start/registry";
import { PageFrame, PageHeader } from "@executor-js/ui/dashboard/page";
import {
  OrganizationSlug,
  OrganizationReference,
  organizationHandle,
  organizationSlugMaxLength,
} from "@executor-js/hosted-server/organization";
import { organizationTargetAtom } from "../../contracts/organization-reference.ts";
import { type Atom, AsyncResult } from "effect/reactivity";
import { EmptyState } from "@executor-js/ui/dashboard/empty-state";
import { RegistryContext, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import type { OrganizationId, OrganizationAccess } from "@executor-js/hosted-server/organization";
// oxlint-disable-next-line no-restricted-imports -- ResumeOrganization renders it only at /, which its navigation leaves; OrganizationEntry and OrganizationDestination read atoms, not the location
import { Link, Navigate, useLocation, useMatches, useNavigate } from "@tanstack/react-router";
import { Cause, Exit, Match, Option, Schema } from "effect";
import { lastOrganizationAtom, sessionAtom } from "../../contracts/auth.ts";
import { OrganizationResume } from "../../contracts/navigation.ts";
import { rememberOrganization, forgetOrganization } from "../last-organization.ts";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, ArrowUp01Icon, Building03Icon } from "@hugeicons/core-free-icons";
import { Dialog, DialogContent, DialogTitle } from "@executor-js/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@executor-js/ui/components/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@executor-js/ui/components/avatar";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useHeldWhileSplitViewsDraw } from "@executor-js/dashboard-start/split-views";
import {
  accessAtom,
  organizationPresentation,
  createOrganizationAtom,
  organizationArchived,
  organizationsAtom,
  OrganizationFailed,
  type OrganizationSummary,
} from "../../contracts/organization.ts";
import { Button } from "@executor-js/ui/components/button";
import { Spinner } from "@executor-js/ui/components/spinner";

import { HostedDashboard } from "./dashboard-bindings.tsx";
import {
  OrganizationForm,
  OrganizationFormError,
  OrganizationFormField,
  OrganizationFormHeader,
  OrganizationFormSubmit,
} from "./organization-form.tsx";
import { OrganizationSwitcherSkeleton } from "./dashboard-frame.tsx";
import { HostedEntry, DashboardEntryPending, OrganizationLookupError } from "./entry.tsx";
import { useSettled, leaveDocument, useDrawnInsteadOfRoute } from "@executor-js/ui/hooks/settle";

const OrganizationContext = createContext<
  | (OrganizationAccess & {
      readonly name: string;
      readonly slug: string;
      readonly logo: string | null;
      readonly archived: boolean;
      readonly checking: boolean;
    })
  | null
>(null);
const OrganizationRouteContext = createContext<{
  readonly organization: OrganizationReference;
  readonly slug: string;
  readonly role: OrganizationAccess["role"] | undefined;
  readonly id: OrganizationId | undefined;
  readonly name: string | undefined;
  readonly unavailable: boolean;
  readonly released: boolean;
  readonly metadataFailed: boolean;
  readonly retry: () => void;
} | null>(null);

export function useOrganizationRouteRole(): OrganizationAccess["role"] | undefined {
  return useContext(OrganizationRouteContext)?.role;
}

export function useOrganizationRoute() {
  const value = useContext(OrganizationRouteContext);
  if (value === null) throw new Error("Organization route context is missing");
  return value;
}

export function useSwitchOrganization() {
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  return async (item: { readonly id: OrganizationId; readonly slug: string }) => {
    const previous = registry.get(organizationTargetAtom(OrganizationSlug.make(item.slug)));
    if (previous !== undefined && previous !== item.id) {
      leaveDocument((here) => here.assign(`/org/${encodeURIComponent(item.slug)}`));
      return;
    }
    registry.set(organizationTargetAtom(OrganizationSlug.make(item.slug)), item.id);
    await navigate({
      to: "/org/$organizationSlug",
      params: { organizationSlug: item.slug },
    });
  };
}

export function OrganizationContent({
  children,
  pending,
}: {
  readonly children: ReactNode;
  readonly pending: ReactNode;
}) {
  const route = useOrganizationRoute();
  useDrawnInsteadOfRoute(route.unavailable);
  return route.unavailable ? (
    <section className="p-6">
      <EmptyState
        title="Organization unavailable"
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button onClick={route.retry}>Try again</Button>
            <Link className="text-sm underline underline-offset-4" to="/">
              Choose organization
            </Link>
          </div>
        }
      >
        This organization does not exist or you do not have access.
      </EmptyState>
    </section>
  ) : route.released ? (
    children
  ) : (
    pending
  );
}
export function OrganizationDetailsBoundary({
  children,
  pending,
  title = "Organization settings",
}: {
  readonly children: ReactNode;
  readonly pending: ReactNode;
  readonly title?: string;
}) {
  const organization = useContext(OrganizationContext);
  const route = useOrganizationRoute();
  if (organization === null && route.metadataFailed)
    return (
      <PageFrame>
        <PageHeader title={title} />
        <p role="alert">Unable to load {title.toLowerCase()}.</p>
        <Button variant="outline" onClick={route.retry}>
          Try again
        </Button>
      </PageFrame>
    );
  return organization === null ? pending : children;
}
export function useOrganizationDetails() {
  return useContext(OrganizationContext);
}
export function useOrganization() {
  const value = useContext(OrganizationContext);
  if (value === null) throw new Error("Organization context is missing");
  return value;
}
export function organizationError(cause: Cause.Cause<OrganizationFailed | Schema.SchemaError>) {
  return Option.match(Cause.findErrorOption(cause), {
    onSome: Match.type<OrganizationFailed | Schema.SchemaError>().pipe(
      Match.tagsExhaustive({
        OrganizationFailed: (error) => error.message,
        SchemaError: () => "The server returned an unexpected organization. Reload and try again.",
      }),
    ),
    onNone: () => "Unable to complete this change. Try again.",
  });
}

export function CreateOrganization({
  onCreated,
  children,
}: {
  readonly onCreated?: (organization: OrganizationSummary) => void | Promise<void>;
  readonly children: ReactNode;
}) {
  const create = useSettled(useAtomSet(createOrganizationAtom, { mode: "promiseExit" }));
  const state = useAtomValue(createOrganizationAtom);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState<string | null>(null);
  return (
    <OrganizationForm
      onSubmit={async (event) => {
        event.preventDefault();
        setError(null);
        const data = new FormData(event.currentTarget);
        const result = await create({
          name: String(data.get("name")).trim(),
          slug: String(data.get("slug")).trim(),
        });
        if (Exit.isFailure(result)) setError(organizationError(result.cause));
        else await onCreated?.(result.value);
      }}
    >
      <OrganizationFormHeader>{children}</OrganizationFormHeader>
      <OrganizationFormField
        label="Name"
        name="name"
        placeholder="Acme"
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
        maxLength={100}
        autoComplete="organization"
        autoFocus
        disabled={state.waiting}
      />
      <OrganizationFormField
        label="Handle"
        name="slug"
        placeholder="acme"
        value={handle ?? organizationHandle(name)}
        onChange={(event) => setHandle(event.target.value)}
        required
        pattern="[a-z0-9]+(-[a-z0-9]+)*"
        title="Lowercase letters, numbers, and hyphens"
        maxLength={organizationSlugMaxLength}
        disabled={state.waiting}
      />
      <OrganizationFormError>{error}</OrganizationFormError>
      <OrganizationFormSubmit loading={state.waiting}>Create organization</OrganizationFormSubmit>
    </OrganizationForm>
  );
}

export function OrganizationResumeBoundary({ children }: { readonly children: ReactNode }) {
  const { pathname } = useLocation();
  const session = Option.getOrUndefined(AsyncResult.value(useAtomValue(sessionAtom)));
  if (pathname !== "/" || session === undefined || session === null) return children;
  return (
    <ResumeOrganization key={session.user.id} userId={session.user.id}>
      {children}
    </ResumeOrganization>
  );
}

function ResumeOrganization({
  userId,
  children,
}: {
  readonly userId: string;
  readonly children: ReactNode;
}) {
  const saved = useAtomValue(lastOrganizationAtom);
  const organizations = useAtomValue(organizationsAtom);
  const registry = useContext(RegistryContext);
  const [remembered] = useState(() => (saved?.user === userId ? saved.organization : undefined));
  const archived =
    remembered !== undefined &&
    AsyncResult.isSuccess(organizations) &&
    organizations.value.some((item) => item.id === remembered && organizationArchived(item));
  useEffect(() => {
    if (!archived || remembered === undefined) return;
    forgetOrganization(userId, remembered);
    const current = registry.get(lastOrganizationAtom);
    if (current?.user === userId && current.organization === remembered)
      registry.set(lastOrganizationAtom, null);
  }, [archived, remembered, userId, registry]);
  if (remembered === undefined || archived || !AsyncResult.isSuccess(organizations))
    return children;
  return (
    <Navigate
      to="/org/$organizationSlug"
      params={{ organizationSlug: remembered }}
      state={{ organizationResume: { organization: remembered, reference: remembered, userId } }}
      replace
    />
  );
}

function useOrganizationQueryReference(routeReference: OrganizationReference) {
  const [retained, setRetained] = useState(routeReference);
  const retainedTarget = useAtomValue(organizationTargetAtom(retained));
  const routeTarget = useAtomValue(organizationTargetAtom(routeReference));
  const sameOrganization =
    routeReference === retained || (retainedTarget !== undefined && retainedTarget === routeTarget);
  const reference = sameOrganization ? retained : routeReference;
  if (reference !== retained) setRetained(reference);
  return reference;
}

export type OrganizationPageReads = (
  organization: OrganizationReference,
  params: Readonly<Record<string, unknown>>,
  search?: Readonly<Record<string, unknown>>,
) => ReadonlyArray<Atom.Atom<unknown>>;

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    readonly organizationReads?: OrganizationPageReads;
  }
}

const refused = (access: Atom.Type<ReturnType<typeof accessAtom>>) =>
  AsyncResult.isFailure(access) &&
  Option.match(Cause.findErrorOption(access.cause), {
    onNone: () => false,
    onSome: (error) =>
      Match.value(error).pipe(
        Match.tag("OrganizationForbidden", "Unauthorized", () => true),
        Match.orElse(() => false),
      ),
  });

export function OrganizationBoundary({
  slug,
  children,
}: {
  readonly slug: string;
  readonly children: ReactNode;
}) {
  const reference = useOrganizationQueryReference(
    Schema.decodeUnknownSync(OrganizationReference)(slug),
  );
  const matches = useMatches();
  usePreload(accessAtom(reference), organizationsAtom);
  const released = useGuardedPreload(
    accessAtom(reference),
    matches.flatMap(
      (match) => match.staticData.organizationReads?.(reference, match.params, match.search) ?? [],
    ),
  );
  const access = useAtomValue(accessAtom(reference));
  const session = useAtomValue(sessionAtom);
  const snapshot = useAtomValue(organizationPresentation(reference));
  const registry = useContext(RegistryContext);
  const target = useAtomValue(organizationTargetAtom(reference));
  const organizations = useAtomValue(organizationsAtom);
  const refreshAccess = useAtomRefresh(accessAtom(reference));
  const refreshOrganizations = useAtomRefresh(organizationsAtom);
  const navigate = useNavigate();
  const location = useLocation();
  const resume = Option.getOrUndefined(
    Schema.decodeUnknownOption(OrganizationResume)(location.state.organizationResume),
  );
  const userId = Option.getOrUndefined(AsyncResult.value(session))?.user.id;
  const unavailable = refused(access);
  const rejectedResume =
    unavailable &&
    resume !== undefined &&
    resume.userId === userId &&
    ((resume.reference ?? resume.organization) === reference || resume.organization === target);
  useEffect(() => {
    if (!rejectedResume || resume === undefined) return;
    forgetOrganization(resume.userId, resume.organization);
    const saved = registry.get(lastOrganizationAtom);
    if (saved?.user === resume.userId && saved.organization === resume.organization)
      registry.set(lastOrganizationAtom, null);
    void navigate({ to: "/", replace: true });
  }, [rejectedResume, resume, navigate, registry]);
  useEffect(() => {
    if (
      !AsyncResult.isSuccess(access) ||
      access.waiting ||
      !AsyncResult.isSuccess(session) ||
      session.waiting ||
      session.value === null
    )
      return;
    const organization = access.value.organization;
    const user = session.value.user.id;
    const known = registry.get(organizationsAtom);
    const summary = AsyncResult.isSuccess(known)
      ? known.value.find((item) => item.id === organization)
      : undefined;
    if (summary !== undefined && organizationArchived(summary)) return;
    const remember = () => {
      if (document.visibilityState === "visible" && document.hasFocus())
        rememberOrganization(user, organization);
    };
    remember();
    window.addEventListener("focus", remember);
    document.addEventListener("visibilitychange", remember);
    return () => {
      window.removeEventListener("focus", remember);
      document.removeEventListener("visibilitychange", remember);
    };
  }, [access, session, registry, organizations]);
  const routeId = target ?? (AsyncResult.isSuccess(access) ? access.value.organization : undefined);
  const organization =
    AsyncResult.isSuccess(organizations) && routeId !== undefined
      ? organizations.value.find((item) => item.id === routeId)
      : undefined;
  const canonicalSlug = organization?.slug;
  useEffect(() => {
    if (rejectedResume) return;
    if (canonicalSlug !== undefined && canonicalSlug !== slug && target !== undefined) {
      const nextReference = OrganizationSlug.make(canonicalSlug);
      const previousTarget = registry.get(organizationTargetAtom(nextReference));
      if (previousTarget !== undefined && previousTarget !== target) {
        leaveDocument((here) =>
          here.replace(
            location.pathname.replace(
              `/org/${encodeURIComponent(slug)}`,
              `/org/${encodeURIComponent(canonicalSlug)}`,
            ) +
              location.searchStr +
              (location.hash ? `#${location.hash}` : ""),
          ),
        );
        return;
      }
      registry.set(organizationTargetAtom(nextReference), target);
      void navigate({
        to: ".",
        params: { organizationSlug: canonicalSlug },
        search: true,
        hash: true,
        state: true,
        replace: true,
      });
    }
  }, [
    canonicalSlug,
    slug,
    target,
    registry,
    navigate,
    location.pathname,
    location.searchStr,
    location.hash,
    rejectedResume,
  ]);
  const checked = AsyncResult.isFailure(access) ? undefined : snapshot;
  const checking = !AsyncResult.isSuccess(access);
  const identity = `${reference} ${location.href}`;
  const details = useHeldWhileSplitViewsDraw(
    identity,
    useMemo(
      () =>
        organization !== undefined && checked !== undefined
          ? {
              ...checked,
              checking,
              name: organization.name,
              slug: organization.slug,
              logo: organization.logo ?? null,
              archived: organizationArchived(organization),
            }
          : null,
      [organization, checked, checking],
    ),
  );
  const metadataFailed = AsyncResult.isFailure(access) || AsyncResult.isFailure(organizations);
  const role = checked?.role;
  const name = organization?.name;
  const route = useHeldWhileSplitViewsDraw(
    identity,
    useMemo(
      () => ({
        organization: reference,
        slug,
        role,
        id: routeId,
        name,
        unavailable,
        released,
        metadataFailed,
        retry: () => {
          refreshAccess();
          refreshOrganizations();
        },
      }),
      [
        reference,
        slug,
        role,
        routeId,
        name,
        unavailable,
        released,
        metadataFailed,
        refreshAccess,
        refreshOrganizations,
      ],
    ),
  );
  if (rejectedResume) return <DashboardEntryPending />;
  return (
    <OrganizationRouteContext value={route}>
      <OrganizationContext value={details}>
        <HostedDashboard>{children}</HostedDashboard>
      </OrganizationContext>
    </OrganizationRouteContext>
  );
}

export function OrganizationEntry({ allowCreate = true }: { readonly allowCreate?: boolean }) {
  const organizations = useAtomValue(organizationsAtom);
  const navigate = useNavigate();
  const refresh = useAtomRefresh(organizationsAtom);
  if (AsyncResult.isInitial(organizations)) return <DashboardEntryPending />;
  if (AsyncResult.isFailure(organizations))
    return (
      <DashboardEntryPending>
        <OrganizationLookupError retry={refresh} />
      </DashboardEntryPending>
    );
  const active = organizations.value.filter((item) => !organizationArchived(item));
  const archived = organizations.value.length - active.length;
  const only = active.length === 1 ? active[0] : undefined;
  if (only)
    return (
      <Navigate to="/org/$organizationSlug" params={{ organizationSlug: only.slug }} replace />
    );
  return (
    <HostedEntry title={active.length > 0 ? "Choose an organization" : "Your organizations"}>
      <div className="organization-entry flex flex-col gap-6">
        {active.length > 0 && (
          <div className="flex flex-col gap-2">
            {active.map((organization) => (
              <Button key={organization.id} variant="outline" asChild>
                <Link to="/org/$organizationSlug" params={{ organizationSlug: organization.slug }}>
                  {organization.name}
                </Link>
              </Button>
            ))}
          </div>
        )}
        {archived > 0 && (
          <p className="text-[13px] text-muted-foreground">
            {active.length === 0
              ? "Your organizations are archived. "
              : `${archived} archived ${archived === 1 ? "organization is" : "organizations are"} hidden. `}
            <Link to="/org" className="underline underline-offset-2">
              See all organizations
            </Link>
            .
          </p>
        )}
        {active.length === 0 &&
          (allowCreate ? (
            <CreateOrganization
              onCreated={({ slug }) =>
                navigate({ to: "/org/$organizationSlug", params: { organizationSlug: slug } })
              }
            >
              <h2>Create an organization</h2>
            </CreateOrganization>
          ) : (
            <EmptyState size="compact" title="No organization access">
              Your account has no access to this instance. Contact an administrator.
            </EmptyState>
          ))}
      </div>
    </HostedEntry>
  );
}

export function OrganizationDestination({
  organization,
}: {
  readonly organization: OrganizationId;
}) {
  const organizations = useAtomValue(organizationsAtom);
  const refresh = useAtomRefresh(organizationsAtom);
  if (AsyncResult.isInitial(organizations)) return <Spinner />;
  const target = AsyncResult.isSuccess(organizations)
    ? organizations.value.find((item) => item.id === organization)
    : undefined;
  if (!target && organizations.waiting) return <Spinner />;
  return target ? (
    <Navigate to="/org/$organizationSlug" params={{ organizationSlug: target.slug }} replace />
  ) : (
    <EmptyState
      title="Unable to open this organization"
      action={
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button onClick={refresh}>Try again</Button>
          <Link className="text-sm underline underline-offset-4" to="/">
            Choose organization
          </Link>
        </div>
      }
    />
  );
}
export function OrganizationAvatar({
  name,
  logo,
}: {
  readonly name: string;
  readonly logo?: string | null | undefined;
}) {
  return (
    <Avatar className="size-6 rounded-[5px] border font-mono font-medium" aria-hidden>
      {logo && (
        <AvatarImage src={logo} alt="" referrerPolicy="no-referrer" className="object-contain" />
      )}
      <AvatarFallback className="rounded-[5px] text-[11px]">
        {name.trim().slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

const visibleInSwitcher = (item: OrganizationSummary) => !organizationArchived(item);

export function OrganizationSwitcher({ allowCreate = true }: { readonly allowCreate?: boolean }) {
  const organizations = useAtomValue(organizationsAtom);
  const organization = useContext(OrganizationContext);
  const route = useOrganizationRoute();
  const switchOrganization = useSwitchOrganization();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (route.metadataFailed)
    return (
      <Button variant="ghost" className="h-12 w-full justify-start text-xs" onClick={route.retry}>
        Retry organization
      </Button>
    );
  if (!organization || !AsyncResult.isSuccess(organizations))
    return <OrganizationSwitcherSkeleton />;
  return (
    <div className="organization-switcher min-w-0 [padding:0_0_8px] [&_.auth-error]:mt-2 [&_.auth-error]:text-[12px] max-[640px]:pb-2">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          ref={triggerRef}
          className="organization-trigger flex items-center gap-2 w-full min-h-10 p-[6px] rounded-[6px] text-[13px] text-left hover:bg-accent [&[data-state='open']]:bg-accent disabled:cursor-wait disabled:opacity-60"
          aria-label={`Organization: ${organization.name}`}
        >
          <OrganizationAvatar name={organization.name} logo={organization.logo} />
          <span className="organization-name flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium">
            {organization.name}
          </span>
          <span className="organization-chevron flex items-center justify-center shrink-0 w-4.5 text-muted-foreground">
            <HugeiconsIcon icon={ArrowUp01Icon} strokeWidth={2} size={14} aria-hidden />
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="w-[248px] max-w-[calc(100vw-24px)] rounded-lg p-0 shadow-[0_8px_24px_#0003]"
          side="top"
          sideOffset={6}
          align="start"
          collisionPadding={12}
          aria-label="Switch organization"
          loop
          onCloseAutoFocus={(event) => {
            if (creating) event.preventDefault();
          }}
        >
          <DropdownMenuRadioGroup
            className="max-h-[260px] overflow-y-auto scroll-p-1 p-[5px]"
            value={organization.organization}
          >
            {organizations.value.filter(visibleInSwitcher).map((item) => (
              <DropdownMenuRadioItem
                className="min-h-[38px] cursor-pointer py-1.5 pr-8 pl-2 text-[13px] [&>[data-slot=dropdown-menu-item-indicator]]:right-2 [&>[data-slot=dropdown-menu-item-indicator]]:left-auto"
                key={item.id}
                value={item.id}
                textValue={item.name}
                onSelect={async (event) => {
                  event.preventDefault();
                  if (item.id === organization.organization) {
                    setOpen(false);
                    return;
                  }
                  setOpen(false);
                  await switchOrganization(item);
                }}
              >
                <OrganizationAvatar name={item.name} logo={item.logo} />
                <span className="organization-name flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium">
                  {item.name}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator className="m-0" />
          <div className="p-[5px]">
            <DropdownMenuItem asChild className="min-h-9 cursor-pointer p-2 text-xs">
              <Link to="/org">
                <HugeiconsIcon icon={Building03Icon} strokeWidth={2} size={16} aria-hidden />
                All organizations
              </Link>
            </DropdownMenuItem>
          </div>
          {allowCreate && (
            <div className="p-[5px]">
              <DropdownMenuItem
                className="min-h-9 p-2 text-xs text-muted-foreground"
                onSelect={() => setCreating(true)}
              >
                <HugeiconsIcon icon={Add01Icon} strokeWidth={2} size={16} aria-hidden />
                Create organization
              </DropdownMenuItem>
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent
          className="max-h-[calc(100dvh-32px)] overflow-y-auto sm:max-w-[480px]"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        >
          <CreateOrganization
            onCreated={async ({ slug }) => {
              setCreating(false);
              await navigate({
                to: "/org/$organizationSlug",
                params: { organizationSlug: slug },
              });
            }}
          >
            <DialogTitle className="pr-7">Create organization</DialogTitle>
          </CreateOrganization>
        </DialogContent>
      </Dialog>
    </div>
  );
}
