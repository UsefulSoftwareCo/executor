import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Cause, Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { usePageUrl } from "@executor-js/dashboard-start/page";
import { browserReturnTo } from "@executor-js/hosted-server/browser/contracts";
import { Button } from "@executor-js/ui/components/button";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, Logout01Icon, UnfoldMoreIcon } from "@hugeicons/core-free-icons";
import { useSettled } from "@executor-js/ui/hooks/settle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@executor-js/ui/components/dropdown-menu";
import {
  AuthFailed,
  changeAccountAtom,
  savedAccountsAtom,
  sessionAtom,
  type AccountAction,
  type SavedAccount,
} from "../../contracts/auth.ts";
import { MemberAvatar } from "./member-avatar.tsx";

export function useAccountChange(redirect: string) {
  const change = useSettled(useAtomSet(changeAccountAtom, { mode: "promiseExit" }));
  const pending = useAtomValue(changeAccountAtom).waiting;
  const [error, setError] = useState<string | null>(null);
  const select = async (action: AccountAction) => {
    setError(null);
    const result = await change({ action, redirect: browserReturnTo(redirect) });
    if (Exit.isFailure(result)) {
      const failure = Cause.squash(result.cause);
      setError(
        failure instanceof AuthFailed ? failure.message : "Unable to change accounts. Try again.",
      );
    }
  };
  return { select, error, pending };
}

function Person({ account }: { readonly account: SavedAccount }) {
  return (
    <>
      <MemberAvatar name={account.name || account.email} image={account.image} className="size-7" />
      <span className="min-w-0 text-left">
        {account.name && (
          <span className="block truncate text-[13px] font-medium">{account.name}</span>
        )}
        <span
          className="block wrap-anywhere whitespace-normal text-xs text-muted-foreground"
          title={account.email}
        >
          {account.email}
        </span>
      </span>
    </>
  );
}

export function SavedAccountItems({
  select,
  includeSignOut = false,
}: {
  readonly select: (action: AccountAction) => Promise<void>;
  readonly includeSignOut?: boolean;
}) {
  const saved = useAtomValue(savedAccountsAtom);
  const retry = useAtomRefresh(savedAccountsAtom);
  const accounts = Option.getOrElse(AsyncResult.value(saved), () => []);
  return (
    <>
      {AsyncResult.isFailure(saved) && (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            retry();
          }}
        >
          Retry loading accounts
        </DropdownMenuItem>
      )}
      {accounts.length > 0 && (
        <DropdownMenuLabel className="text-xs text-muted-foreground">Switch to</DropdownMenuLabel>
      )}
      {accounts.map((account) => (
        <DropdownMenuItem
          key={account.id}
          className="min-h-10 cursor-pointer gap-2 p-2"
          aria-label={account.email}
          onSelect={() => select({ kind: "switch", userId: account.id })}
        >
          <Person account={account} />
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem
        className="min-h-9 cursor-pointer p-2 text-[13px]"
        onSelect={() => select({ kind: "add" })}
      >
        <HugeiconsIcon icon={Add01Icon} strokeWidth={2} size={16} aria-hidden />
        Add account
      </DropdownMenuItem>
      {includeSignOut && accounts.length > 0 && (
        <DropdownMenuItem
          className="min-h-9 cursor-pointer p-2 text-[13px]"
          onSelect={() => select({ kind: "sign-out" })}
        >
          <HugeiconsIcon icon={Logout01Icon} strokeWidth={2} size={16} aria-hidden />
          Sign out of all accounts
        </DropdownMenuItem>
      )}
    </>
  );
}

export function SavedSignIns({ redirect }: { readonly redirect: string }) {
  const saved = useAtomValue(savedAccountsAtom);
  const retry = useAtomRefresh(savedAccountsAtom);
  const { select, error, pending } = useAccountChange(redirect);
  if (AsyncResult.isFailure(saved))
    return (
      <Button variant="outline" type="button" onClick={retry}>
        Retry loading saved accounts
      </Button>
    );
  if (!AsyncResult.isSuccess(saved) || !saved.value.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-[13px] text-muted-foreground">Continue with a saved account</p>
      {saved.value.map((account) => (
        <Button
          key={account.id}
          type="button"
          variant="outline"
          className="h-auto w-full justify-start gap-3 p-3"
          aria-label={account.email}
          disabled={pending}
          onClick={() => select({ kind: "switch", userId: account.id })}
        >
          <Person account={account} />
        </Button>
      ))}
      <Button
        variant="ghost"
        className="w-full text-xs text-muted-foreground"
        type="button"
        disabled={pending}
        onClick={() => select({ kind: "sign-out" })}
      >
        Sign out of all accounts
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function AccountPicker({
  disabled = false,
  resume = true,
}: {
  readonly disabled?: boolean;
  readonly resume?: boolean;
}) {
  const page = usePageUrl();
  const session = Option.getOrUndefined(AsyncResult.value(useAtomValue(sessionAtom)));
  const { select, error, pending } = useAccountChange(
    resume ? page.pathname + page.search + page.hash : "/",
  );
  if (!session || session.session?.impersonatedBy) return null;
  return (
    <div className="min-w-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            className="h-auto max-w-full gap-2 py-2"
            disabled={pending || disabled}
            aria-label={`Switch account, currently ${session.user.email}`}
          >
            <MemberAvatar
              name={session.user.name || session.user.email}
              image={session.user.image}
            />
            <span className="min-w-0 wrap-anywhere whitespace-normal">{session.user.email}</span>
            <HugeiconsIcon icon={UnfoldMoreIcon} size={14} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label="Switch account"
          className="w-76 max-w-[calc(100vw-24px)]"
        >
          <DropdownMenuLabel className="wrap-anywhere whitespace-normal" title={session.user.email}>
            {session.user.email}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <SavedAccountItems select={select} />
        </DropdownMenuContent>
      </DropdownMenu>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
