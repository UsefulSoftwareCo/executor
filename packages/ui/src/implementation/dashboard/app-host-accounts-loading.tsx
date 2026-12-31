import { accountNeeds, type App } from "@executor-js/sdk";
import type { ReactNode } from "react";
import { Skeleton } from "../components/skeleton.tsx";
import { EmptyState } from "./empty-state.tsx";

export function AccountsFrame({ children }: { readonly children: ReactNode }) {
  return (
    <section aria-label="App accounts" className="min-h-full space-y-6 p-5 min-[900px]:p-7">
      <h3 className="text-lg font-semibold tracking-tight">Accounts</h3>
      {children}
    </section>
  );
}

export function NoAccountsRequired() {
  return (
    <EmptyState title="No accounts required">This app can run without a linked account.</EmptyState>
  );
}

export function DeclaredAccountsLoading({ app }: { readonly app: App }) {
  const declared = accountNeeds(app);
  if (declared.length === 0) return <NoAccountsRequired />;
  return (
    <div role="status" aria-label="Loading accounts" className="space-y-4">
      {declared.map((account) => (
        <div
          key={account.name}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
        >
          <div className="min-w-0">
            <p className="text-sm font-medium">{account.name}</p>
            <p className="text-xs text-muted-foreground">{account.definition.name}</p>
          </div>
          <Skeleton className="h-8 w-38.5 max-[740px]:h-11" />
        </div>
      ))}
    </div>
  );
}

export const AppHostAccountsLoading = ({ app }: { readonly app: App }) => (
  <AccountsFrame>
    <DeclaredAccountsLoading app={app} />
  </AccountsFrame>
);
