export interface ApprovedAccess {
  readonly now: number;
  readonly issuedAt: number;
  readonly sessionExpiresAt: number;
  readonly sessionUpdatedAt: number;
  readonly scopes: readonly string[];
}

export const approvedAccessWorks = (access: ApprovedAccess) =>
  access.sessionExpiresAt >= access.now ||
  (access.scopes.includes("offline_access") && access.sessionUpdatedAt <= access.issuedAt);
