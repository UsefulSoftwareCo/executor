import type { BetterAuthPlugin } from "better-auth";

export const organizationTables = {
  id: "organization",
  schema: {
    organization: { fields: { slug: { type: "string" } } },
    member: {
      fields: {
        organizationId: { type: "string" },
        userId: { type: "string" },
        role: { type: "string" },
      },
    },
  },
} satisfies BetterAuthPlugin;
