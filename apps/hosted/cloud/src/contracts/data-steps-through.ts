import { appsHostContractRebuildStepName } from "@executor-js/app-management/data-steps";

const removedAfterProductionApplied: ReadonlySet<string> = new Set([
  "1_app_framework_pin",
  "2_app_framework_pin_catch_up",
  "4_expire_idle_agent_grants",
  "5_redeploy_pre_beta10_executor_apps",
  "6_stored_oauth_clients",
  "8_oauth_clients_by_issuer",
  "9_saved_oauth_clients_by_issuer",
  "10_profile_app_copies",
  "11_unremovable_webhook_registrations",
  "12_store_agent_grant_modes",
  "13_rebuild_catalog_copies_on_current_apps",
  "14_public_listing_icons",
  "15_migrate_public_listings_to_atproto",
]);

const stepNumber = (name: string) => Number.parseInt(name, 10);

export const appliedThrough = (
  steps: ReadonlyArray<{ readonly name: string }>,
  named: string,
  appsHostPlane: boolean,
): number | undefined => {
  if (
    removedAfterProductionApplied.has(named) ||
    (!appsHostPlane && named === appsHostContractRebuildStepName)
  )
    return steps.findLastIndex((step) => stepNumber(step.name) < stepNumber(named));
  const index = steps.findIndex((step) => step.name === named);
  return index < 0 ? undefined : index;
};
