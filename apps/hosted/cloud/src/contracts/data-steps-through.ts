import { appsHostContractRebuildStepName } from "@executor-js/app-management/data-steps";

const removedAfterProductionApplied: ReadonlySet<string> = new Set([
  "14_public_listing_icons",
  "15_migrate_public_listings_to_atproto",
]);

const stepNumber = (name: string) => Number.parseInt(name, 10);

export const appliedThrough = (
  steps: ReadonlyArray<{ readonly name: string }>,
  named: string,
  appsHostPlane: boolean,
) =>
  removedAfterProductionApplied.has(named) ||
  (!appsHostPlane && named === appsHostContractRebuildStepName)
    ? steps.findLastIndex((step) => stepNumber(step.name) < stepNumber(named))
    : steps.findIndex((step) => step.name === named);
