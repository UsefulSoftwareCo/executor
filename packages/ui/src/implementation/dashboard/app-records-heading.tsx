import type { ReactNode } from "react";
import { Skeleton } from "../components/skeleton.tsx";

export function AppRunsHeading({ children }: { readonly children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-lg font-semibold tracking-tight">Recent runs</h3>
      {children}
    </div>
  );
}

export function RunFilterLoading({ label }: { readonly label: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      {label}
      <Skeleton className="h-7.5 w-60" />
    </div>
  );
}

export function AppCallsHeading() {
  return <h3 className="mb-6 text-lg font-semibold tracking-tight">Recent calls</h3>;
}
