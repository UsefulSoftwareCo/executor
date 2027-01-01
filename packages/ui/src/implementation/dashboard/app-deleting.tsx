import { Spinner } from "../components/spinner.tsx";

export function AppDeleting({ gone }: { readonly gone: boolean }) {
  return (
    <div role="status" className="flex max-w-xl gap-3 p-6">
      {!gone && <Spinner className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />}
      <div>
        <h2 className="text-sm font-medium">
          {gone ? "This app was deleted" : "This app is being deleted"}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {gone
            ? "Its files and data are gone."
            : "It can no longer be used. It leaves your apps once its files and data are gone. You can leave this page."}
        </p>
      </div>
    </div>
  );
}
