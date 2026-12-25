import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { json } from "../testing/agent-sign-in.ts";
import { startAuthHost } from "../testing/auth-host.ts";
import { openDesktopWindow } from "../testing/desktop-sign-in.ts";
import declarations from "./desktop-sessions.verifies.ts";

const staysInItsOrganization = async (host: Effect.Success<ReturnType<typeof startAuthHost>>) => {
  const { owner, team } = host;
  const created = await owner.send("POST", "/organization/create", {
    name: "Other",
    slug: "other",
    keepCurrentActiveOrganization: true,
  });
  const other = (await json(created))["id"] ?? "";
  const colleague = await host.person("colleague");
  const joined = async (organizationId: string): Promise<string> => {
    const row: { id: string } = await host.context.adapter.create({
      model: "member",
      data: {
        organizationId,
        userId: colleague.id,
        role: "member",
        createdAt: new Date(0),
      },
    });
    return row.id;
  };
  const members = { [team]: await joined(team), [other]: await joined(other) };
  const window = await openDesktopWindow(host, owner, team);
  const stored = () =>
    structuredClone([
      host.tables["organization"],
      host.tables["member"],
      host.tables["invitation"],
    ]);

  const listed: ReadonlyArray<{ id: string }> = await (
    await window.send("GET", "/organization/list")
  ).json();
  expect(listed.map((organization) => organization.id)).toEqual([team]);

  const writes = (organizationId: string) =>
    [
      ["/organization/update", { organizationId, data: { name: "Renamed" } }],
      [
        "/organization/invite-member",
        { organizationId, email: "someone@example.com", role: "member" },
      ],
      [
        "/organization/update-member-role",
        { organizationId, memberId: members[organizationId], role: "admin" },
      ],
      ["/organization/remove-member", { organizationId, memberIdOrEmail: members[organizationId] }],
    ] as const;
  const queries = ["", `?organizationId=${other}`, `?organizationId=${team}`];

  const before = stored();
  for (const [path, body] of writes(other))
    for (const query of queries) {
      const response = await window.send("POST", `${path}${query}`, body);
      expect(response.status, `${path}${query}`).toBe(403);
    }
  expect(stored()).toEqual(before);
  for (const path of ["list-members", "list-invitations", "get-full-organization"])
    for (const [target, status] of [
      [other, 403],
      [team, 200],
    ] as const) {
      const response = await window.send("GET", `/organization/${path}?organizationId=${target}`);
      expect(response.status, path).toBe(status);
    }

  for (const [path, body] of writes(team)) {
    const response = await window.send("POST", path, body);
    expect(response.status, `${path} ${await response.clone().text()}`).toBe(200);
  }
  for (const [path, body] of writes(other)) {
    const response = await owner.send("POST", path, body);
    expect(response.status, `${path} ${await response.clone().text()}`).toBe(200);
  }
};

tests(declarations, {
  "stay-in-their-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("off");
        yield* Effect.promise(() => staysInItsOrganization(host));
      }),
    { runs: 1 },
  ),
});
