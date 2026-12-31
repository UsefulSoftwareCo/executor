import type { AccountAppHealth, AccountCheckStatus, AccountHealth } from "@executor-js/sdk";
import { Exit, Match, type Cause } from "effect";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { UserCircleIcon } from "@hugeicons/core-free-icons";
import {
  type AccountAppStatus,
  type AccountDetail,
  type FailureProps,
  keyReadWithoutAsking,
} from "../../contracts/dashboard.ts";
import { Avatar, AvatarFallback, AvatarImage } from "../components/avatar.tsx";
import { Button } from "../components/button.tsx";
import { LocalTime, shortMoment } from "../components/local-time.tsx";
import { formatMoment, useDisplayFormat } from "../hooks/display-format.ts";

type AccountInfo = NonNullable<AccountHealth["info"]>;

export const describeAccountCheck = (status: AccountCheckStatus) =>
  Match.value(status).pipe(
    Match.when("healthy", () => ({ label: "Working", tone: "good" as const })),
    Match.when("credentials_rejected", () => ({
      label: "Credentials not working",
      tone: "bad" as const,
    })),
    Match.when("forbidden", () => ({ label: "Missing permission", tone: "warn" as const })),
    Match.when("upstream_unavailable", () => ({
      label: "Service unavailable",
      tone: "warn" as const,
    })),
    Match.when("check_failed", () => ({ label: "Check failed", tone: "muted" as const })),
    Match.exhaustive,
  );

const tones = {
  good: "bg-emerald-500",
  bad: "bg-destructive",
  warn: "bg-amber-500",
  muted: "bg-muted-foreground/50",
};

export const signInLabels = {
  reconnect: "Needs sign-in",
  unavailable: "Account unavailable",
};

const keyProblemLabel = "Couldn't read its key";

export function KeyProblemStatus({ checking }: { readonly checking: boolean }) {
  return (
    <span
      className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${checking ? pills.muted : pills.warn}`}
      data-check-status={checking ? "checking" : "key_not_read"}
      aria-live="polite"
    >
      {checking ? "Checking…" : keyProblemLabel}
    </span>
  );
}

export function AccountCheckDot({ status }: { readonly status: AccountAppStatus }) {
  const format = useDisplayFormat();
  if (status.kind === "unchecked") return null;
  if (status.kind === "sign-in") {
    const text = signInLabels[status.state];
    return (
      <span
        className="size-1.5 shrink-0 rounded-full bg-sign-in-warning"
        data-sign-in-status={status.state}
        role="img"
        aria-label={text}
        title={text}
      />
    );
  }
  if (status.kind === "key") {
    const text = `${keyProblemLabel}: ${status.problem}`;
    return (
      <span
        className={`size-1.5 shrink-0 rounded-full ${tones.warn}`}
        data-check-status="key_not_read"
        role="img"
        aria-label={text}
        title={text}
      />
    );
  }
  const check = status.health.check;
  if (check === null) return null;
  const { label, tone } = describeAccountCheck(check.status);
  const text = `${check.current ? label : `${label} (outdated)`}${check.message === undefined ? "" : `: ${check.message}`}`;
  return (
    <span
      className={`size-1.5 shrink-0 rounded-full ${check.current ? tones[tone] : tones.muted}`}
      data-check-status={check.status}
      data-check-current={check.current}
      role="img"
      aria-label={text}
      title={`${text} · ${formatMoment(new Date(check.checkedAt), format, shortMoment)}`}
      suppressHydrationWarning
    />
  );
}

export function AccountAvatar({
  info,
  fallback = true,
  className,
}: {
  readonly info: AccountInfo | null | undefined;
  readonly fallback?: boolean;
  readonly className?: string;
}) {
  const url = info?.avatarUrl;
  if (url === undefined && !fallback) return null;
  return (
    <Avatar className={className ?? "size-4"} data-slot="account-avatar">
      {url !== undefined && <AvatarImage src={url} alt="" referrerPolicy="no-referrer" />}
      {fallback && (
        <AvatarFallback className="bg-transparent">
          <HugeiconsIcon
            icon={UserCircleIcon}
            className="size-full text-muted-foreground"
            aria-hidden
          />
        </AvatarFallback>
      )}
    </Avatar>
  );
}

export function AccountIdentity({ info }: { readonly info: AccountInfo }) {
  const name = info.displayName ?? info.username ?? info.email;
  const secondary = [
    info.username !== undefined && info.username !== name ? `@${info.username}` : undefined,
    info.email !== undefined && info.email !== name ? info.email : undefined,
  ].filter((part) => part !== undefined);
  if (name === undefined) return null;
  return (
    <span className="account-identity inline-flex items-center gap-1.5 min-w-0">
      <AccountAvatar info={info} fallback={false} />
      <span className="wrap-anywhere">
        {info.profileUrl === undefined ? (
          name
        ) : (
          <a
            className="hover:text-foreground"
            href={info.profileUrl}
            target="_blank"
            rel="noreferrer"
          >
            {name}
          </a>
        )}
        {secondary.length > 0 && ` · ${secondary.join(" · ")}`}
      </span>
    </span>
  );
}

export function AccountHealthPanel<E>({
  data,
  check,
  Failure,
  actions,
}: {
  readonly data: AccountDetail;
  readonly check: () => Promise<Exit.Exit<AccountHealth, E>>;
  readonly Failure: ComponentType<FailureProps<NoInfer<E>>>;
  readonly actions?: ReactNode;
}) {
  const { account, apps, health } = data;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Cause.Cause<E>>();
  const checkable = health?.apps.some((entry) => entry.checkable) ?? false;
  const run = async () => {
    setPending(true);
    setError(undefined);
    const exit = await check();
    setPending(false);
    if (Exit.isFailure(exit)) setError(exit.cause);
  };
  const staleResults =
    health?.apps
      .filter((entry) => entry.checkable && (entry.check === null || !entry.check.current))
      .map((entry) => `${entry.app}:${entry.check?.checkedAt.getTime() ?? "none"}`)
      .join(",") ?? "";
  const checked = useRef(new Set<string>());
  useEffect(() => {
    if (!keyReadWithoutAsking(account) || staleResults === "" || checked.current.has(staleResults))
      return;
    checked.current.add(staleResults);
    void run();
  });
  return (
    <div className="flex flex-col gap-4">
      {health?.info && (
        <p className="text-[13px] text-muted-foreground">
          <AccountIdentity info={health.info} />
        </p>
      )}
      {apps.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          No apps use this account, so nothing checks it.
        </p>
      ) : (
        <ul className="flex flex-col text-[13px] [&_>_li+li]:border-t [&_>_li+li]:border-t-border">
          {apps.map((app) => {
            const entry = health?.apps.find((item) => item.app === app.id);
            return (
              <li key={app.id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0 wrap-anywhere">{app.name}</span>
                {account.keyProblem !== undefined && entry?.checkable === true ? (
                  <KeyProblemStatus checking={pending} />
                ) : (
                  <AccountCheckResult health={entry} checking={pending} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {account.keyProblem !== undefined && (
        <p className="text-[13px] text-muted-foreground">
          {account.keyProblem.problem} {account.keyProblem.action}
        </p>
      )}
      {error && <Failure cause={error} />}
      <div className="flex items-center gap-3">
        <Button
          loading={pending}
          disabledReason={checkable ? undefined : "No app that uses this account defines a check."}
          onClick={() => {
            if (!pending) void run();
          }}
        >
          Check now
        </Button>
        {actions}
      </div>
    </div>
  );
}

export function AccountCheckResult({
  health,
  checking = false,
  retry,
}: {
  readonly health: AccountAppHealth | undefined;
  readonly checking?: boolean;
  readonly retry?: (() => void) | undefined;
}) {
  if (health === undefined || !health.checkable)
    return <span className="text-[12px] text-muted-foreground">No check</span>;
  if (checking && health.check?.current !== true)
    return (
      <span
        className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${pills.muted}`}
        data-check-status="checking"
        aria-live="polite"
      >
        Checking…
      </span>
    );
  if (retry !== undefined && health.check?.current !== true)
    return (
      <span className="inline-flex items-center gap-2 text-[12px] text-muted-foreground">
        <span
          className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${pills.warn}`}
          data-check-status="recheck_failed"
        >
          Couldn't check
        </span>
        <button type="button" className="underline underline-offset-2" onClick={retry}>
          Try again
        </button>
      </span>
    );
  if (health.check === null)
    return <span className="text-[12px] text-muted-foreground">Not checked</span>;
  const { label, tone } = describeAccountCheck(health.check.status);
  return (
    <span className="inline-flex min-w-0 flex-col items-end gap-1 text-[12px] text-muted-foreground">
      <span className="inline-flex items-center gap-2">
        <span
          className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${health.check.current ? pills[tone] : pills.muted}`}
          data-check-status={health.check.status}
          data-check-current={health.check.current}
          title={
            health.check.current
              ? undefined
              : "Checked before the app was redeployed or the account's credentials changed"
          }
        >
          {health.check.current ? label : `${label} · outdated`}
        </span>
        <LocalTime value={health.check.checkedAt} options={shortMoment} />
      </span>
      {health.check.message !== undefined && (
        <span className="max-w-[28rem] text-right wrap-anywhere" data-check-message>
          {health.check.message}
        </span>
      )}
    </span>
  );
}

const pills = {
  good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  bad: "bg-destructive/10 text-destructive",
  warn: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  muted: "bg-muted text-muted-foreground",
};
