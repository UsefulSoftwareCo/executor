import { Config, Context, Schema } from "effect";

export const organizationEraseSetting = "EXECUTOR_ORGANIZATION_ERASE";

// external: "records" erases what the database has about an organization, "held" also the data of apps in organizations that were kept for their owners first, "all" the data of apps in every deleted organization, and "paused" erases nothing.
export const OrganizationErase = Schema.Literals(["records", "held", "all", "paused"]);
export type OrganizationErase = typeof OrganizationErase.Type;

export const organizationEraseChoice = Config.schema(
  OrganizationErase,
  organizationEraseSetting,
).pipe(Config.withDefault("records" as const));

export const OrganizationEraseMode = Context.Reference<OrganizationErase>(
  "executor/cloud/OrganizationEraseMode",
  { defaultValue: () => "records" },
);
