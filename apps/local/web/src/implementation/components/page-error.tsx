import { PageLoadFailed } from "@executor-js/ui/dashboard/page-load-failed";

export function PageError() {
  return (
    <PageLoadFailed
      elsewhere={
        <a className="text-sm underline underline-offset-4" href="/apps">
          Return to Apps
        </a>
      }
    />
  );
}
