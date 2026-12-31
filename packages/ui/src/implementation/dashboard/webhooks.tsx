import {
  WebhookSourceConfig,
  type AccountId,
  type ConfigureWebhookSource,
  type WebhookSource,
  type WebhookSourceSummary,
  type WebhookSubscription,
  type WebhookId,
} from "@executor-js/sdk";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { Exit, Schema, Option } from "effect";
import { useState, type ComponentType, type ReactNode } from "react";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import { QueryView, useQuery } from "./context.tsx";
import { titledSources } from "./webhook-titles.ts";
import { savedDeliveryLines, shownCounts, type SavedDeliveryCounts } from "./saved-deliveries.ts";
import { Button } from "../components/button.tsx";
import { Textarea } from "../components/textarea.tsx";
import { useSettled, useSettling } from "../hooks/settle.ts";
import { CopyButton } from "./code.tsx";
import { EmptyState } from "./empty-state.tsx";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "../lib/utils.ts";

type Totals = SavedDeliveryCounts & { readonly subscription: WebhookId };
export type DeliveryQuery = Query<readonly Totals[], unknown>;
const noCounts = Atom.make(AsyncResult.success<readonly Totals[]>([]));
type SourceUpdate<E> = Atom.AtomResultFn<typeof ConfigureWebhookSource.Type, WebhookSource, E>;

export function AppWebhooks<E>({
  query,
  sources,
  accountsLink,
  retry,
  Failure,
  setupLink,
  savedDeliveries,
  children,
}: {
  readonly query: Query<readonly WebhookSubscription[], E>;
  readonly accountsLink?: ReactNode;
  readonly sources: Query<readonly WebhookSourceSummary[], E>;
  readonly retry: (id: WebhookId) => Atom.AtomResultFn<void, WebhookSubscription, E>;
  readonly Failure: ComponentType<FailureProps<E>>;
  readonly setupLink: (subscription: WebhookSubscription) => ReactNode;
  readonly savedDeliveries?: DeliveryQuery | undefined;
  readonly children?: ReactNode;
}) {
  const accounts = useQuery(sources);
  const counts = useQuery(savedDeliveries ?? noCounts);
  const unavailable = AsyncResult.isFailure(counts.result);
  const byId = new Map(
    Option.getOrElse(counts.data, () => []).map((row) => [row.subscription, row]),
  );
  const byAccount = new Map(
    Option.getOrElse(accounts.data, () => []).map((row) => [row.account, row]),
  );
  return (
    <div className="space-y-4 p-7 max-[740px]:p-4">
      <QueryView
        query={query}
        Failure={Failure}
        pending={<p className="text-sm text-muted-foreground">Loading webhooks…</p>}
      >
        {(rows) => {
          if (!rows.length && (Option.isNone(accounts.data) || (!accountsLink && !byAccount.size)))
            return <EmptyState title="No webhook subscriptions" />;
          if (!rows.length)
            return byAccount.size === 0 ? (
              <EmptyState title="No webhook subscriptions" action={accountsLink}>
                To receive events, link the account this app uses for webhooks.
              </EmptyState>
            ) : (
              <EmptyState size="compact" title="No webhook subscriptions" />
            );
          const review = new Set(
            rows
              .filter((row) => {
                const saved = shownCounts(row.status, byId.get(row.id));
                return (
                  row.failure ||
                  row.status === "setup-required" ||
                  row.status === "disabled" ||
                  (saved && (saved.expired || saved.failed || saved.unclear))
                );
              })
              .map((row) => row.id),
          );
          return (
            <>
              {unavailable && (
                <div role="alert" className="flex items-center justify-between gap-3 text-[13px]">
                  <p>Couldn’t load saved GitHub deliveries. Delivery problems may be hidden.</p>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={counts.result.waiting}
                    onClick={counts.refresh}
                  >
                    Try again
                  </Button>
                </div>
              )}
              {rows.length > 1 && (
                <p className="text-sm text-muted-foreground" role="status">
                  {rows.length} webhooks
                  {review.size > 0 && (
                    <span className="font-medium text-destructive"> · {review.size} to review</span>
                  )}
                </p>
              )}
              <ul aria-label="Webhooks" className="divide-y rounded-lg border">
                {rows
                  .toSorted((a, b) => Number(review.has(b.id)) - Number(review.has(a.id)))
                  .map((row) => (
                    <WebhookRow
                      key={row.id}
                      hook={row}
                      checked={AsyncResult.isSuccess(counts.result)}
                      source={byAccount.get(row.sourceAccount)}
                      loading={AsyncResult.isInitial(accounts.result)}
                      retry={retry(row.id)}
                      Failure={Failure}
                      setupLink={setupLink}
                      saved={shownCounts(row.status, byId.get(row.id))}
                    />
                  ))}
              </ul>
            </>
          );
        }}
      </QueryView>
      {children}
    </div>
  );
}

function WebhookRow<E>({
  hook,
  checked,
  source,
  loading,
  retry,
  Failure,
  setupLink,
  saved,
}: {
  readonly hook: WebhookSubscription;
  readonly source: WebhookSourceSummary | undefined;
  readonly checked: boolean;
  readonly loading: boolean;
  readonly retry: Atom.AtomResultFn<void, WebhookSubscription, E>;
  readonly Failure: ComponentType<FailureProps<E>>;
  readonly setupLink: (subscription: WebhookSubscription) => ReactNode;
  readonly saved: SavedDeliveryCounts | undefined;
}) {
  const run = useAtomSet(retry),
    result = useAtomValue(retry);
  useSettling(result.waiting);
  const provider = source?.providerName?.trim();
  const account = source?.label.trim();
  const manual = hook.status === "setup-required" || hook.status === "disabled";
  const lines = saved && savedDeliveryLines(saved);
  const hasProblems = Boolean(lines?.problems.length);
  const sender =
    provider && account && account !== provider
      ? `${provider} · ${account}`
      : provider || (account && `Account · ${account}`);
  const active = hook.status === "active";
  const label =
    hook.failure !== null
      ? hook.failure === "register"
        ? "Registration failed."
        : "Removal failed."
      : active && hasProblems
        ? "Delivery problems"
        : active && saved?.waiting
          ? "Waiting"
          : hook.status.replaceAll("-", " ");
  const title = sender ? `${hook.name} · ${sender}` : hook.name;
  return (
    <li className="min-w-0 px-4 pt-4 pb-3 max-[740px]:pb-2">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <div
          className={cn(
            "flex min-w-0 items-start justify-between gap-2 max-[740px]:col-span-full",
            !manual && !hook.failure && "col-span-full",
          )}
        >
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h2 className="text-sm font-medium wrap-anywhere">{hook.name}</h2>
            <span className="text-[13px] wrap-anywhere text-muted-foreground">
              {provider && account && provider !== account ? (
                <>
                  {provider} · <span className="break-all">{account}</span>
                </>
              ) : (
                sender ||
                (loading ? "Loading source…" : source ? "Unnamed account" : "Source unavailable")
              )}
            </span>
          </div>
          <span
            role={hook.failure ? "alert" : undefined}
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium first-letter:uppercase",
              hook.failure || hasProblems
                ? "bg-destructive/10 text-destructive"
                : manual || saved?.waiting
                  ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                  : active && checked
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                    : "bg-muted text-muted-foreground",
            )}
          >
            {label}
          </span>
        </div>
        <div className="col-span-full row-start-2 flex min-w-0 items-center gap-2 max-[740px]:-mr-2">
          <div className="relative min-w-0 flex-1 font-mono text-xs text-muted-foreground">
            <input
              readOnly
              aria-label={`Callback URL for ${title}`}
              value={hook.callbackUrl}
              onFocus={(event) => event.currentTarget.select()}
              className="peer block h-7 w-full bg-transparent text-transparent focus:text-foreground"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 flex items-center peer-focus:hidden"
            >
              <span className="truncate">{hook.callbackUrl.slice(0, -8)}</span>
              <span className="shrink-0">{hook.callbackUrl.slice(-8)}</span>
            </span>
          </div>
          <CopyButton
            code={hook.callbackUrl}
            inline
            label={`Copy callback URL for ${title}`}
            size="icon-sm"
            text=""
          />
        </div>
        {(manual || hook.failure) && (
          <div className="col-start-2 row-start-1 flex flex-wrap items-center gap-2 max-[740px]:col-span-full max-[740px]:row-start-3 max-[740px]:pb-2">
            {hook.status === "disabled" && (
              <span className="text-xs text-muted-foreground">
                Remove at the service, then confirm.
              </span>
            )}
            {manual && setupLink(hook)}
            {hook.failure && (
              <Button
                size="sm"
                variant="outline"
                disabled={AsyncResult.isWaiting(result)}
                onClick={() => run()}
              >
                Retry webhook
              </Button>
            )}
          </div>
        )}
      </div>
      {AsyncResult.isFailure(result) && <Failure cause={result.cause} />}
      {lines && <SavedDeliveries {...lines} />}
    </li>
  );
}

function SavedDeliveries({
  waiting,
  handled,
  problems,
  note,
}: ReturnType<typeof savedDeliveryLines>) {
  if (!waiting && !handled && !problems.length) return null;
  return (
    <div className="mt-2 border-t pt-4 text-[13px]">
      {problems.length > 0 && (
        <>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Saved GitHub deliveries</h3>
            <span className="text-xs text-muted-foreground">Last 7 days</span>
          </div>
          <ul className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-3 py-2 min-[900px]:grid-cols-[auto_11rem_minmax(0,1fr)]">
            {problems.map(({ count, label, action }) => (
              <li key={label} className="col-span-full grid grid-cols-subgrid">
                <span className="text-right font-semibold text-destructive tabular-nums">
                  {count.toLocaleString()}
                </span>
                <span className="font-medium">{label}</span>
                <span className="text-pretty text-muted-foreground max-[899px]:col-start-2">
                  {action}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-pretty leading-5">
            {note}{" "}
            <a
              className="whitespace-nowrap underline underline-offset-2 hover:text-muted-foreground"
              href="https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks"
              target="_blank"
              rel="noopener noreferrer"
            >
              How to redeliver
            </a>
          </p>
        </>
      )}
      {(waiting || handled) && (
        <div
          className={cn(
            "grid gap-y-1 text-[13px] text-pretty text-muted-foreground",
            problems.length > 0 && "mt-3 border-t pt-3",
          )}
        >
          {waiting && (
            <span>
              <strong className="font-medium text-foreground">{waiting}</strong>. Retrying
              automatically.
            </span>
          )}
          {handled && (
            <span>
              <strong className="font-medium text-foreground">{handled}</strong>{" "}
              {problems.length > 0
                ? "in the last 7 days."
                : "in the last 7 days because the app was busy."}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function WebhookSourceConfigurations<E>({
  query,
  configure,
  Failure,
}: {
  readonly query: Query<readonly WebhookSourceSummary[], E>;
  readonly configure: (account: AccountId) => SourceUpdate<E>;
  readonly Failure: ComponentType<FailureProps<E>>;
}) {
  return (
    <QueryView query={query} Failure={Failure} pending={null}>
      {(sources) =>
        sources.length > 0 && (
          <div className="divide-y rounded-lg border">
            {titledSources(sources).map(({ source, title }) => (
              <WebhookConfiguration
                key={source.account}
                source={source}
                title={title}
                update={configure(source.account)}
                Failure={Failure}
              />
            ))}
          </div>
        )
      }
    </QueryView>
  );
}
function WebhookConfiguration<E>({
  source,
  title,
  update,
  Failure,
}: {
  readonly source: WebhookSourceSummary;
  readonly title: string;
  readonly update: SourceUpdate<E>;
  readonly Failure: ComponentType<FailureProps<E>>;
}) {
  const [config, setConfig] = useState(() => JSON.stringify(source.config, null, 2));
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(() => source.failure === "configuration");
  const save = useSettled(useAtomSet(update, { mode: "promiseExit" })),
    result = useAtomValue(update);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group px-4"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2 text-[13px] wrap-anywhere text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={16}
          aria-hidden
          className="shrink-0 group-open:rotate-180"
        />
      </summary>
      <form
        className="max-w-xl space-y-3 pb-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const value = Schema.decodeUnknownExit(Schema.fromJsonString(WebhookSourceConfig))(
            config,
          );
          setInvalid(Exit.isFailure(value));
          if (Exit.isFailure(value)) return;
          await save({ config: value.value });
        }}
      >
        <Textarea
          aria-label={title}
          className="min-h-32 font-mono text-xs"
          value={config}
          onChange={(event) => setConfig(event.target.value)}
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          Enter a JSON object with one configuration per webhook name.
        </p>
        {invalid && (
          <p role="alert" className="text-sm text-destructive">
            Enter a JSON object.
          </p>
        )}
        {AsyncResult.isFailure(result) && <Failure cause={result.cause} />}
        <Button size="sm" variant="outline" disabled={AsyncResult.isWaiting(result)}>
          Save webhook configuration
        </Button>
      </form>
    </details>
  );
}
