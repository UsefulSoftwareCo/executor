import { withTsx } from "./tsx.ts";

export const [{ AccountsPage }, { DashboardProvider }] = await withTsx(() =>
  Promise.all([
    import("@executor-js/ui/dashboard/accounts"),
    import("@executor-js/ui/dashboard/context"),
  ]),
);
