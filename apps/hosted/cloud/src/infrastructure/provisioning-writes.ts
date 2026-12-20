// external: provisioning rows are inserted by triggers on `organization`, `member`, and
// `user` (`emailVerified`). Only the routes that write those rows drain the outbox as
// they answer: creating a team in onboarding, and removing a user, whose cascaded member
// deletes queue billing for the teams that remain. Membership and verification changes
// all arrive through `/api/auth/*`. Every other write leaves the outbox to the cron job.
const provisioningWrites = new Set(["POST /api/onboarding/create", "DELETE /api/user"]);

export const enqueuesProvisioning = (method: string, path: string) =>
  provisioningWrites.has(`${method} ${path}`);
