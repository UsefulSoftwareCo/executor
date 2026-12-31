import type { Feature } from "../../contracts/feature.ts";
import { hosted, hostedApi, orgApi, orgRoute } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.groups",
  title: "Groups",
  summary:
    "Named sets of organization members that apps and OAuth clients can be shared with; accounts are never shared.",
  reaches: [
    ...hosted(
      ["Sidebar", "Groups", "Create group"],
      [orgRoute("/groups"), orgApi("GET", "/groups"), orgApi("POST", "/groups")],
    ),
    ...hosted(
      ["Sidebar", "Groups", "A group", "Add members, Edit group, Delete group"],
      [
        orgRoute("/groups/$groupId"),
        orgApi("GET", "/groups/:group"),
        orgApi("PATCH", "/groups/:group"),
        orgApi("DELETE", "/groups/:group"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/groups"),
        orgApi("POST", "/groups"),
        orgApi("GET", "/groups/:group"),
        orgApi("PATCH", "/groups/:group"),
        orgApi("DELETE", "/groups/:group"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "create-group",
      outcome: "works",
      observed: "Create group with a name adds a group with no members.",
      proof: "The group is listed on the Groups page and can be chosen when sharing an app.",
    },
    {
      id: "add-members",
      outcome: "works",
      observed: "Add members chooses from existing organization members.",
      proof: "The group page lists the added members, and they can use apps shared with the group.",
    },
    {
      id: "group-apps",
      outcome: "works",
      observed: "A group's page lists the apps shared with it that are available to you.",
      proof: "An app shared with the group appears there, with Browse apps when there are none.",
    },
    {
      id: "delete-group",
      outcome: "works",
      observed: "Delete group removes the group; organization members and apps are kept.",
      proof:
        "Members of the deleted group lose access to apps shared only with it, and remain in the organization.",
    },
    {
      id: "only-admins-create",
      outcome: "refuses",
      observed:
        "Members who are not owners or admins are told that only organization owners and admins can create groups.",
      proof: "No group is created.",
    },
    {
      id: "api-invalid-text",
      outcome: "refuses",
      observed:
        "A NUL character in a group's name, description, members or ID returns HTTP 400 and names the field.",
      proof: "The groups stay as they were.",
      surfaces: ["cloud-api", "self-host-api"],
    },
  ],
};
