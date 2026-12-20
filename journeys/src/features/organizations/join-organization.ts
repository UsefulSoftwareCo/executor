import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.join-organization",
  title: "Join an organization",
  summary: "Accept an invitation link and become a member of the organization it names.",
  reaches: [
    ...hosted(
      ["Open the invitation link", "Join an organization", "Continue"],
      [route("/invite"), http("*", "/api/auth/*")],
    ),
    reach(
      "self-host-web",
      ["Open the invitation link", "Join Executor", "Join with this invitation"],
      [route("/login")],
    ),
  ],
  behaviors: [
    {
      id: "accept",
      outcome: "works",
      observed: "Continuing from an invitation link joins its organization.",
      proof: "The organization appears in the organization switcher and its Apps page opens.",
    },
    {
      id: "new-person-registers",
      outcome: "works",
      observed:
        "On a self-hosted server, someone without an account creates one with a name, email and password while joining.",
      proof: "They can sign in again with that password and see the organization.",
      surfaces: ["self-host-web"],
    },
    {
      id: "already-member",
      outcome: "refuses",
      observed:
        "Opening an invitation for an organization you are in says You're already in this organization.",
      proof: "Your role in the organization is unchanged.",
    },
    {
      id: "incomplete-link",
      outcome: "refuses",
      observed: "An incomplete invitation link says so and asks for a new link.",
      proof: "No organization is joined.",
    },
  ],
};
