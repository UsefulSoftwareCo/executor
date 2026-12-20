import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const invite = onBoth({
  prefix: "members",
  name: "invite",
  feature: "organizations.members",
  title: (product) => `Invite someone as an Admin on ${product}, then revoke the invitation`,
  proves: ["organizations.members/invite-by-link", "organizations.members/revoke-invitation"],
  checkpoints: [
    {
      id: "invited",
      behavior: "organizations.members/invite-by-link",
      caption: "The invitation is pending with the chosen role",
    },
    {
      id: "revoked",
      behavior: "organizations.members/revoke-invitation",
      caption: "Revoking removes the pending invitation",
    },
  ],
});

export const removeSelfHost = {
  id: "members.remove-self-host",
  feature: "organizations.members",
  surface: "self-host-web",
  title: "On self-host, removing a member takes them out of the organization",
  instance: "self-host",
  person: "signed-in",
  proves: ["organizations.members/remove-member"],
  checkpoints: [
    {
      id: "member",
      behavior: "organizations.members/remove-member",
      caption: "The member is listed with their role",
    },
    {
      id: "removed",
      behavior: "organizations.members/remove-member",
      caption: "Removing them takes them off the list",
    },
  ],
} as const satisfies Journey;
