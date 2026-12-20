// external: the app host's Worker cannot import the SDK without growing its upload by about 226 KB, so the SDK's defaultToolApprovalLimits.ttlMs is kept here too, and scripts/check-apps-host-approval-lifetime.ts fails if the two differ.
export const APPROVAL_LIFETIME_MS = 15 * 60_000;
