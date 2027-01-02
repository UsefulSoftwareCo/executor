import type { OrganizationId } from "@executor-js/hosted-server/organization";
import { Config, Effect } from "effect";

export const organizationHoldSetting = "EXECUTOR_ORGANIZATION_HOLD";

const accepted = /^(?:off|on|[A-Za-z0-9_-]{16,64}(?:,[A-Za-z0-9_-]{16,64})*)$/u;

export const organizationHoldChoice = Config.String(organizationHoldSetting).pipe(
  Config.withDefault("off"),
  Effect.flatMap((setting) =>
    accepted.test(setting)
      ? Effect.succeed(setting)
      : Effect.die(
          new Error(
            `${organizationHoldSetting} must be "off", "on" or organization ids separated by commas with no spaces.`,
          ),
        ),
  ),
);

export const keepsDeleted = organizationHoldChoice.pipe(
  Effect.map((setting) => {
    const named = new Set(setting.split(","));
    return (organization: OrganizationId) => setting === "on" || named.has(organization);
  }),
);
