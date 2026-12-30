export interface SavedCheck {
  readonly kind: "rate_limited" | "unavailable" | "rejected" | "unverified";
  readonly message: string;
}

export const savedCheckText = (check: SavedCheck) =>
  check.kind === "unverified"
    ? `Saved. Could not check: ${check.message}`
    : `Saved. The service answered: ${check.message}`;
