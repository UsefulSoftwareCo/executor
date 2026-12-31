import { accountNeeds, type App } from "@executor-js/sdk";
import { Option } from "effect";
import { useEffect, useState, type ComponentType } from "react";
import { Button } from "../components/button.tsx";
import type { FailureProps, Query } from "../../contracts/dashboard.ts";
import {
  AccountsFrame,
  DeclaredAccountsLoading,
  NoAccountsRequired,
} from "./app-host-accounts-loading.tsx";
import { OverviewCardLoading } from "./app-loading.tsx";
import { QueryView, useQuery } from "./context.tsx";

export interface AppHostAccountLinkView {
  readonly owner: { readonly kind: "user"; readonly userId: string } | { readonly kind: "app" };
  readonly account: string;
  readonly label: string;
  readonly state: string;
  readonly needsReconnection: boolean;
  readonly checking: boolean;
  readonly check: {
    readonly status: string;
    readonly kind?: string | null | undefined;
    readonly message: string | null;
  } | null;
}

export interface AppHostAccountView {
  readonly name: string;
  readonly owner: "user" | "app";
  readonly provider: { readonly name: string; readonly checked: boolean };
  readonly many: boolean;
  readonly links: readonly AppHostAccountLinkView[];
  readonly choices: readonly { readonly account: string; readonly label: string }[];
  readonly linkedForYou: boolean;
}

export interface AppHostHookFailureView {
  readonly id: string;
  readonly hook: "link" | "unlink";
  readonly cause: string;
  readonly name: string;
  readonly account: string;
  readonly label: string;
  readonly error: string | null;
  readonly attempts: number;
  readonly since: string;
  readonly lastAttemptAt: string | null;
  readonly retryAt: string | null;
}

const when = (instant: string) => new Date(instant).toLocaleString();

function HookFailureRetry({
  failure,
  retry,
}: {
  readonly failure: AppHostHookFailureView;
  readonly retry: (event: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string>();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setRefused(undefined);
          void retry(failure.id)
            .catch((error: unknown) =>
              setRefused(
                typeof error === "object" &&
                  error !== null &&
                  "message" in error &&
                  typeof error.message === "string" &&
                  error.message !== ""
                  ? error.message
                  : "Executor could not run the hook again.",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        Run it again
      </Button>
      {refused !== undefined && (
        <span role="alert" className="text-xs text-destructive">
          {refused}
        </span>
      )}
    </div>
  );
}

const waitingToRun = (failure: AppHostHookFailureView) =>
  failure.attempts === 0 && failure.error === null && failure.retryAt !== null;

function HookWaiting({ waiting }: { readonly waiting: readonly AppHostHookFailureView[] }) {
  return (
    <section
      aria-label="The app's account hooks that have not run yet"
      className="space-y-2 rounded-lg border p-4"
    >
      <h4 className="text-sm font-medium">The app's own set-up for an account has not run yet</h4>
      <ul className="space-y-3">
        {waiting.map((hook) => (
          <li key={hook.id}>
            <p className="text-sm">
              The app's {hook.hook === "link" ? "link" : "unlink"} hook for {hook.label} (
              {hook.name}) has been due since {when(hook.retryAt ?? hook.since)} and has not been
              tried yet.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Executor asks the app's host to run it again every minute.
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HookFailures({
  failures,
  retry,
}: {
  readonly failures: readonly AppHostHookFailureView[];
  readonly retry: (event: string) => Promise<unknown>;
}) {
  return (
    <section
      aria-label="The app's account hooks that failed"
      className="space-y-2 rounded-lg border border-destructive/40 p-4"
    >
      <h4 className="text-sm font-medium">The app's own set-up for an account failed</h4>
      <ul className="space-y-3">
        {failures.map((failure) => (
          <li key={failure.id}>
            <p className="text-sm">
              The app's {failure.hook === "link" ? "link" : "unlink"} hook for {failure.label} (
              {failure.name}) failed
              {failure.lastAttemptAt === null
                ? ` since ${when(failure.since)}`
                : ` at ${when(failure.lastAttemptAt)}`}
              , after {failure.attempts === 1 ? "1 try" : `${failure.attempts} tries`}.
            </p>
            {failure.error !== null && (
              <p className="mt-1 font-mono text-xs text-destructive">{failure.error}</p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              {failure.retryAt !== null
                ? `Executor will try again at ${when(failure.retryAt)}.`
                : failure.hook === "link"
                  ? "Executor has stopped trying."
                  : "Executor has stopped trying. An unlink hook cannot run again: the account is no longer linked."}
            </p>
            {failure.retryAt === null && failure.hook === "link" && (
              <HookFailureRetry failure={failure} retry={retry} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface AppHostAccountActions {
  readonly connect: (name: string) => void;
  readonly link: (name: string, account: string) => Promise<unknown>;
  readonly unlink: (
    name: string,
    userId: string | undefined,
    account: string | undefined,
  ) => Promise<unknown>;
  readonly check: (name: string, account: string) => Promise<unknown>;
  readonly retryHook: (event: string) => Promise<unknown>;
}

const checkLabel = (check: NonNullable<AppHostAccountLinkView["check"]>) =>
  check.status === "ok"
    ? "Linked, checked"
    : check.kind === "one_password" && check.message !== null
      ? check.message
      : `${check.kind === "unverified" ? "Could not check" : "Check failed"}${check.message === null ? "" : `: ${check.message}`}`;

const recheckSettlesMs = 11_000;

const stateLabel = (link: AppHostAccountLinkView) =>
  link.checking
    ? "Checking…"
    : link.needsReconnection
      ? link.check !== null && link.check.status !== "ok" && link.check.message !== null
        ? checkLabel(link.check)
        : "Needs reconnecting"
      : link.state === "linked"
        ? link.check === null
          ? "Linked"
          : checkLabel(link.check)
        : link.state === "unlinking"
          ? "Unlinking"
          : link.state === "failed"
            ? "Link failed"
            : "Linking";

export function AppHostAccounts<E>({
  app,
  accounts,
  Failure,
  actions,
  canManage,
  manageReason,
}: {
  readonly accounts: Query<
    {
      readonly accounts: readonly AppHostAccountView[];
      readonly hookFailures: readonly AppHostHookFailureView[];
    },
    E
  >;
  readonly Failure: ComponentType<FailureProps<E>>;
  readonly actions: AppHostAccountActions;
  readonly canManage: boolean;
  readonly manageReason: string;
  readonly app: App;
}) {
  const [busy, setBusy] = useState<string>();
  const { data, refresh } = useQuery(accounts);
  const checking = Option.match(data, {
    onNone: () => false,
    onSome: (answer) =>
      answer.accounts.some((account) => account.links.some((link) => link.checking)),
  });
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(refresh, recheckSettlesMs);
    return () => clearTimeout(timer);
  }, [checking, refresh]);
  const run = (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    void work().finally(() => setBusy(undefined));
  };
  return (
    <AccountsFrame>
      <QueryView query={accounts} Failure={Failure} pending={<DeclaredAccountsLoading app={app} />}>
        {({ accounts: declared, hookFailures }) =>
          declared.length === 0 && hookFailures.length === 0 ? (
            <NoAccountsRequired />
          ) : (
            <div className="space-y-4">
              {hookFailures.some(waitingToRun) && (
                <HookWaiting waiting={hookFailures.filter(waitingToRun)} />
              )}
              {hookFailures.some((failure) => !waitingToRun(failure)) && (
                <HookFailures
                  failures={hookFailures.filter((failure) => !waitingToRun(failure))}
                  retry={actions.retryHook}
                />
              )}
              {declared.map((account) => {
                const refused = account.owner === "app" && !canManage ? manageReason : undefined;
                return (
                  <section
                    key={account.name}
                    aria-label={`Account ${account.name}`}
                    className="space-y-3 rounded-lg border p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{account.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {account.provider.name} ·{" "}
                          {account.many
                            ? account.owner === "app"
                              ? "several accounts for everyone"
                              : "each person links one or more of their own"
                            : account.owner === "app"
                              ? "one account for everyone"
                              : "each person links their own"}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabledReason={refused}
                        onClick={() => actions.connect(account.name)}
                      >
                        {account.many && account.linkedForYou
                          ? "Add another"
                          : "Connect an account"}
                      </Button>
                    </div>
                    {account.links.length > 0 && (
                      <ul className="divide-y rounded-md border text-sm">
                        {account.links.map((link) => (
                          <li
                            key={`${link.account}-${link.owner.kind === "user" ? link.owner.userId : "app"}`}
                            className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
                          >
                            <span className="min-w-0">
                              <span className="block font-medium">{link.label}</span>
                              <span className="block text-xs text-muted-foreground">
                                {stateLabel(link)}
                              </span>
                            </span>
                            <span className="flex gap-2">
                              {account.provider.checked && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabledReason={refused}
                                  disabled={busy !== undefined}
                                  onClick={() =>
                                    run(`check-${link.account}`, () =>
                                      actions.check(account.name, link.account),
                                    )
                                  }
                                >
                                  Check
                                </Button>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                disabledReason={refused}
                                disabled={busy !== undefined || link.state === "unlinking"}
                                onClick={() =>
                                  run(`unlink-${link.account}`, () =>
                                    actions.unlink(
                                      account.name,
                                      link.owner.kind === "user" ? link.owner.userId : undefined,
                                      account.many ? link.account : undefined,
                                    ),
                                  )
                                }
                              >
                                Unlink
                              </Button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {account.choices.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-xs text-muted-foreground">Or link one you have:</span>
                        {account.choices.map((choice) => (
                          <Button
                            key={choice.account}
                            variant="outline"
                            size="sm"
                            disabledReason={refused}
                            disabled={busy !== undefined}
                            onClick={() =>
                              run(`link-${choice.account}`, () =>
                                actions.link(account.name, choice.account),
                              )
                            }
                          >
                            {choice.label}
                          </Button>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )
        }
      </QueryView>
    </AccountsFrame>
  );
}

const NoAccountsPreview = () => (
  <p className="py-5 text-sm text-muted-foreground">No accounts required.</p>
);

export function AppHostOverviewAccounts<E>({
  app,
  accounts,
  Failure,
}: {
  readonly app: App;
  readonly accounts: Query<
    {
      readonly accounts: readonly AppHostAccountView[];
      readonly hookFailures: readonly AppHostHookFailureView[];
    },
    E
  >;
  readonly Failure: ComponentType<FailureProps<E>>;
}) {
  return (
    <QueryView
      query={accounts}
      Failure={Failure}
      pending={
        accountNeeds(app).length === 0 ? (
          <NoAccountsPreview />
        ) : (
          <OverviewCardLoading label="Loading accounts preview" />
        )
      }
    >
      {({ accounts: declared }) =>
        declared.length === 0 ? (
          <NoAccountsPreview />
        ) : (
          <ul aria-label="Declared accounts" className="divide-y">
            {declared.map((account) => (
              <li key={account.name} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{account.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {account.provider.name} ·{" "}
                    {account.owner === "app"
                      ? "linked for everyone"
                      : "each member links their own"}
                  </span>
                </span>
                <span
                  className={`shrink-0 text-xs ${
                    account.linkedForYou
                      ? "text-muted-foreground"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {account.linkedForYou
                    ? "Linked"
                    : account.owner === "app"
                      ? "Not linked"
                      : "Missing for you"}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </QueryView>
  );
}
