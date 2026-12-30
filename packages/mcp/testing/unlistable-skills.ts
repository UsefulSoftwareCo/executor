import type { AppId, AppSlug, VersionId } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { SkillsResult } from "../src/contracts/skills.ts";
import type { McpBackend } from "../src/index.ts";
import { skills } from "../src/implementation/skills.ts";

const app = (slug: string) => ({
  id: `app_${slug}` as AppId,
  slug: slug as AppSlug,
  name: slug,
  activeVersion: `dpl_${slug}` as VersionId,
});

export const listTwoApps = (
  listed: Readonly<
    Record<"first" | "second", { readonly name: string; readonly description: string }>
  >,
) => {
  const apps = { app_first: app("first"), app_second: app("second") };
  const backend = {
    listApps: () => Effect.succeed(Object.values(apps)),
    listAccounts: () => Effect.succeed({}),
    listSkills: ({ app: id }: { readonly app: "app_first" | "app_second" }) =>
      Effect.succeed({
        app: apps[id],
        version: apps[id].activeVersion,
        revision: "0".repeat(64),
        skills: [listed[id === "app_first" ? "first" : "second"]],
      }),
  } as unknown as McpBackend<Error>;
  return skills({}, backend).pipe(
    Effect.flatMap(Schema.encodeEffect(SkillsResult)),
    Effect.map((answer) =>
      "content" in answer
        ? { skills: [], unavailable: [] }
        : {
            skills: answer.skills.map((skill) => skill.app.slug),
            unavailable: (answer.unavailableApps ?? []).map(({ name }) => name),
          },
    ),
  );
};
