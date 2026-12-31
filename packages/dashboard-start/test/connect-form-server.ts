import { withTsx } from "./tsx.ts";

export const { AccountForm } = await withTsx(
  () => import("@executor-js/ui/dashboard/account-form"),
);
