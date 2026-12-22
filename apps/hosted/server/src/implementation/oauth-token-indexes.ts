import { createMissingIndexes } from "./concurrent-indexes.ts";

// external: Better Auth leaves "referenceId" unindexed and keeps tokens after they expire.
export const oauthTokenIndexes = [
  {
    name: "oauthAccessToken_referenceId_expiresAt_idx",
    table: "oauthAccessToken",
    definition: `("referenceId", "expiresAt")`,
  },
  {
    name: "oauthAccessToken_referenceId_createdAt_idx",
    table: "oauthAccessToken",
    definition: `("referenceId", "createdAt")`,
  },
  {
    name: "oauthRefreshToken_referenceId_live_idx",
    table: "oauthRefreshToken",
    definition: `("referenceId", "expiresAt") where revoked is null`,
  },
  {
    name: "oauthRefreshToken_referenceId_createdAt_idx",
    table: "oauthRefreshToken",
    definition: `("referenceId", "createdAt")`,
  },
  {
    name: "oauthConsent_referenceId_idx",
    table: "oauthConsent",
    definition: `("referenceId")`,
  },
] as const;

export const migrateOAuthTokenIndexes = createMissingIndexes(oauthTokenIndexes);
