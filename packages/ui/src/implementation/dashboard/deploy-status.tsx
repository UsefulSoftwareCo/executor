import type { ReactNode } from "react";
import { Skeleton } from "../components/skeleton.tsx";

export function DeployStatus({ children }: { readonly children: ReactNode }) {
  return (
    <span role="status" className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs">
      {children}
    </span>
  );
}

export const NotDeployed = () => <DeployStatus>Not deployed</DeployStatus>;

export const LiveStatusLoading = () => <Skeleton className="h-3 w-21" />;
