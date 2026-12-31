import { withTsx } from "./tsx.ts";

export const { AccountForm } = await withTsx(
  () => import("@executor-js/ui/dashboard/account-form"),
);
export const { CredentialFields } = await withTsx(
  () => import("@executor-js/ui/components/credential-fields"),
);
