import type { ReactNode } from "react";
import { Button } from "../components/button.tsx";
import { leaveDocument } from "../hooks/settle.ts";
import { EmptyState } from "./empty-state.tsx";

export function PageLoadFailed({ elsewhere }: { readonly elsewhere: ReactNode }) {
  return (
    <EmptyState
      title="This page couldn’t load"
      heading="h1"
      role="alert"
      action={
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-3">
          <Button onClick={() => leaveDocument((here) => here.reload())}>Reload page</Button>
          {elsewhere}
        </div>
      }
    >
      Reload it to try again.
    </EmptyState>
  );
}
