import type { AuthContext } from "@better-auth/core";
import { getCurrentAdapter, runWithTransaction } from "@better-auth/core/context";
import type { OrganizationRole } from "../contracts/organization.ts";

export const joinOrganization = (
  adapter: AuthContext["adapter"],
  member: {
    readonly organizationId: string;
    readonly userId: string;
    readonly role: typeof OrganizationRole.Type;
  },
) =>
  runWithTransaction(adapter, async () => {
    const database = await getCurrentAdapter(adapter);
    // external: updating the row holds it until commit, so one person joins once at a time.
    await database.update({
      model: "user",
      where: [{ field: "id", value: member.userId }],
      update: { id: member.userId },
    });
    const joined = await database.findOne({
      model: "member",
      where: [
        { field: "organizationId", value: member.organizationId },
        { field: "userId", value: member.userId },
      ],
      select: ["id"],
    });
    if (joined === null)
      await database.create({ model: "member", data: { ...member, createdAt: new Date() } });
  });
