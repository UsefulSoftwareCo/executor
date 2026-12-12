import { useAtomMount, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  BrowserIcon,
  RefreshIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@executor-js/ui/components/button";
import { Card } from "@executor-js/ui/components/card";
import { Skeleton } from "@executor-js/ui/components/skeleton";
import { useCatalogInstall } from "@executor-js/ui/dashboard/catalog";
import { Code, CopyButton } from "@executor-js/ui/dashboard/code";
import { PageFrame, PageHeader } from "@executor-js/ui/dashboard/page";
import { Exit, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useRef, useState } from "react";
import { dashboardAtoms } from "../../contracts/dashboard-bindings.ts";
import { useOrganizationRoute } from "../components/organization.tsx";
import { useResourceOrigins } from "../resource-origin.ts";

const BROWSER_CATALOG_PACKAGE = "executor-browser";

const BrowserAccessSchema = Schema.Struct({
  cdpMode: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.String),
  fullAccess: Schema.optionalKey(Schema.String),
  sessionActive: Schema.optionalKey(Schema.Boolean),
  advanced: Schema.optionalKey(Schema.Boolean),
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  allowedHosts: Schema.optionalKey(Schema.Array(Schema.String)),
});

const BrowserSessionItemSchema = Schema.Struct({
  sessionId: Schema.String,
  connection: Schema.String,
  address: Schema.String,
  browser: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  lastSeenAt: Schema.Number,
  pending: Schema.Number,
  inflight: Schema.Number,
  client: Schema.optionalKey(
    Schema.Struct({
      instanceId: Schema.optionalKey(Schema.String),
    }),
  ),
  capabilities: Schema.optionalKey(
    Schema.Struct({
      access: Schema.optionalKey(BrowserAccessSchema),
    }),
  ),
});

const BrowserSessionsResponseSchema = Schema.Struct({
  sessions: Schema.Array(BrowserSessionItemSchema),
  now: Schema.optionalKey(Schema.Number),
});

type BrowserSessionItem = typeof BrowserSessionItemSchema.Type;
type BrowserAccess = typeof BrowserAccessSchema.Type;

function timedAccessActive(access: BrowserAccess | undefined, now: number): boolean {
  return access?.expiresAt == null || access.expiresAt > now;
}

function cdpBadgeLabel(access: BrowserAccess | undefined, now: number): string {
  if (access?.cdpMode === "always") return "DevTools always on";
  if (access?.cdpMode === "session") {
    return timedAccessActive(access, now) && (access.sessionActive || access.advanced)
      ? "DevTools active"
      : "DevTools off";
  }
  if (access?.advanced) return "DevTools on";
  return "DevTools off";
}

function tabScopeLabel(access: BrowserAccess | undefined, now: number): string {
  if (access?.mode === "full") {
    return access.fullAccess === "always" ||
      (access.sessionActive && timedAccessActive(access, now))
      ? "All tabs"
      : "All tabs paused";
  }
  const hosts = access?.allowedHosts ?? [];
  if (hosts.length > 0) return `Group (${hosts.length} ${hosts.length === 1 ? "site" : "sites"})`;
  return "Executor group";
}

function relativeAge(lastSeenAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - lastSeenAt) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}

function browserPrompt(connection: string): string {
  return `Use the Executor Browser app (connection "${connection}") to list my open Executor tabs and summarize the active page.`;
}

export function BrowsersPage({
  disabledMessage = "The browser channel is unavailable on this server.",
}: {
  readonly disabledMessage?: string;
}) {
  const { organization, slug } = useOrganizationRoute();
  const navigate = useNavigate();
  const resourceOrigins = useResourceOrigins();
  const atoms = dashboardAtoms(organization);
  useAtomMount(atoms.inventory);
  useAtomMount(atoms.catalog);
  const inventoryResult = useAtomValue(atoms.inventory);
  const catalogResult = useAtomValue(atoms.catalog);
  const refreshInventory = useAtomRefresh(atoms.inventory);
  const installFromCatalog = useCatalogInstall(atoms.install);

  const inventory = Option.getOrUndefined(AsyncResult.value(inventoryResult));
  const catalog = Option.getOrUndefined(AsyncResult.value(catalogResult));
  const installedApp = inventory?.apps.find(
    (app) => app.copiedFrom?.name === BROWSER_CATALOG_PACKAGE,
  );

  const browserEntry = catalog?.apps.find((entry) => entry.package === BROWSER_CATALOG_PACKAGE);

  const [state, setState] = useState<{
    readonly slug: string | null;
    readonly sessions: readonly BrowserSessionItem[];
    readonly error: string | null;
    readonly disabled: boolean;
    readonly now: number;
  }>(() => ({ slug: null, sessions: [], error: null, disabled: false, now: Date.now() }));
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [disconnectNotice, setDisconnectNotice] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const previousSessionCountRef = useRef<{ slug: string | null; count: number }>({
    slug: null,
    count: 0,
  });

  const loading = state.slug !== slug;
  const sessions = loading ? [] : state.sessions;
  const error = loading ? null : state.error;
  const disabled = !loading && state.disabled;
  const now = state.now;
  const apiOrigin =
    resourceOrigins.api[0] || (typeof window === "undefined" ? "" : window.location.origin);
  const mcpUrl = apiOrigin ? `${apiOrigin}/api/browser-bridge/mcp` : "/api/browser-bridge/mcp";

  const loadSessions = useCallback(async (): Promise<readonly BrowserSessionItem[] | null> => {
    const seq = ++requestSeqRef.current;
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;

    type LoadOutcome =
      | {
          readonly ok: true;
          readonly sessions: readonly BrowserSessionItem[];
          readonly now?: number | undefined;
        }
      | {
          readonly ok: false;
          readonly clearRows: boolean;
          readonly disabled?: boolean;
          readonly error: string;
        };

    let outcome: LoadOutcome;
    try {
      const response = await fetch(`/browsers/sessions?organization=${encodeURIComponent(slug)}`, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (response.status === 404) {
        outcome = {
          ok: false,
          clearRows: true,
          disabled: true,
          error: disabledMessage,
        };
      } else if (response.status === 401) {
        outcome = {
          ok: false,
          clearRows: true,
          error: "Sign in to view connected browsers for this organization.",
        };
      } else if (response.status === 403) {
        outcome = {
          ok: false,
          clearRows: true,
          error: "You do not have access to this organization's connected browsers.",
        };
      } else if (!response.ok) {
        outcome = {
          ok: false,
          clearRows: false,
          error: `Could not load connected browsers (HTTP ${response.status}).`,
        };
      } else {
        const parsed = Schema.decodeUnknownOption(BrowserSessionsResponseSchema)(
          await response.json(),
        );
        outcome = Option.isSome(parsed)
          ? { ok: true, sessions: parsed.value.sessions, now: parsed.value.now }
          : {
              ok: false,
              clearRows: false,
              error: "Received an unexpected browser session list from the server.",
            };
      }
    } catch (caught) {
      if (controller.signal.aborted) return null;
      outcome = {
        ok: false,
        clearRows: false,
        error: caught instanceof Error ? caught.message : "Could not load connected browsers.",
      };
    }

    if (!mountedRef.current || requestSeqRef.current !== seq) return null;
    const loadedAt = Date.now();
    if (outcome.ok) {
      setState({
        slug,
        sessions: outcome.sessions,
        error: null,
        disabled: false,
        now: outcome.now ?? loadedAt,
      });
      return outcome.sessions;
    }
    const failedOutcome = outcome;
    setState((previous) => ({
      slug,
      sessions: failedOutcome.clearRows || previous.slug !== slug ? [] : previous.sessions,
      error: failedOutcome.error,
      disabled: failedOutcome.disabled === true,
      now: loadedAt,
    }));
    return null;
  }, [disabledMessage, slug]);

  useEffect(() => {
    mountedRef.current = true;
    const initial = window.setTimeout(() => {
      void loadSessions();
    }, 0);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadSessions();
      }
    }, 10_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void loadSessions();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(initial);
      activeControllerRef.current?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadSessions]);

  useEffect(() => {
    if (loading) return;
    const prev = previousSessionCountRef.current;
    const nextCount = sessions.length;
    previousSessionCountRef.current = { slug, count: nextCount };
    if ((prev.slug !== slug || prev.count === 0) && nextCount > 0 && !installedApp) {
      refreshInventory();
      const followUp = window.setTimeout(() => {
        refreshInventory();
      }, 4_000);
      return () => window.clearTimeout(followUp);
    }
    return undefined;
  }, [installedApp, loading, refreshInventory, sessions.length, slug]);

  const handleInstallApp = async () => {
    if (!browserEntry || installing) return;
    setInstalling(true);
    setInstallError(null);
    try {
      const exit = await installFromCatalog(browserEntry, {
        entry: browserEntry.id,
        name: browserEntry.name,
      });
      if (Exit.isSuccess(exit)) {
        await navigate({
          to: "/org/$organizationSlug/apps/$appId",
          params: { organizationSlug: slug, appId: exit.value.id },
        });
        return;
      }
      refreshInventory();
      setInstallError("Could not add Executor Browser to Apps. Try from Add app.");
    } finally {
      if (mountedRef.current) setInstalling(false);
    }
  };

  const handleDisconnect = async (session: BrowserSessionItem) => {
    if (disconnectingId !== null) return;
    setDisconnectingId(session.sessionId);
    setDisconnectNotice(null);
    requestSeqRef.current += 1;
    activeControllerRef.current?.abort();
    try {
      const response = await fetch(
        `/browsers/sessions/${encodeURIComponent(session.sessionId)}?organization=${encodeURIComponent(slug)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { accept: "application/json" },
        },
      );
      if (response.ok) {
        requestSeqRef.current += 1;
        activeControllerRef.current?.abort();
        setState((previous) => ({
          ...previous,
          sessions: previous.sessions.filter((item) => item.sessionId !== session.sessionId),
        }));
        setDisconnectNotice(
          `Disconnected ${session.connection}. Reconnect from the Executor Browser side panel.`,
        );
      } else if (response.status === 404) {
        const refreshed = await loadSessions();
        const replacement = refreshed?.find(
          (item) =>
            item.connection === session.connection ||
            (session.client?.instanceId !== undefined &&
              item.client?.instanceId === session.client.instanceId),
        );
        if (replacement) {
          setState((previous) => ({
            ...previous,
            error: `${session.connection} reconnected with a new session. Click Disconnect again to stop it.`,
          }));
        } else {
          setDisconnectNotice(`${session.connection} was already disconnected.`);
        }
      } else {
        setState((previous) => ({
          ...previous,
          error: `Could not disconnect browser (HTTP ${response.status}).`,
        }));
      }
    } catch (caught) {
      setState((previous) => ({
        ...previous,
        error: caught instanceof Error ? caught.message : "Could not disconnect browser.",
      }));
    } finally {
      if (mountedRef.current) setDisconnectingId(null);
    }
  };

  const primaryConnection = sessions[0]?.connection ?? "chrome-linux";

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "executor-browser": {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: "Bearer <YOUR_API_KEY_OR_OAUTH_TOKEN>",
            "X-Executor-Organization": slug,
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <PageFrame>
      <PageHeader
        title="Browsers"
        {...(loading ? {} : { count: sessions.length })}
        description="Your Chrome browsers connected to this organization."
      >
        {!disabled &&
          (installedApp ? (
            <Button asChild variant="outline" size="sm">
              <Link
                to="/org/$organizationSlug/apps/$appId"
                params={{ organizationSlug: slug, appId: installedApp.id }}
              >
                Open app
                <HugeiconsIcon icon={ArrowUpRight01Icon} strokeWidth={2} size={14} aria-hidden />
              </Link>
            </Button>
          ) : browserEntry ? (
            <Button
              type="button"
              size="sm"
              disabled={installing}
              onClick={() => void handleInstallApp()}
            >
              <HugeiconsIcon icon={Add01Icon} strokeWidth={2} size={14} aria-hidden />
              {installing ? "Adding…" : "Add to Apps"}
            </Button>
          ) : null)}
        {!disabled && (
          <Button asChild variant="ghost" size="sm">
            <a
              href="https://github.com/tzarebczan/executor-browser/releases/latest"
              target="_blank"
              rel="noreferrer"
            >
              Install extension
              <HugeiconsIcon icon={ArrowUpRight01Icon} strokeWidth={2} size={14} aria-hidden />
            </a>
          </Button>
        )}
        {!disabled && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setDisconnectNotice(null);
              refreshInventory();
              void loadSessions();
            }}
          >
            <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} size={14} aria-hidden />
            Refresh
          </Button>
        )}
      </PageHeader>

      {(error || (!installedApp && installError)) && (
        <p role="alert" className="mb-4 text-[13px] text-destructive">
          {(!installedApp && installError) || error}
        </p>
      )}

      {disconnectNotice && !error && !(!installedApp && installError) && (
        <p role="status" className="mb-4 text-[13px] text-muted-foreground">
          {disconnectNotice}
        </p>
      )}

      {!disabled && !loading && sessions.length > 0 && (
        <p className="mb-4 text-[13px] text-muted-foreground">
          Browser connected.{" "}
          {installedApp ? (
            <>
              <Link
                to="/org/$organizationSlug/apps/$appId"
                params={{ organizationSlug: slug, appId: installedApp.id }}
                search={{ view: "accounts" }}
                className="text-foreground underline underline-offset-4 hover:text-foreground/80"
              >
                Check the app's account setup
              </Link>{" "}
              before asking your agent to use it.
            </>
          ) : (
            "Add Executor Browser to Apps and connect its account to make it available to your agent."
          )}
        </p>
      )}

      {loading ? (
        <Card className="flex flex-col gap-3 p-4" aria-busy="true">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-5 w-36" />
            <Skeleton className="h-5 w-44" />
          </div>
          <Skeleton className="h-4 w-56" />
        </Card>
      ) : disabled ? null : sessions.length === 0 ? (
        <Card className="p-6">
          <div className="mx-auto flex w-full max-w-md flex-col items-center py-6 text-center">
            <div className="mb-3 flex size-10 items-center justify-center text-muted-foreground">
              <HugeiconsIcon icon={BrowserIcon} strokeWidth={1.8} size={24} aria-hidden />
            </div>
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              No browsers connected
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Connect Chrome using the Executor Browser extension.
            </p>
            <ol className="mt-5 w-full list-decimal space-y-3 pl-5 text-left text-xs leading-5 text-muted-foreground">
              <li>
                <a
                  href="https://github.com/tzarebczan/executor-browser/releases/latest"
                  target="_blank"
                  rel="noreferrer"
                  className="text-foreground underline underline-offset-4 hover:text-foreground/80"
                >
                  Install the Executor Browser extension
                </a>{" "}
                in Chrome, then open its side panel.
              </li>
              <li>
                <span>Enter your server URL:</span>
                <div className="mt-1.5 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background py-1 pr-1 pl-3">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                    {apiOrigin || "this server URL"}
                  </code>
                  {apiOrigin && (
                    <CopyButton
                      code={apiOrigin}
                      label="Copy server URL"
                      text=""
                      size="icon-xs"
                      inline
                    />
                  )}
                </div>
              </li>
              <li>
                Click <strong className="font-medium text-foreground">Sign in with Executor</strong>
                . Prefer a token?{" "}
                <Link
                  to="/account/tokens"
                  search={{ organization: slug }}
                  className="text-foreground underline underline-offset-4 hover:text-foreground/80"
                >
                  Create an API key
                </Link>{" "}
                pinned to this org instead.
              </li>
            </ol>
          </div>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {sessions.map((session) => {
            const fresh = session.inflight > 0 || now - session.lastSeenAt < 45_000;
            const access = session.capabilities?.access;
            const busy = session.inflight > 0 || session.pending > 0;
            const browserName = session.browser || "Chrome";
            const showCustomLabel =
              Boolean(session.label) &&
              session.label !== session.connection &&
              session.label !== browserName;
            return (
              <Card key={session.sessionId} className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          fresh
                            ? "size-2 shrink-0 rounded-full bg-emerald-500"
                            : "size-2 shrink-0 rounded-full bg-amber-500"
                        }
                        aria-hidden
                      />
                      <span className="sr-only">{fresh ? "Connected" : "Stale"}</span>
                      <h2 className="truncate font-mono text-[15px] font-semibold tracking-[-0.02em]">
                        {session.connection}
                      </h2>
                      {showCustomLabel && (
                        <span className="text-xs text-muted-foreground">({session.label})</span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {browserName} · active {relativeAge(session.lastSeenAt, now)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {busy && (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                        {session.inflight > 0
                          ? `${session.inflight} running`
                          : `${session.pending} queued`}
                      </span>
                    )}
                    <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {tabScopeLabel(access, now)}
                    </span>
                    <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {cdpBadgeLabel(access, now)}
                    </span>
                    <CopyButton
                      code={browserPrompt(session.connection)}
                      label={`Copy agent prompt for ${session.connection}`}
                      text="Copy prompt"
                      inline
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disconnectingId !== null}
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => void handleDisconnect(session)}
                    >
                      {disconnectingId === session.sessionId ? "Disconnecting…" : "Disconnect"}
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {!disabled && (
        <details className="group mt-6 rounded-lg border border-border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-medium text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
            <span>Direct MCP endpoint (advanced)</span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              strokeWidth={1.8}
              size={14}
              className="transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <div className="flex flex-col gap-2.5 border-t border-border px-4 py-3">
            <p className="text-xs text-muted-foreground">
              Only needed if you connect an MCP client directly instead of using the{" "}
              <strong className="font-medium text-foreground">Executor Browser</strong> app. Pass{" "}
              <code className="font-mono text-foreground">connection</code> (for example{" "}
              <code className="font-mono text-foreground">{primaryConnection}</code>) when more than
              one browser is connected.
            </p>
            <Code
              code={mcpSnippet}
              path="mcp.json"
              lineNumbers={false}
              copyable
              copyLabel="Copy MCP config"
            />
          </div>
        </details>
      )}
    </PageFrame>
  );
}
