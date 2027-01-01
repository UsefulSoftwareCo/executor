import { useId, type ReactNode } from "react";
import {
  accountNeeds,
  hasDeclaredAccounts,
  type AccountId,
  type App,
  type ProviderId,
  isDeployed,
} from "@executor-js/sdk";
import type { AccountSummary } from "../../contracts/dashboard.ts";
import {
  connectionTargetKey,
  connectionTargetLabel,
  connectionEventsLabel,
  type ConnectionApp,
  type ConnectionEvents,
  type ConnectionTarget,
  type ConnectionTools,
} from "../../contracts/scoped-connections.ts";
import type { AppAccountLink, SharedAppLink } from "../../contracts/app-accounts.ts";
import { Checkbox } from "../components/checkbox.tsx";
import { Button } from "../components/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select.tsx";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { AppIcon } from "./common.tsx";
import type { ConnectionToolPickerProps } from "./scoped-connections.tsx";

export interface Choice {
  readonly target: ConnectionTarget;
  readonly description: string;
  readonly accounts: readonly AccountId[];
  readonly provider?: ProviderId;
}

export interface AppChoices {
  readonly app: App;
  readonly options: readonly Choice[];
  readonly needsAccount: boolean;
  readonly ownAccounts: boolean;
  readonly stateUnread?: boolean;
}

export function appChoices(
  app: App,
  links: readonly AppAccountLink[],
  sharedLinks: readonly SharedAppLink[],
  accounts: readonly AccountSummary[],
): AppChoices {
  const requirements = Object.values(app.requirements.accounts).filter(
    (requirement) => requirement.scope === "user",
  );
  const linked = new Set(links.flatMap((link) => (link.app === app.id ? [link.account] : [])));
  const appShared = sharedLinks.filter((link) => link.app === app.id);
  const shared = new Set(appShared.map((link) => link.requirement));
  const runsOnSharedAccounts =
    requirements.every((requirement) => requirement.cardinality === "many") &&
    shared.size > 0 &&
    Object.entries(app.requirements.accounts).every(
      ([slot, requirement]) =>
        requirement.scope === "user" || requirement.cardinality === "many" || shared.has(slot),
    );
  const onlyShared = new Set(
    runsOnSharedAccounts
      ? appShared.flatMap((link) => (linked.has(link.account) ? [] : [link.account]))
      : [],
  );
  const ownAccountOptions = accounts
    .filter(
      (account) =>
        !onlyShared.has(account.id) &&
        requirements.some((requirement) => requirement.provider === account.provider),
    )
    .toSorted((a, b) => Number(linked.has(b.id)) - Number(linked.has(a.id)))
    .map((account): Choice => ({
      target: { kind: "account", id: account.id, label: account.label || "Unnamed account" },
      description: linked.has(account.id) ? "Linked to this app" : "Links when saved",
      accounts: [account.id],
      provider: account.provider,
    }));
  const options: readonly Choice[] =
    requirements.length > 0 && runsOnSharedAccounts
      ? [
          ...ownAccountOptions,
          {
            target: { kind: "app" },
            description: "Linked for everyone",
            accounts: [],
          },
        ]
      : ownAccountOptions;
  const ownAccounts = accountNeeds(app).some(
    (need) => hasDeclaredAccounts(app) && need.scope === "user",
  );
  return { app, options, needsAccount: requirements.length > 0, ownAccounts };
}

export const declaredEventNames = (app: App | undefined): readonly string[] =>
  Object.keys(app?.requirements.events ?? {}).toSorted();

export const declaresEvents = (app: App | undefined) => declaredEventNames(app).length > 0;

export function initialSelection(choices: AppChoices): ConnectionApp {
  const own = choices.options.filter((choice) => choice.target.kind === "account");
  const [first, ...rest] = own.length === 0 ? choices.options : own;
  const only = rest.length === 0 ? first : undefined;
  return {
    id: choices.app.id,
    name: choices.app.name,
    targets: !choices.needsAccount ? [{ kind: "app" }] : only === undefined ? [] : [only.target],
    tools: { kind: "all" },
  };
}

export const accountOption = (choices: AppChoices, account: AccountId): Choice | undefined =>
  choices.options.find((choice) => choice.accounts.length === 1 && choice.accounts[0] === account);

export function selectionIssue(choices: AppChoices, selection: ConnectionApp): string | undefined {
  const available = new Set(choices.options.map((choice) => connectionTargetKey(choice.target)));
  if (!choices.needsAccount) {
    return selection.tools.kind === "selected" && selection.tools.names.length === 0
      ? "Choose at least one tool"
      : undefined;
  }
  if (selection.targets.length === 0)
    return available.size === 0 ? "Connect an account first" : "Choose how it runs";
  if (selection.targets.some((target) => !available.has(connectionTargetKey(target))))
    return "An account is no longer available";
  if (selection.tools.kind === "selected" && selection.tools.names.length === 0)
    return "Choose at least one tool";
  return undefined;
}

export function ConnectionAppRow({
  choices,
  selection,
  expanded,
  onExpandedChange,
  onChange,
  renderTools,
  renderConnectAccount,
}: {
  readonly choices: AppChoices;
  readonly selection: ConnectionApp | undefined;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly onChange: (selection: ConnectionApp | undefined) => void;
  readonly renderTools: (props: ConnectionToolPickerProps) => ReactNode;
  readonly renderConnectAccount?: (app: App) => ReactNode;
}) {
  const id = useId();
  const { app } = choices;
  const issue = selection === undefined ? undefined : selectionIssue(choices, selection);
  const only = choices.options.length === 1 ? choices.options[0] : undefined;
  const setTools = (tools: ConnectionTools) => {
    if (selection !== undefined) onChange({ ...selection, tools });
  };
  const setEvents = (events: ConnectionEvents) => {
    if (selection !== undefined) onChange({ ...selection, events });
  };
  return (
    <div className={selection === undefined ? "" : "bg-muted/20"}>
      <div className="flex min-h-13 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:flex-nowrap">
        <label
          htmlFor={id}
          className="flex min-w-0 flex-1 basis-56 cursor-pointer items-center gap-3"
        >
          <Checkbox
            id={id}
            checked={selection !== undefined}
            onCheckedChange={(checked) => {
              onChange(checked === true ? initialSelection(choices) : undefined);
              if (checked !== true) onExpandedChange(false);
            }}
          />
          <AppIcon app={app} />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium" title={app.name}>
              {app.name}
            </span>
            <span
              className={`block truncate text-xs ${
                issue === undefined ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400"
              }`}
            >
              {renderConnectAccount !== undefined &&
              choices.needsAccount &&
              choices.options.length === 0
                ? "No connected accounts"
                : (issue ??
                  (choices.ownAccounts
                    ? "Uses each member's own linked accounts"
                    : !choices.needsAccount
                      ? "No account needed"
                      : choices.options.length === 0
                        ? "No connected accounts"
                        : only !== undefined
                          ? connectionTargetLabel(only.target)
                          : `${choices.options.length} ways to run`))}
            </span>
          </span>
        </label>
        {choices.ownAccounts && app.accounts?.url != null && (
          <a
            href={app.accounts.url}
            className="shrink-0 text-xs text-muted-foreground underline underline-offset-2"
          >
            Accounts
          </a>
        )}
        {renderConnectAccount !== undefined &&
          choices.needsAccount &&
          choices.options.length === 0 && (
            <span className="shrink-0">{renderConnectAccount(app)}</span>
          )}
        {selection !== undefined && (
          <div className="flex w-full min-w-0 items-center gap-2 pl-7 sm:w-auto sm:pl-0">
            {choices.needsAccount && (
              <AccountsPicker
                choices={choices}
                selection={selection}
                onChange={(targets) => onChange({ ...selection, targets })}
              />
            )}
            <Select
              value={selection.tools.kind}
              onValueChange={(value) => {
                if (value === "all") setTools({ kind: "all" });
                if (value === "readOnly") setTools({ kind: "readOnly" });
                if (value === "selected") {
                  setTools({ kind: "selected", names: [] });
                  onExpandedChange(true);
                }
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={`Tools for ${app.name}`}
                className="min-w-0 flex-1 text-xs sm:w-36 sm:flex-none"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All tools</SelectItem>
                <SelectItem value="readOnly">Read-only tools</SelectItem>
                <SelectItem value="selected">Specific tools</SelectItem>
              </SelectContent>
            </Select>
            {declaresEvents(app) && (
              <EventsPicker
                appName={app.name}
                names={declaredEventNames(app)}
                events={selection.events}
                onChange={setEvents}
              />
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={
                selection.tools.kind === "selected" ? "" : "hidden sm:invisible sm:inline-flex"
              }
              aria-label={expanded ? `Hide tools for ${app.name}` : `Show tools for ${app.name}`}
              aria-expanded={expanded}
              onClick={() => onExpandedChange(!expanded)}
            >
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                size={15}
                className={expanded ? "rotate-180" : ""}
              />
            </Button>
          </div>
        )}
      </div>
      {selection !== undefined && selection.tools.kind === "selected" && !expanded && (
        <button
          type="button"
          onClick={() => onExpandedChange(true)}
          className="-mt-1 mb-2 ml-[72px] text-xs text-muted-foreground hover:text-foreground"
        >
          {selection.tools.names.length.toLocaleString("en-US")} selected · Edit
        </button>
      )}
      {selection !== undefined && selection.tools.kind === "selected" && expanded && (
        <div className="mx-4 mb-3 overflow-hidden rounded-md border bg-background sm:ml-[72px]">
          {!isDeployed(app) ? (
            <p className="px-4 py-6 text-xs text-muted-foreground">
              {choices.stateUnread === true
                ? "This app’s tools can’t be read right now. Try again in a moment."
                : "Deploy this app to choose individual tools."}
            </p>
          ) : (
            renderTools({
              app,
              names: selection.tools.names,
              onChange: (names) => setTools({ kind: "selected", names }),
            })
          )}
        </div>
      )}
    </div>
  );
}

function EventsPicker({
  appName,
  names,
  events,
  onChange,
}: {
  readonly appName: string;
  readonly names: readonly string[];
  readonly events: ConnectionEvents | undefined;
  readonly onChange: (events: ConnectionEvents) => void;
}) {
  const all = events === undefined || events.kind === "all";
  const selected = new Set(all ? names : events.names);
  const toggle = (name: string, checked: boolean) =>
    onChange({
      kind: "selected",
      names: checked
        ? [...selected, name].toSorted()
        : [...selected].filter((item) => item !== name),
    });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Events for ${appName}`}
          className="min-w-0 flex-1 justify-between text-xs font-normal sm:w-32 sm:flex-none"
        >
          <span className="truncate">{connectionEventsLabel(events)}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} size={14} className="shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-1.5" align="end">
        <h3 className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">Events</h3>
        <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/60">
          <Checkbox
            checked={all}
            onCheckedChange={(checked) =>
              onChange(checked === true ? { kind: "all" } : { kind: "selected", names: [...names] })
            }
          />
          <span className="min-w-0">
            <span className="block truncate text-[13px]">All events</span>
            <span className="block truncate text-[11px] text-muted-foreground">
              Including events the app adds later
            </span>
          </span>
        </label>
        <div className="my-1 border-t" />
        {names.map((name) => (
          <label
            key={name}
            className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/60"
          >
            <Checkbox
              checked={selected.has(name)}
              disabled={all}
              onCheckedChange={(checked) => toggle(name, checked === true)}
            />
            <span className="truncate font-mono text-[12px]">{name}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function AccountsPicker({
  choices,
  selection,
  onChange,
}: {
  readonly choices: AppChoices;
  readonly selection: ConnectionApp;
  readonly onChange: (targets: readonly ConnectionTarget[]) => void;
}) {
  const selected = new Set(selection.targets.map(connectionTargetKey));
  const only = choices.options.length === 1 ? choices.options[0] : undefined;
  if (only !== undefined && selected.has(connectionTargetKey(only.target))) return null;
  const label =
    selection.targets.length === 0
      ? "Runs as…"
      : selection.targets.length === 1 && selection.targets[0] !== undefined
        ? connectionTargetLabel(selection.targets[0])
        : `${selection.targets.length} accounts`;
  const toggle = (target: ConnectionTarget, checked: boolean) => {
    const key = connectionTargetKey(target);
    onChange(
      checked
        ? [...selection.targets, target]
        : selection.targets.filter((item) => connectionTargetKey(item) !== key),
    );
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={choices.options.length === 0}
          className={`min-w-0 flex-1 justify-between text-xs font-normal sm:w-40 sm:flex-none ${
            selection.targets.length === 0 ? "text-amber-600 dark:text-amber-400" : ""
          }`}
        >
          <span className="truncate">{choices.options.length === 0 ? "No accounts" : label}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} size={14} className="shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-1.5" align="end">
        <h3 className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">Runs as</h3>
        {choices.options.map((choice) => {
          const key = connectionTargetKey(choice.target);
          return (
            <label
              key={key}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/60"
            >
              <Checkbox
                checked={selected.has(key)}
                onCheckedChange={(checked) => toggle(choice.target, checked === true)}
              />
              <span className="min-w-0">
                <span className="block truncate text-[13px]">
                  {connectionTargetLabel(choice.target)}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {choice.description}
                </span>
              </span>
            </label>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
