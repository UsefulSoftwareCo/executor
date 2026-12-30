import { withTsx } from "./tsx.ts";

export const [{ AppSchedules }, { DashboardProvider }] = await withTsx(() =>
  Promise.all([
    import("@executor-js/ui/dashboard/schedules"),
    import("@executor-js/ui/dashboard/context"),
  ]),
);
