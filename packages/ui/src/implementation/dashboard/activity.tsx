import {
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { type Cause, Equal, Option } from "effect";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  BoxesIcon,
  Calendar03Icon,
  Cancel01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  ComputerIcon,
  ConnectIcon,
  FilterIcon,
  FlowIcon,
  HelpCircleIcon,
  HourglassOffIcon,
  Key01Icon,
  PencilEdit01Icon,
  RobotIcon,
  UnavailableIcon,
  UserIcon,
  ViewIcon,
  WebhookIcon,
} from "@hugeicons/core-free-icons";
import type { App, Cursor } from "@executor-js/sdk";
import type {
  ToolCall,
  ToolCallFilters,
  ToolCallKindFilter,
  ToolCallPage,
  ToolCallRange,
  ToolCallSource,
  ToolCallStatus,
} from "@executor-js/sdk/tool-call-log";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import {
  type Look,
  lookedAt,
  lookIsOver,
  nextLook,
  resumeLook,
  startLook,
  stopLook,
} from "../../contracts/tool-call-look.ts";
import { freshForMs } from "../../contracts/refresh.ts";
import {
  activeFilters,
  anyToolCallRequest,
  anyToolCallSearch,
  appliedFilterCount,
  defaultToolCallRange,
  type ActivitySearchChange,
  type FilterName,
  noFilters,
  searchedReference,
  toolCallPageQuery,
  type ToolCallPageQuery,
  type ToolCallPageRequest,
  type ToolCallSearch,
} from "../../contracts/tool-calls.ts";
import { Avatar, AvatarFallback } from "../components/avatar.tsx";
import { Button } from "../components/button.tsx";
import { LocalTime, shortMoment } from "../components/local-time.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../components/dropdown-menu.tsx";
import { Skeleton } from "../components/skeleton.tsx";
import { Spinner } from "../components/spinner.tsx";
import { productTitle, useDocumentTitle } from "../hooks/document-title.ts";
import { useMediaQuery } from "../hooks/media-query.ts";
import { useSettling } from "../hooks/settle.ts";
import { AgentIcon } from "./agent-icon.tsx";
import { CopyButton } from "./code.tsx";
import { AppIcon, SearchInput } from "./common.tsx";
import { usePreload } from "./context.tsx";
import { EmptyState } from "./empty-state.tsx";
import { LoadingAnnouncement } from "./loading.tsx";
import { PageFrame, PageHeader } from "./page.tsx";

export const activityTitle = "Activity";
export const activityDescription =
  "Which tools were called, by whom, and how each call ended. Calls are kept for 30 days.";

export function ActivityFrame({ children }: { readonly children: ReactNode }) {
  return (
    <PageFrame>
      <PageHeader title={activityTitle} description={activityDescription} />
      {children}
    </PageFrame>
  );
}

export const activitySearchPlaceholder = "Search or paste a reference";

export function ActivityFilterButton({
  count,
  ...props
}: { readonly count: number } & Omit<ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={count === 0 ? "Filter" : `Filter, ${count} applied`}
      {...props}
    >
      <HugeiconsIcon icon={FilterIcon} strokeWidth={2} aria-hidden />
      Filter
      {count > 0 && (
        <span
          aria-hidden
          className="rounded-full bg-foreground px-1.5 text-[11px] leading-4.5 text-background"
        >
          {count}
        </span>
      )}
    </Button>
  );
}

export function ActivityToolbarPending({ search }: { readonly search: ToolCallSearch }) {
  return (
    <div inert className="mb-2.5 flex items-center gap-2">
      <SearchInput
        value={search.q ?? ""}
        onChange={() => {}}
        placeholder={activitySearchPlaceholder}
      />
      <ActivityFilterButton count={appliedFilterCount(search)} />
    </div>
  );
}

export function ActivityListPending() {
  return (
    <>
      <div className="mb-3 flex min-h-6 items-center">
        <Skeleton className="h-3.5 w-48" />
      </div>
      <div className="min-h-64 border-t">
        <LoadingAnnouncement>Loading tool calls…</LoadingAnnouncement>
      </div>
    </>
  );
}

export function ActivityPending({ search }: { readonly search: ToolCallSearch }) {
  return (
    <ActivityFrame>
      <ActivityToolbarPending search={search} />
      <ActivityListPending />
    </ActivityFrame>
  );
}

export interface ActivityMemberMarkProps {
  readonly name: string;
  readonly image: string | null;
  readonly className?: string;
}

export type ActivityPeople =
  | {
      readonly kind: "organization";
      readonly everyone: boolean;
      readonly MemberMark: ComponentType<ActivityMemberMarkProps>;
    }
  | { readonly kind: "single-user" };

export interface ActivityBindings<E> {
  readonly page: (search: ToolCallSearch, request?: ToolCallPageRequest) => Query<ToolCallPage, E>;
  readonly filters: (range: ToolCallRange) => Query<ToolCallFilters, E>;
  readonly Failure: ComponentType<FailureProps<NoInfer<E>>>;
  readonly people: ActivityPeople;
  readonly connect: ReactNode;
}

export interface ActivityPageProps<E> extends ActivityBindings<E> {
  readonly search: ToolCallSearch;
  readonly onSearchChange: ActivitySearchChange;
}

const seesEveryone = (people: ActivityPeople) => people.kind === "single-user" || people.everyone;
const memberMark = (people: ActivityPeople) =>
  people.kind === "organization" && people.everyone ? people.MemberMark : undefined;

export function ActivityPage<E>({ search, onSearchChange, ...bindings }: ActivityPageProps<E>) {
  usePreload(bindings.page(search), bindings.filters(search.range ?? defaultToolCallRange));
  useDocumentTitle(productTitle(activityTitle));
  return (
    <ActivityFrame>
      <ToolCalls bindings={bindings} search={search} onChange={onSearchChange} />
    </ActivityFrame>
  );
}

const all = "*all";
type Icon = typeof Clock01Icon;

const ranges: ReadonlyArray<readonly [ToolCallRange, string]> = [
  ["24h", "Last 24 hours"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
];
const rangeLabel = (range: ToolCallRange) =>
  ranges.find(([each]) => each === range)?.[1] ?? "Last 7 days";

const sourceIcons: Record<ToolCallSource, Icon> = {
  agent: RobotIcon,
  "api-key": Key01Icon,
  dashboard: ComputerIcon,
  schedule: Calendar03Icon,
  webhook: WebhookIcon,
  workflow: FlowIcon,
};
const sourceKinds: Record<ToolCallSource, string> = {
  agent: "Agent",
  "api-key": "API key",
  dashboard: "Dashboard",
  schedule: "Schedule",
  webhook: "Webhook",
  workflow: "Workflow",
};
const sourceName = (source: ToolCall["source"]) => source.name ?? sourceKinds[source.kind];

function SourceMark({
  source,
  className,
}: {
  readonly source: Pick<ToolCall["source"], "kind" | "name" | "icon">;
  readonly className: string;
}) {
  return source.kind === "agent" ? (
    <AgentIcon name={source.name} icon={source.icon} className={className} />
  ) : (
    <HugeiconsIcon
      icon={sourceIcons[source.kind]}
      strokeWidth={2}
      className={className}
      aria-hidden
    />
  );
}

const pills = {
  good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  bad: "bg-destructive/10 text-destructive",
  warn: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  muted: "bg-muted text-muted-foreground",
};
const statuses: Record<
  ToolCallStatus,
  { readonly label: string; readonly tone: string; readonly icon: Icon; readonly ink: string }
> = {
  succeeded: {
    label: "Succeeded",
    tone: pills.good,
    icon: CheckmarkCircle02Icon,
    ink: "text-emerald-600 dark:text-emerald-400",
  },
  failed: { label: "Failed", tone: pills.bad, icon: CancelCircleIcon, ink: "text-destructive" },
  "awaiting-approval": {
    label: "Needs approval",
    tone: pills.warn,
    icon: Clock01Icon,
    ink: "text-amber-600 dark:text-amber-400",
  },
  denied: {
    label: "Denied",
    tone: pills.muted,
    icon: UnavailableIcon,
    ink: "text-muted-foreground",
  },
  expired: {
    label: "Expired",
    tone: pills.muted,
    icon: HourglassOffIcon,
    ink: "text-muted-foreground",
  },
};
const kinds: Record<ToolCallKindFilter, { readonly label: string; readonly icon: Icon }> = {
  query: { label: "Reads only", icon: ViewIcon },
  mutation: { label: "Can make changes", icon: PencilEdit01Icon },
  unrecorded: { label: "Not recorded", icon: HelpCircleIcon },
};
const kindOrder: readonly ToolCallKindFilter[] = ["query", "mutation", "unrecorded"];
const statusOrder: readonly ToolCallStatus[] = [
  "succeeded",
  "failed",
  "awaiting-approval",
  "denied",
  "expired",
];

type Person = NonNullable<ToolCall["member"]>;
const personName = (person: Pick<Person, "name" | "email">) =>
  person.name || person.email || "Unknown member";

const appName = (call: ToolCall) => call.app.name ?? "An app you can no longer use";
const toolName = (call: ToolCall) => call.tool ?? "A tool the app does not have";
const accountName = (account: ToolCall["accounts"][number]) => account.name ?? "Personal account";

export const failureReason = (call: ToolCall): string | undefined => {
  if (call.errorType === null) return undefined;
  const app = call.app.name ?? "The app";
  const code = call.statusCode;
  switch (call.errorType) {
    case "AppProviderFailed":
      return code === null ? `${app} could not complete the request.` : `${app} returned ${code}.`;
    case "ToolCallFailed":
      return code === null ? "The tool reported an error." : `${app} returned ${code}.`;
    case "McpToolError":
      return "The tool returned an error result.";
    case "OAuthReconnectRequired":
      return "The account must be reconnected.";
    case "OAuthRenewalFailed":
      return `Executor could not renew the account's sign-in with ${app}.`;
    case "AccountRequired":
      return "No account is linked to the app for this call.";
    case "AccountNotFound":
      return "An account the call needed no longer exists.";
    case "AccountSelectionInvalid":
      return "The linked accounts do not match what the app requires.";
    case "AccountChoiceUnsupported":
      return "The caller chose accounts for the call, which calls cannot do.";
    case "AppNotFound":
      return "The app does not exist, or the caller may not use it.";
    case "AppNotDeployed":
      return "The app has no deployed version.";
    case "VersionNotFound":
      return "The app's version is no longer available.";
    case "AppEvaluationFailed":
      return "The app failed to load before the tool ran.";
    case "ToolListingTimedOut":
      return "The app took too long to list its tools.";
    case "ToolListingBusy":
      return "The server was busy with other large tool lists.";
    case "ToolNotFound":
      return "The app has no tool with this name.";
    case "ToolKindMismatch":
      return "The tool was called as a query when it writes, or the reverse.";
    case "InputInvalid":
      return "The input did not match the tool's schema.";
    case "ToolElicitationFailed":
      return "The tool asked for more input and did not get it.";
    case "ToolBlocked":
      return "The app's approval policy blocked the call.";
    case "ToolApprovalRequired":
      return "The tool needs approval, and the caller could not ask for it.";
    case "ToolPolicyFailed":
      return "The tool's approval policy failed before deciding.";
    case "ApprovalUnavailable":
      return "The app or its accounts changed after the call was reviewed, so it did not run.";
    case "StorageError":
      return "Executor could not read or write its saved data.";
    case "CredentialsError":
      return "Executor could not read the account's saved credentials.";
    case "CredentialSourceUnavailable":
      return "The password manager that keeps the account's credentials did not provide them.";
    case "OrganizationForbidden":
    case "Forbidden":
    case "AppAccessDenied":
      return "The caller was not allowed to use this app.";
    case "RequestInvalid":
      return "Executor could not read the request.";
    case "Interrupted":
      return "The call stopped before it finished.";
    case "Defect":
      return "Executor failed unexpectedly. Quote the reference when you report it.";
    default:
      return "The call failed.";
  }
};

const counted = (count: number, noun: string) =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
const duration = (ms: number | null) =>
  ms === null ? "–" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
const exactMoment: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "long" };
const searchedMoment: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

const typingDelayMs = 250;

function useSearchText(q: string | undefined, write: (q: string | undefined) => void) {
  const [text, setText] = useState(q ?? "");
  const written = useRef(q);
  const writeLatest = useEffectEvent(write);
  useSettling((text === "" ? undefined : text) !== q);
  useEffect(() => {
    if (q === written.current) return;
    written.current = q;
    setText(q ?? "");
  }, [q]);
  useEffect(() => {
    const next = text === "" ? undefined : text;
    if (next === written.current) return;
    const timer = setTimeout(() => {
      written.current = next;
      writeLatest(next);
    }, typingDelayMs);
    return () => clearTimeout(timer);
  }, [text]);
  const replace = (next: string | undefined) => {
    written.current = next;
    setText(next ?? "");
  };
  return { text, setText, replace };
}

function ToolCalls<E>({
  bindings,
  search,
  onChange,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly search: ToolCallSearch;
  readonly onChange: ActivitySearchChange;
}) {
  const field = useSearchText(search.q, (q) => onChange({ q }, { replace: true }));
  const reference = searchedReference(search);
  const toolbar = useRef<HTMLDivElement>(null);
  const narrow = (next: Partial<ToolCallSearch>) => {
    if (reference !== undefined) field.replace(undefined);
    onChange({ ...(reference === undefined ? {} : { ...noFilters, q: undefined }), ...next });
    toolbar.current?.scrollIntoView({ block: "nearest" });
  };
  const count = appliedFilterCount(search);
  return (
    <>
      <div ref={toolbar} className="mb-2.5 flex scroll-mt-4 items-center gap-2">
        <SearchInput
          value={field.text}
          onChange={field.setText}
          placeholder={activitySearchPlaceholder}
        />
        <FilterMenu bindings={bindings} search={search} onChange={onChange} count={count} />
      </div>
      <CallList bindings={bindings} search={search} onChange={onChange} narrow={narrow} />
    </>
  );
}

type Choice = { readonly value: string; readonly label: string; readonly mark: ReactNode };
type Facet = {
  readonly name: FilterName | "range";
  readonly label: string;
  readonly icon: Icon;
  readonly none?: string;
  readonly value: string | undefined;
  readonly choices: readonly Choice[];
  readonly fallback: string;
};

function AppMark({ app, name }: { readonly app: App | undefined; readonly name: string }) {
  return (
    <span className="contents [&_.provider-icon]:size-5 [&_.provider-icon]:rounded-[5px]">
      <AppIcon app={app} name={name} />
    </span>
  );
}

const StatusMark = ({ status }: { readonly status: ToolCallStatus }) => (
  <HugeiconsIcon
    icon={statuses[status].icon}
    strokeWidth={2}
    aria-hidden
    className={statuses[status].ink}
  />
);

const facetsFor = (
  search: ToolCallSearch,
  filters: ToolCallFilters | undefined,
  MemberMark: ComponentType<ActivityMemberMarkProps> | undefined,
  calls: readonly ToolCall[],
  every = false,
): readonly Facet[] => {
  const records = new Map(filters?.appRecords.map((app) => [app.id, app]));
  const members = filters?.members ?? [];
  const agents = filters?.agents ?? [];
  const connections = filters?.connections ?? [];
  const facets: Facet[] = [];
  if (MemberMark !== undefined && (every || members.length > 0 || search.member !== undefined))
    facets.push({
      name: "member",
      label: "Member",
      icon: UserIcon,
      none: "All members",
      value: search.member,
      choices: members.map((member) => {
        const label = personName(member);
        return {
          value: member.id,
          label,
          mark: <MemberMark name={label} image={member.image} className="size-5" />,
        };
      }),
      fallback: Option.match(
        Option.fromNullishOr(calls.find((call) => call.member?.id === search.member)?.member),
        { onNone: () => "Another member", onSome: personName },
      ),
    });
  facets.push({
    name: "app",
    label: "App",
    icon: BoxesIcon,
    none: "All apps",
    value: search.app,
    choices: (filters?.apps ?? []).map((app) => {
      const label = app.name ?? "An app you can no longer use";
      return { value: app.id, label, mark: <AppMark app={records.get(app.id)} name={label} /> };
    }),
    fallback: Option.match(Option.fromNullishOr(calls.find((call) => call.app.id === search.app)), {
      onNone: () => "Another app",
      onSome: appName,
    }),
  });
  facets.push({
    name: "kind",
    label: "Kind",
    icon: PencilEdit01Icon,
    none: "All kinds",
    value: search.kind,
    choices: kindOrder.map((kind) => ({
      value: kind,
      label: kinds[kind].label,
      mark: <HugeiconsIcon icon={kinds[kind].icon} strokeWidth={2} aria-hidden />,
    })),
    fallback: "Another kind",
  });
  facets.push({
    name: "status",
    label: "Status",
    icon: CheckmarkCircle02Icon,
    none: "All statuses",
    value: search.status,
    choices: statusOrder.map((status) => ({
      value: status,
      label: statuses[status].label,
      mark: <StatusMark status={status} />,
    })),
    fallback: "Another status",
  });
  if (every || agents.length > 0 || search.agent !== undefined)
    facets.push({
      name: "agent",
      label: "Agent",
      icon: RobotIcon,
      none: "All agents and keys",
      value: search.agent,
      choices: agents.map((agent) => ({
        value: agent.id,
        label: agent.name ?? sourceKinds[agent.source],
        mark: (
          <SourceMark
            source={{ kind: agent.source, name: agent.name, icon: agent.icon }}
            className="size-4"
          />
        ),
      })),
      fallback: Option.match(
        Option.fromNullishOr(calls.find((call) => call.source.id === search.agent)?.source),
        { onNone: () => "Another agent", onSome: sourceName },
      ),
    });
  if (every || connections.length > 0 || search.connection !== undefined)
    facets.push({
      name: "connection",
      label: "Connection",
      icon: ConnectIcon,
      none: "All connections",
      value: search.connection,
      choices: connections.map((connection) => ({
        value: connection.id,
        label: connection.name ?? "Unnamed connection",
        mark: <HugeiconsIcon icon={ConnectIcon} strokeWidth={2} aria-hidden />,
      })),
      fallback:
        calls.find((call) => call.connection?.id === search.connection)?.connection?.name ??
        "Another connection",
    });
  return facets;
};

const chosen = (facet: Facet) =>
  facet.value === undefined
    ? (facet.none ?? "")
    : (facet.choices.find((choice) => choice.value === facet.value)?.label ?? facet.fallback);

function useFacetSource<E>(bindings: ActivityBindings<E>, search: ToolCallSearch) {
  const range = search.range ?? defaultToolCallRange;
  const filters = useAtomValue(bindings.filters(range));
  return {
    filters: Option.getOrUndefined(AsyncResult.value(filters)),
    loading: AsyncResult.isInitial(filters),
    everyone: seesEveryone(bindings.people),
    MemberMark: memberMark(bindings.people),
  };
}

function FilterMenu<E>({
  bindings,
  search,
  onChange,
  count,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly search: ToolCallSearch;
  readonly onChange: ActivitySearchChange;
  readonly count: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <ActivityFilterButton count={count} />
      </DropdownMenuTrigger>
      {open && (
        <FilterMenuContent bindings={bindings} search={search} onChange={onChange} count={count} />
      )}
    </DropdownMenu>
  );
}

const roomBeside = "(min-width: 741px)";

function FilterMenuContent<E>({
  bindings,
  search,
  onChange,
  count,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly search: ToolCallSearch;
  readonly onChange: ActivitySearchChange;
  readonly count: number;
}) {
  const source = useFacetSource(bindings, search);
  const [every] = useState(source.loading);
  const beside = useMediaQuery(roomBeside);
  const [picking, setPicking] = useState<Facet["name"]>();
  const content = useRef<HTMLDivElement>(null);
  const range = search.range ?? defaultToolCallRange;
  const facets: readonly Facet[] = [
    ...facetsFor(search, source.filters, source.MemberMark, [], every),
    {
      name: "range",
      label: "Time range",
      icon: Clock01Icon,
      value: range,
      choices: ranges.map(([value, label]) => ({
        value,
        label,
        mark: <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} aria-hidden />,
      })),
      fallback: rangeLabel(range),
    },
  ];
  const facet = beside ? undefined : facets.find((candidate) => candidate.name === picking);
  const [left, setLeft] = useState<Facet["name"]>();
  const step = (event: Event, next: Facet["name"] | undefined) => {
    event.preventDefault();
    content.current?.focus();
    setLeft(next === undefined ? picking : undefined);
    setPicking(next);
  };
  useEffect(() => {
    if (picking !== undefined || left === undefined) return;
    content.current?.querySelector<HTMLElement>(`[data-facet="${left}"]`)?.focus();
  }, [picking, left]);
  const choose = (facet: Facet, value: string) => {
    if (facet.name === "range") {
      const next = ranges.find(([each]) => each === value)?.[0];
      onChange({ range: next === defaultToolCallRange ? undefined : next });
    } else if (facet.name === "kind") {
      onChange({ kind: kindOrder.find((kind) => kind === value) });
    } else if (facet.name === "status") {
      onChange({ status: statusOrder.find((status) => status === value) });
    } else if (facet.name === "app") {
      onChange({ app: source.filters?.apps.find((app) => app.id === value)?.id });
    } else onChange({ [facet.name]: value === all ? undefined : value });
  };
  const choices = (facet: Facet) => (
    <Choices facet={facet} loading={source.loading} onChoose={(value) => choose(facet, value)} />
  );
  const row = (facet: Facet) => (
    <>
      <HugeiconsIcon icon={facet.icon} strokeWidth={2} aria-hidden />
      {facet.label}
      <span className="min-w-0 flex-1 truncate pl-3 text-right text-xs text-muted-foreground">
        {chosen(facet)}
      </span>
    </>
  );
  return (
    <DropdownMenuContent
      ref={content}
      align="start"
      collisionPadding={16}
      className="w-64 max-w-[calc(100vw-32px)]"
    >
      {facet === undefined ? (
        <>
          <DropdownMenuGroup aria-label="Filters">
            {facets.map((each) =>
              beside ? (
                <DropdownMenuSub key={each.name}>
                  <DropdownMenuSubTrigger>{row(each)}</DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent
                      collisionPadding={16}
                      className="max-h-[min(360px,60dvh)] w-60 overflow-y-auto"
                    >
                      {choices(each)}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>
              ) : (
                <DropdownMenuItem
                  key={each.name}
                  data-facet={each.name}
                  onSelect={(event) => step(event, each.name)}
                >
                  {row(each)}
                  <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} aria-hidden />
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuGroup>
          {count > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onChange(noFilters)}>
                Clear filters
              </DropdownMenuItem>
            </>
          )}
        </>
      ) : (
        <>
          <DropdownMenuItem
            onSelect={(event) => step(event, undefined)}
            className="text-muted-foreground"
            aria-label={`${facet.label}, back to filters`}
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} aria-hidden />
            {facet.label}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <div className="max-h-[min(360px,60dvh)] overflow-y-auto">{choices(facet)}</div>
        </>
      )}
    </DropdownMenuContent>
  );
}

function Choices({
  facet,
  loading,
  onChoose,
}: {
  readonly facet: Facet;
  readonly loading: boolean;
  readonly onChoose: (value: string) => void;
}) {
  return (
    <DropdownMenuRadioGroup
      aria-label={facet.label}
      value={facet.value ?? all}
      onValueChange={onChoose}
    >
      {facet.none !== undefined && (
        <DropdownMenuRadioItem value={all}>
          <ChoiceMark>
            <HugeiconsIcon icon={facet.icon} strokeWidth={2} aria-hidden />
          </ChoiceMark>
          {facet.none}
        </DropdownMenuRadioItem>
      )}
      {facet.value !== undefined &&
        !facet.choices.some((choice) => choice.value === facet.value) && (
          <DropdownMenuRadioItem value={facet.value}>
            <ChoiceMark>
              <HugeiconsIcon icon={facet.icon} strokeWidth={2} aria-hidden />
            </ChoiceMark>
            {facet.fallback}
          </DropdownMenuRadioItem>
        )}
      {facet.choices.map((choice) => (
        <DropdownMenuRadioItem key={choice.value} value={choice.value}>
          <ChoiceMark>{choice.mark}</ChoiceMark>
          <span className="min-w-0 truncate">{choice.label}</span>
        </DropdownMenuRadioItem>
      ))}
      {loading && facet.name !== "kind" && facet.name !== "status" && facet.name !== "range" && (
        <div role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
          Loading choices…
        </div>
      )}
    </DropdownMenuRadioGroup>
  );
}

const ChoiceMark = ({ children }: { readonly children: ReactNode }) => (
  <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
    {children}
  </span>
);

function Chip({
  children,
  onRemove,
}: {
  readonly children: string;
  readonly onRemove: () => void;
}) {
  return (
    <Button
      variant="outline"
      size="xs"
      className="max-w-full rounded-full font-normal shadow-none max-[740px]:min-h-8 max-[740px]:px-2.5"
      aria-label={`Remove filter ${children}`}
      onClick={onRemove}
    >
      <span className="min-w-0 truncate">{children}</span>
      <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} aria-hidden />
    </Button>
  );
}

function Summary<E>({
  bindings,
  page,
  search,
  onChange,
  waiting,
  stale,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly page: ToolCallPage;
  readonly search: ToolCallSearch;
  readonly onChange: ActivitySearchChange;
  readonly waiting: boolean;
  readonly stale: boolean;
}) {
  const source = useFacetSource(bindings, search);
  const range = search.range ?? defaultToolCallRange;
  const reference = searchedReference(search) !== undefined;
  const total = `${page.totalCapped ? "More than " : ""}${counted(page.total, "tool call")}${
    source.everyone ? "" : " by you"
  }`;
  const text = stale
    ? "Loading tool calls…"
    : reference
      ? page.items.length === 0
        ? "No tool call has this reference"
        : "1 tool call with this reference"
      : page.searchedTo !== undefined
        ? `Newest matches first, in the ${rangeLabel(range).toLowerCase()}`
        : `${total} in the ${rangeLabel(range).toLowerCase()}`;
  const facets = facetsFor(search, source.filters, source.MemberMark, page.items);
  const ignored = reference && activeFilters(search).length > 0;
  return (
    <div
      className="mb-3 flex min-h-6 flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      aria-busy={waiting}
    >
      <span role="status" className="mr-1">
        {text}
      </span>
      {ignored && <span>Filters do not apply to a reference.</span>}
      {!reference &&
        facets
          .filter((facet) => facet.value !== undefined)
          .map((facet) => (
            <Chip
              key={facet.name}
              onRemove={() => onChange({ [facet.name]: undefined })}
            >{`${facet.label}: ${chosen(facet)}`}</Chip>
          ))}
      {!reference && search.session !== undefined && (
        <Chip onRemove={() => onChange({ session: undefined })}>One session</Chip>
      )}
      {!reference && search.run !== undefined && (
        <Chip onRemove={() => onChange({ run: undefined })}>One run</Chip>
      )}
    </div>
  );
}

const callColumns =
  "min-[900px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_124px_112px]";

type Opened = {
  readonly isOpen: (call: ToolCall) => boolean;
  readonly toggle: (call: ToolCall) => void;
};

function CallList<E>({
  bindings,
  search,
  onChange,
  narrow,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly search: ToolCallSearch;
  readonly onChange: ActivitySearchChange;
  readonly narrow: (next: Partial<ToolCallSearch>) => void;
}) {
  const { Failure, people } = bindings;
  const key = toolCallPageQuery(search);
  const [frozen, setFrozen] = useState<{
    readonly key: ToolCallPageQuery;
    readonly page: ToolCallPage;
  }>();
  const first = frozen !== undefined && Equal.equals(frozen.key, key) ? frozen.page : undefined;
  if (frozen !== undefined && first === undefined) setFrozen(undefined);
  const atom = first === undefined ? bindings.page(search) : notReading;
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const current = first ?? Option.getOrUndefined(AsyncResult.value(result));
  const [kept, setKept] = useState(current);
  if (current !== undefined && current !== kept) setKept(current);
  const reference = searchedReference(search);
  const [toggled, setToggled] = useState<{ readonly id: string; readonly open: boolean }>();
  const opened: Opened = {
    isOpen: (call) => (toggled?.id === call.id ? toggled.open : call.id === reference),
    toggle: (call) => setToggled({ id: call.id, open: !opened.isOpen(call) }),
  };
  const [more, setMore] = useState<{
    readonly key: ToolCallPageQuery;
    readonly cursors: readonly Cursor[];
  }>({ key, cursors: [] });
  const cursors = Equal.equals(more.key, key) ? more.cursors : [];
  if (AsyncResult.isFailure(result) && current === undefined)
    return (
      <>
        <div className="mb-3 min-h-6" />
        <Failure cause={result.cause} retry={retry} retrying={result.waiting} />
      </>
    );
  const page = current ?? kept;
  if (page === undefined) return <ActivityListPending />;
  const waiting = current === undefined || result.waiting;
  return (
    <>
      <Summary
        bindings={bindings}
        page={page}
        search={search}
        onChange={onChange}
        waiting={waiting}
        stale={current === undefined}
      />
      {AsyncResult.isFailure(result) && (
        <div className="mb-3">
          <Failure cause={result.cause} retry={retry} retrying={result.waiting} layout="compact" />
        </div>
      )}
      {page.items.length === 0 && page.searchedTo === undefined ? (
        <NoCalls bindings={bindings} search={search} onChange={onChange} />
      ) : (
        <div className={waiting && current === undefined ? "opacity-60 transition-opacity" : ""}>
          <div
            aria-hidden
            className={`hidden gap-4 border-b px-3 pb-2.5 text-xs text-muted-foreground min-[900px]:grid ${callColumns}`}
          >
            <span>Tool</span>
            <span>Called by</span>
            <span>Account</span>
            <span>Status</span>
            <span className="text-right">Time</span>
          </div>
          <ul aria-label="Tool calls" className="divide-y border-b">
            <Rows people={people} page={page} opened={opened} narrow={narrow} />
            {current !== undefined && (
              <Continuation
                bindings={bindings}
                search={search}
                page={page}
                found={page.items.length}
                refresh={waiting ? "waiting" : AsyncResult.isFailure(result) ? "failed" : "done"}
                freeze={(stopping) => {
                  if (!stopping && !freshEnough(result, retry)) return false;
                  setFrozen({ key, page });
                  return true;
                }}
                cursors={cursors}
                open={(cursor) => setMore({ key, cursors: [...cursors, cursor] })}
                opened={opened}
                narrow={narrow}
              />
            )}
          </ul>
        </div>
      )}
    </>
  );
}

function Rows({
  people,
  page,
  opened,
  narrow,
}: {
  readonly people: ActivityPeople;
  readonly page: ToolCallPage;
  readonly opened: Opened;
  readonly narrow: (next: Partial<ToolCallSearch>) => void;
}) {
  const apps = new Map(page.apps.map((app) => [app.id, app]));
  return page.items.map((call) => (
    <CallRow
      key={call.id}
      people={people}
      call={call}
      app={apps.get(call.app.id)}
      open={opened.isOpen(call)}
      onToggle={() => opened.toggle(call)}
      narrow={narrow}
    />
  ));
}

const notReading: Atom.Atom<AsyncResult.AsyncResult<ToolCallPage, never>> = Atom.make(
  AsyncResult.initial<ToolCallPage, never>(),
);

type Refresh = "waiting" | "failed" | "done";

const freshEnough = (
  result: AsyncResult.AsyncResult<ToolCallPage, unknown>,
  refreshNow: () => void,
) => {
  if (!AsyncResult.isSuccess(result) || Date.now() - result.timestamp < freshForMs) return true;
  refreshNow();
  return false;
};

interface OlderCalls<E> {
  readonly bindings: ActivityBindings<E>;
  readonly search: ToolCallSearch;
  readonly cursors: readonly Cursor[];
  readonly open: (cursor: Cursor) => void;
  readonly opened: Opened;
  readonly narrow: (next: Partial<ToolCallSearch>) => void;
}

function Continuation<E>({
  page,
  found,
  refresh,
  freeze,
  ...older
}: OlderCalls<E> & {
  readonly page: ToolCallPage;
  readonly found: number;
  readonly refresh: Refresh;
  readonly freeze: (stopping: boolean) => boolean;
}) {
  const { next, searchedTo } = page;
  if (next === undefined)
    return older.cursors.length > 0 && page.items.length === 0 ? (
      <NoOlderCalls found={found} />
    ) : null;
  if (searchedTo !== undefined)
    return (
      <LookFurther
        key={JSON.stringify([toolCallPageQuery(older.search), next])}
        from={page}
        found={found}
        refresh={refresh}
        freeze={freeze}
        {...older}
      />
    );
  if (!older.cursors.includes(next))
    return (
      <li className="flex justify-center py-4">
        <Button variant="outline" size="sm" onClick={() => older.open(next)}>
          Load more tool calls
        </Button>
      </li>
    );
  return <NextPage cursor={next} found={found} {...older} />;
}

function NoOlderCalls({ found }: { readonly found: number }) {
  return (
    <li role="status" className="px-3 py-4 text-center text-xs text-muted-foreground">
      {found > 0 ? "No older tool calls match." : "No tool calls match."}
    </li>
  );
}

function LookFurther<E>({
  from,
  found,
  refresh,
  freeze,
  ...older
}: OlderCalls<E> & {
  readonly from: ToolCallPage;
  readonly found: number;
  readonly refresh: Refresh;
  readonly freeze: (stopping: boolean) => boolean;
}) {
  const { bindings, search, opened, narrow } = older;
  const [look, setLook] = useState<Look>();
  const begin = (stopping: boolean) => {
    if (!freeze(stopping)) return;
    const started = startLook(from, found, Date.now());
    setLook(stopping ? stopLook(started) : started);
  };
  const beginRefreshed = useEffectEvent(() => {
    if (look === undefined) begin(false);
  });
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the time limit starts in the browser
    if (refresh === "done") beginRefreshed();
  }, [refresh]);
  const cursor = look === undefined ? undefined : nextLook(look);
  const [failure, setFailure] = useState<Cause.Cause<E>>();
  const reading = useTurn(cursor);
  const atom =
    cursor === undefined || !reading ? notReading : bindings.page(search, { cursor, once: true });
  const result = useAtomValue(atom);
  const failed = AsyncResult.isFailure(result) && !result.waiting ? result.cause : undefined;
  const answer =
    AsyncResult.isSuccess(result) && !result.waiting && cursor !== undefined
      ? result.value
      : undefined;
  useEffect(() => {
    if (answer === undefined || cursor === undefined) return;
    // oxlint-disable-next-line react/set-state-in-effect -- each answer moves the look on by one
    setLook((before) =>
      before !== undefined && nextLook(before) === cursor
        ? lookedAt(before, answer, Date.now())
        : before,
    );
  }, [answer, cursor]);
  useEffect(() => {
    if (failed === undefined) return;
    // oxlint-disable-next-line react/set-state-in-effect -- a failed read gives up its turn
    setFailure(failed);
    setLook((before) => before && stopLook(before));
  }, [failed]);
  const resume = () => {
    setFailure(undefined);
    setLook((before) => before && resumeLook(before, Date.now()));
  };
  const stop = () => (look === undefined ? begin(true) : setLook(stopLook(look)));
  const { Failure } = bindings;
  const last = look?.last ?? from;
  if (look === undefined && refresh === "failed") return null;
  return (
    <>
      {look?.pages.map((page, index) => (
        <Rows key={index} people={bindings.people} page={page} opened={opened} narrow={narrow} />
      ))}
      {look !== undefined && lookIsOver(look) ? (
        last.next === undefined ? (
          last.items.length === 0 && <NoOlderCalls found={look.found} />
        ) : (
          <Continuation page={last} found={look.found} refresh="done" freeze={freeze} {...older} />
        )
      ) : failure !== undefined ? (
        <li className="py-3">
          <Failure cause={failure} retry={resume} retrying={false} />
        </li>
      ) : (
        <LookProgress
          searchedTo={last.searchedTo}
          found={look?.found ?? found}
          resting={look?.resting}
          stop={stop}
          resume={resume}
        />
      )}
    </>
  );
}

const lookLock = "executor-activity-look";
function useTurn(cursor: Cursor | undefined): boolean {
  const [turn, setTurn] = useState<Cursor>();
  useEffect(() => {
    if (cursor === undefined) return;
    const over = new AbortController();
    const take = () =>
      new Promise<void>((release) => {
        if (over.signal.aborted) return release();
        over.signal.addEventListener("abort", () => release(), { once: true });
        setTurn(cursor);
      });
    // external: browsers offer locks only to pages served over https or from this computer.
    if ("locks" in navigator)
      navigator.locks.request(lookLock, { signal: over.signal }, take).catch(() => {});
    else void take();
    return () => {
      over.abort();
      setTurn(undefined);
    };
  }, [cursor]);
  return cursor !== undefined && turn === cursor;
}

function LookProgress({
  searchedTo,
  found,
  resting,
  stop,
  resume,
}: {
  readonly searchedTo: Date | undefined;
  readonly found: number;
  readonly resting: Look["resting"];
  readonly stop: () => void;
  readonly resume: () => void;
}) {
  const time = searchedTo !== undefined && (
    <LocalTime value={searchedTo} options={searchedMoment} />
  );
  return (
    <li className="flex flex-col items-center gap-3 px-3 py-4 text-center text-xs text-muted-foreground">
      {resting === undefined ? (
        <span className="flex items-center gap-2">
          <Spinner aria-hidden role="presentation" className="size-3.5" />
          <span>
            <span role="status">
              {found > 0 ? "Looking for older matches." : "No matches yet. Still looking."}
            </span>{" "}
            Searched back to {time}.
          </span>
        </span>
      ) : (
        <span role="status">
          {found > 0 ? "" : "No matches yet. "}
          {resting === "out-of-time" ? "Stopped after two minutes, at " : "Searched back to "}
          {time}.{" "}
          {resting === "out-of-time"
            ? "Older tool calls are not checked yet. Choose a shorter range or add a filter to finish sooner."
            : "Older tool calls may match too."}
        </span>
      )}
      <Button variant="outline" size="sm" onClick={resting === undefined ? stop : resume}>
        {resting === undefined ? "Stop" : "Keep looking"}
      </Button>
    </li>
  );
}

function NextPage<E>({
  cursor,
  found,
  ...older
}: OlderCalls<E> & {
  readonly cursor: Cursor;
  readonly found: number;
}) {
  const { bindings } = older;
  const { Failure } = bindings;
  const [frozen, setFrozen] = useState<ToolCallPage>();
  const atom = frozen === undefined ? bindings.page(older.search, { cursor }) : notReading;
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const page = frozen ?? Option.getOrUndefined(AsyncResult.value(result));
  const failure = AsyncResult.isFailure(result) && (
    <li className="py-3">
      <Failure
        cause={result.cause}
        retry={retry}
        retrying={result.waiting}
        layout={page === undefined ? undefined : "compact"}
      />
    </li>
  );
  if (page !== undefined)
    return (
      <>
        <Rows people={bindings.people} page={page} opened={older.opened} narrow={older.narrow} />
        {failure}
        <Continuation
          page={page}
          found={found + page.items.length}
          refresh={result.waiting ? "waiting" : AsyncResult.isFailure(result) ? "failed" : "done"}
          freeze={(stopping) => {
            if (!stopping && !freshEnough(result, retry)) return false;
            setFrozen(page);
            return true;
          }}
          {...older}
        />
      </>
    );
  if (failure) return failure;
  return (
    <li role="status" aria-label="Loading more tool calls" className="flex flex-col">
      {[0, 1, 2].map((row) => (
        <span key={row} className="flex items-center gap-3 border-b px-3 py-3 last:border-0">
          <Skeleton className="size-8.5 rounded-[8px]" />
          <Skeleton className="h-3.5 w-48" />
        </span>
      ))}
    </li>
  );
}

function NoCalls<E>({
  bindings,
  search,
  onChange,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly search: ToolCallSearch;
  readonly onChange: ActivitySearchChange;
}) {
  const { people, connect } = bindings;
  const everyone = seesEveryone(people);
  if (searchedReference(search) !== undefined)
    return (
      <EmptyState title="No tool call has this reference">
        Check that the whole reference was pasted. Calls are kept for 30 days
        {everyone ? "." : ", and you can see only your own."}
      </EmptyState>
    );
  const range = search.range ?? defaultToolCallRange;
  if (search.q !== undefined || activeFilters(search).length > 0)
    return (
      <EmptyState
        title="No tool calls match"
        action={
          activeFilters(search).length > 0 && (
            <Button variant="outline" size="sm" onClick={() => onChange(noFilters)}>
              Clear filters
            </Button>
          )
        }
      >
        Try another search, or widen the filters and time range.
      </EmptyState>
    );
  return range === "30d" ? (
    <FirstVisit people={people} connect={connect} />
  ) : (
    <Suspense fallback={<div className="min-h-64" />}>
      <EmptyRange bindings={bindings} range={range} onWiden={() => onChange({ range: "30d" })} />
    </Suspense>
  );
}

function EmptyRange<E>({
  bindings,
  range,
  onWiden,
}: {
  readonly bindings: ActivityBindings<E>;
  readonly range: ToolCallRange;
  readonly onWiden: () => void;
}) {
  const result = useAtomValue(bindings.page(anyToolCallSearch, anyToolCallRequest));
  const any = Option.getOrUndefined(AsyncResult.value(result));
  if (any === undefined) return <div className="min-h-64" />;
  if (any.items.length === 0)
    return <FirstVisit people={bindings.people} connect={bindings.connect} />;
  return (
    <EmptyState
      title={`No tool calls in the ${rangeLabel(range).toLowerCase()}`}
      action={
        <Button variant="outline" size="sm" onClick={onWiden}>
          Show the last 30 days
        </Button>
      }
    >
      {seesEveryone(bindings.people)
        ? "Older calls are kept for 30 days."
        : "Your older calls are kept for 30 days."}
    </EmptyState>
  );
}

function FirstVisit({
  people,
  connect,
}: {
  readonly people: ActivityPeople;
  readonly connect: ReactNode;
}) {
  return (
    <EmptyState title="No tool calls yet" action={connect}>
      {people.kind === "organization" && people.everyone
        ? "When people or their agents call an app's tools through Executor, each call is listed here."
        : "When you or your agents call an app's tools through Executor, each call is listed here."}
    </EmptyState>
  );
}

function Pill({ tone, children }: { readonly tone: string; readonly children: ReactNode }) {
  return (
    <span
      className={`w-fit whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}
    >
      {children}
    </span>
  );
}

function Actor({ people, call }: { readonly people: ActivityPeople; readonly call: ToolCall }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {call.member === null || people.kind !== "organization" ? (
        <Avatar size="sm" aria-hidden>
          <AvatarFallback>
            <SourceMark source={call.source} className="size-[13px]" />
          </AvatarFallback>
        </Avatar>
      ) : (
        <people.MemberMark name={personName(call.member)} image={call.member.image} />
      )}
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium">
          {call.member === null ? sourceKinds[call.source.kind] : personName(call.member)}
        </span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <SourceMark source={call.source} className="size-3" />
          <span className="truncate">{sourceName(call.source)}</span>
        </span>
      </span>
    </span>
  );
}

function Accounts({ accounts }: { readonly accounts: ToolCall["accounts"] }) {
  if (accounts.length === 0) return <span className="text-xs text-muted-foreground">None</span>;
  return <span className="block truncate text-[13px]">{accounts.map(accountName).join(", ")}</span>;
}

function CallRow({
  people,
  call,
  app,
  open,
  onToggle,
  narrow,
}: {
  readonly people: ActivityPeople;
  readonly call: ToolCall;
  readonly app: App | undefined;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly narrow: (next: Partial<ToolCallSearch>) => void;
}) {
  const reason =
    call.status === "failed" || call.status === "denied" ? failureReason(call) : undefined;
  const detail = `${call.id}-detail`;
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={open ? detail : undefined}
        className={`grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-3 py-3 text-left outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-muted/40 ${callColumns}`}
      >
        <span className="flex min-w-0 items-center gap-3">
          <AppIcon app={app} name={appName(call)} />
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              <span
                className={`truncate text-[13px] font-medium ${call.tool === null ? "text-muted-foreground" : "font-mono"}`}
              >
                {toolName(call)}
              </span>
              {call.kind === "mutation" && (
                <span className="rounded border px-1 text-[10px] leading-4 text-muted-foreground">
                  write
                </span>
              )}
            </span>
            <span className="block text-xs text-muted-foreground min-[900px]:truncate">
              {appName(call)}
              {reason !== undefined && (
                <span className={call.status === "failed" ? "text-destructive" : undefined}>
                  {" "}
                  · {reason}
                </span>
              )}
            </span>
          </span>
        </span>
        <span className="max-[899px]:order-3 max-[899px]:col-span-2">
          <Actor people={people} call={call} />
        </span>
        <span className="min-w-0 max-[899px]:hidden">
          <Accounts accounts={call.accounts} />
        </span>
        <Pill tone={statuses[call.status].tone}>{statuses[call.status].label}</Pill>
        <span className="text-right text-xs text-muted-foreground max-[899px]:hidden">
          <span className="block">
            <LocalTime value={call.startedAt} options={shortMoment} />
          </span>
          <span className="block font-mono text-[11px]">{duration(call.durationMs)}</span>
        </span>
        <span className="order-4 col-span-2 truncate pl-8.5 text-xs text-muted-foreground min-[900px]:hidden">
          {call.accounts.length > 0 && `${call.accounts.map(accountName).join(", ")} · `}
          <LocalTime value={call.startedAt} options={shortMoment} />
        </span>
      </button>
      {open && <CallDetail id={detail} people={people} call={call} narrow={narrow} />}
    </li>
  );
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-3 py-1.5 text-[13px]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

function Narrow({
  children,
  onClick,
  alone = false,
}: {
  readonly children: string;
  readonly onClick: () => void;
  readonly alone?: boolean;
}) {
  return (
    <button
      type="button"
      className={`${alone ? "pt-px" : "mt-0.5"} flex w-fit items-start text-left text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground max-[740px]:-mb-2 max-[740px]:min-h-8`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Approval({
  approval,
  fromMcpClient,
}: {
  readonly approval: NonNullable<ToolCall["approval"]>;
  readonly fromMcpClient: boolean;
}) {
  const by = approval.decidedBy === null ? undefined : personName(approval.decidedBy);
  const at = approval.decidedAt ?? approval.expiresAt;
  switch (approval.decision) {
    case "pending":
      return (
        <>
          Waiting for an answer
          <span className="block text-xs text-muted-foreground">
            Expires <LocalTime value={approval.expiresAt} options={shortMoment} />
          </span>
          {fromMcpClient && (
            <span className="block text-xs text-muted-foreground">
              Answer it where the agent is working, or on the approval page it links to.
            </span>
          )}
        </>
      );
    case "approved":
    case "denied":
      return (
        <>
          {approval.decision === "approved" ? "Approved" : "Denied"}
          {by !== undefined && ` by ${by}`}
          <span className="block text-xs text-muted-foreground">
            <LocalTime value={at} options={shortMoment} />
          </span>
        </>
      );
    case "expired":
      return (
        <>
          No answer was recorded
          <span className="block text-xs text-muted-foreground">
            Expired <LocalTime value={approval.expiresAt} options={shortMoment} />
          </span>
        </>
      );
  }
}

const sourceLabels: Record<ToolCallSource, string> = {
  agent: "Agent",
  "api-key": "API key",
  dashboard: "Made from",
  schedule: "Schedule",
  webhook: "Webhook",
  workflow: "Workflow",
};

const returned = (call: ToolCall) =>
  (call.status === "failed" || call.status === "denied") &&
  call.errorType !== "Interrupted" &&
  call.errorType !== "Defect";

function CallDetail({
  id,
  people,
  call,
  narrow,
}: {
  readonly id: string;
  readonly people: ActivityPeople;
  readonly call: ToolCall;
  readonly narrow: (next: Partial<ToolCallSearch>) => void;
}) {
  const reason = failureReason(call);
  const member = call.member;
  const source = call.source;
  const run = call.run;
  return (
    <section id={id} aria-label={`Details of ${call.id}`} className="bg-muted/20 px-5 py-4">
      <dl className="grid gap-x-10 min-[900px]:grid-cols-2">
        {(member !== null || people.kind === "organization") && (
          <Field label="Called by">
            {member === null ? (
              call.app.name === null ? (
                "The app, on its own"
              ) : (
                `The ${call.app.name} app, on its own`
              )
            ) : (
              <>
                {personName(member)}
                {(!member.member || member.email !== personName(member)) && (
                  <span className="block text-xs text-muted-foreground">
                    {member.member ? member.email : "No longer a member"}
                  </span>
                )}
              </>
            )}
          </Field>
        )}
        <Field label={sourceLabels[source.kind]}>
          {source.kind === "dashboard" ? "The dashboard" : sourceName(source)}
          {source.id !== null && (source.kind === "agent" || source.kind === "api-key") && (
            <Narrow onClick={() => narrow({ agent: source.id ?? undefined })}>
              {source.kind === "agent" ? "Show this agent's calls" : "Show this key's calls"}
            </Narrow>
          )}
        </Field>
        {call.connection !== null && (
          <Field label="Connection">
            {call.connection.name ?? "Unnamed connection"}
            <Narrow onClick={() => narrow({ connection: call.connection?.id })}>
              Show this connection's calls
            </Narrow>
          </Field>
        )}
        <Field label="Tool">
          <span className={call.tool === null ? "text-muted-foreground" : "font-mono"}>
            {toolName(call)}
          </span>
          <span className="block text-xs text-muted-foreground">
            {appName(call)}
            {call.kind !== null && ` · ${kinds[call.kind].label}`}
          </span>
        </Field>
        {call.version !== null && (
          <Field label="Version">
            <span className="font-mono text-xs">{call.version}</span>
          </Field>
        )}
        <Field label={call.accounts.length > 1 ? "Accounts" : "Account"}>
          {call.accounts.length === 0 ? (
            <span className="text-muted-foreground">None</span>
          ) : (
            call.accounts.map((account, index) => (
              <span key={account.id ?? `personal-${index}`} className="block">
                {accountName(account)}
              </span>
            ))
          )}
        </Field>
        {call.approval !== null && (
          <Field label="Approval">
            <Approval
              approval={call.approval}
              fromMcpClient={
                call.source.kind === "agent" ||
                (call.source.kind === "api-key" && call.session !== null)
              }
            />
          </Field>
        )}
        {reason !== undefined && (
          <Field label={call.status === "denied" ? "Reason" : "Failure"}>
            <span className={call.status === "failed" ? "text-destructive" : undefined}>
              {reason}
            </span>
          </Field>
        )}
        <Field label="Reference">
          <span className="flex items-center gap-1">
            <span className="font-mono">{call.id}</span>
            <span className="max-[740px]:-my-3">
              <CopyButton code={call.id} label="Copy reference" inline text="" />
            </span>
          </span>
          {returned(call) && (
            <span className="block text-xs text-muted-foreground">
              Returned with the {call.status === "failed" ? "error" : "refusal"}, so{" "}
              {member === null ? "the caller" : personName(member)} can quote it.
            </span>
          )}
        </Field>
        <Field label="Started">
          <LocalTime value={call.startedAt} options={exactMoment} />
        </Field>
        <Field label="Duration">
          {call.durationMs === null ? "Not recorded" : duration(call.durationMs)}
        </Field>
        {call.session !== null && (
          <Field label="MCP session">
            <Narrow alone onClick={() => narrow({ session: call.session ?? undefined })}>
              Show this session's calls
            </Narrow>
          </Field>
        )}
        {run !== null && run.calls > 1 && (
          <Field label="Run">
            One of {run.calls} calls made by the same program.
            <Narrow onClick={() => narrow({ run: run.id })}>Show the run</Narrow>
          </Field>
        )}
      </dl>
    </section>
  );
}
