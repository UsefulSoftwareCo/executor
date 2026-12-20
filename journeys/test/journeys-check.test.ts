import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import type { Blocked, Journey } from "../src/contracts/journey.ts";
import { featureMap } from "../src/features/index.ts";
import { checkJourneys } from "../src/implementation/journey-check.ts";
import { journeys } from "../src/journeys/index.ts";
import declarations from "./journeys-check.verifies.ts";

const baseIds = [
  "browse-apps.web",
  "browse-apps.cli",
  "read-skills.mcp",
  "cli-sign-in.approved-cloud",
  "groups.manage-cloud",
  "api-apps.create-cloud",
  "api-runtime.context-cloud",
] as const;
type BaseId = (typeof baseIds)[number];

const declared = (id: BaseId): Journey => {
  const found = journeys.find((journey) => journey.id === id);
  if (found === undefined) throw new Error(`the suite has no journey ${id}`);
  return found;
};

type Row = {
  readonly rule: string;
  readonly journey: BaseId;
  readonly change: (journey: Journey) => Journey | ReadonlyArray<Journey>;
  readonly refusal: string;
};

const rows: ReadonlyArray<Row> = [
  {
    rule: "a journey id that is not <feature-slug>.<name>",
    journey: "browse-apps.cli",
    change: (journey) => ({ ...journey, id: "Browse_Apps.cli" }),
    refusal: "the id must be `<feature-slug>.<name>` in lowercase kebab case",
  },
  {
    rule: "two journeys with one id",
    journey: "browse-apps.web",
    change: (journey) => [journey, journey],
    refusal: "another journey has this id",
  },
  {
    rule: "a feature the map does not have",
    journey: "browse-apps.cli",
    change: (journey) => ({ ...journey, feature: "apps.no-such-feature" }),
    refusal: "the feature map has no feature apps.no-such-feature",
  },
  {
    rule: "a proved behavior of another feature",
    journey: "browse-apps.cli",
    change: (journey) => ({
      ...journey,
      proves: [...journey.proves, "skills.read-skills/list-skills"],
    }),
    refusal: "skills.read-skills/list-skills belongs to another feature than apps.browse-apps",
  },
  {
    rule: "a proved behavior the map does not have on the journey's surface",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, proves: [...journey.proves, "apps.browse-apps/cli-list"] }),
    refusal: "the feature map has no behavior apps.browse-apps/cli-list on local-web",
  },
  {
    rule: "a behavior listed twice in proves",
    journey: "browse-apps.cli",
    change: (journey) => ({ ...journey, proves: [...journey.proves, "apps.browse-apps/list"] }),
    refusal: "apps.browse-apps/list is listed twice in proves",
  },
  {
    rule: "a checkpoint id that is not lowercase kebab case",
    journey: "groups.manage-cloud",
    change: (journey) => ({
      ...journey,
      checkpoints: journey.checkpoints.map((checkpoint, index) =>
        index === 0 ? { ...checkpoint, id: "Created" } : checkpoint,
      ),
    }),
    refusal: "checkpoint Created must be lowercase kebab case",
  },
  {
    rule: "a checkpoint id used twice",
    journey: "groups.manage-cloud",
    change: (journey) => ({
      ...journey,
      checkpoints: journey.checkpoints.map((checkpoint) => ({ ...checkpoint, id: "shown" })),
    }),
    refusal: "checkpoint shown appears twice",
  },
  {
    rule: "a checkpoint naming a behavior the journey does not prove",
    journey: "browse-apps.web",
    change: (journey) => ({
      ...journey,
      checkpoints: journey.checkpoints.map((checkpoint, index) =>
        index === 0 ? { ...checkpoint, behavior: "apps.browse-apps/empty" } : checkpoint,
      ),
    }),
    refusal: "names apps.browse-apps/empty, which the journey does not prove",
  },
  {
    rule: "a signed-in choice on an instance that is not Cloud or self-host",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, person: "signed-in" }),
    refusal: "only a Cloud or self-host journey chooses whether its person is signed in",
  },
  {
    rule: "a hosted browser journey on the other hosted instance",
    journey: "groups.manage-cloud",
    change: (journey) => ({ ...journey, instance: "self-host" }),
    refusal: "a cloud-web journey needs the cloud instance, not self-host",
  },
  {
    rule: "the npm registry stand-in outside self-host",
    journey: "groups.manage-cloud",
    change: (journey) => ({ ...journey, npmRegistry: "stand-in" }),
    refusal: "only a self-host journey asks for the npm registry stand-in",
  },
  {
    rule: "an agent on a CLI journey",
    journey: "browse-apps.cli",
    change: (journey) => ({ ...journey, agent: "browser" }),
    refusal: "a CLI journey has no agent",
  },
  {
    rule: "an agent on an instance that is not Local, self-host or Cloud",
    journey: "read-skills.mcp",
    change: (journey) => ({ ...journey, instance: "service", agent: "browser" }),
    refusal:
      "an agent (browser approvals) connects to a Local, self-host or Cloud instance, not service",
  },
  {
    rule: "approvals in the client proved off mcp",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, agent: "native" }),
    refusal: "approvals in the client are seen only by the agent; prove them on mcp",
  },
  {
    rule: "a person in the dashboard beside a journey that is not MCP on Local",
    journey: "groups.manage-cloud",
    change: (journey) => ({ ...journey, personIn: "local-web" }),
    refusal: "only an MCP journey on a Local instance has a person in the dashboard beside it",
  },
  {
    rule: "an OAuth client off a Local or hosted dashboard",
    journey: "browse-apps.cli",
    change: (journey) => ({ ...journey, client: "oauth" }),
    refusal: "an OAuth client signs in through the Local or a hosted dashboard",
  },
  {
    rule: "an OAuth client on a hosted API journey that names no dashboard",
    journey: "api-runtime.context-cloud",
    change: (journey) => ({ ...journey, client: "oauth" }),
    refusal: "an OAuth client signs in through the Local or a hosted dashboard",
  },
  {
    rule: "execute limits outside Local",
    journey: "groups.manage-cloud",
    change: (journey) => ({ ...journey, limits: { timeoutMs: 1_000, maxToolCalls: 1 } }),
    refusal: "lower execute limits are settings of a Local instance",
  },
  {
    rule: "a catalog stand-in outside Local",
    journey: "groups.manage-cloud",
    change: (journey) => ({ ...journey, catalog: "stand-in" }),
    refusal: "a stand-in catalog feed is given to a Local instance",
  },
  {
    rule: "leaving out managed items outside Cloud or self-host",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, leavesOut: ["managed-app"] }),
    refusal: "only a Cloud or self-host journey leaves out the managed items",
  },
  {
    rule: "an API journey on another product's instance",
    journey: "api-apps.create-cloud",
    change: (journey) => ({ ...journey, instance: "self-host" }),
    refusal: "a cloud-api journey needs the cloud instance",
  },
  {
    rule: "a token rule with no provider stand-in",
    journey: "browse-apps.cli",
    change: (journey) => ({ ...journey, providerTokens: "issued-only" }),
    refusal: "a token rule belongs to the journey's provider stand-in",
  },
  {
    rule: "an API journey showing its effect in another product's dashboard",
    journey: "api-apps.create-cloud",
    change: (journey) => ({ ...journey, browser: "self-host-web" }),
    refusal: "a cloud-api journey shows its effect on cloud-web",
  },
  {
    rule: "a browser named by a journey that is not CLI or API",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, browser: "local-web" }),
    refusal: "only CLI and API journeys name a browser surface",
  },
  {
    rule: "a CLI journey's browser that does not match its instance",
    journey: "cli-sign-in.approved-cloud",
    change: (journey) => ({ ...journey, browser: "self-host-web" }),
    refusal: "a CLI journey in the self-host-web browser needs the self-host instance, not cloud",
  },
  {
    rule: "a CLI journey naming the local-web browser",
    journey: "cli-sign-in.approved-cloud",
    change: (journey) => ({ ...journey, browser: "local-web" }),
    refusal: "a CLI journey names a browser only on a self-host or Cloud instance",
  },
  {
    rule: "a browser checkpoint of a behavior the map does not have on that browser",
    journey: "cli-sign-in.approved-cloud",
    change: (journey) => ({
      ...journey,
      checkpoints: journey.checkpoints.map((checkpoint, index) =>
        index === 0 ? { ...checkpoint, behavior: "sign-in.cli-sign-in/whoami" } : checkpoint,
      ),
    }),
    refusal: "the feature map has no behavior sign-in.cli-sign-in/whoami on cloud-web",
  },
  {
    rule: "a proved behavior no checkpoint shows",
    journey: "groups.manage-cloud",
    change: (journey) => ({ ...journey, checkpoints: journey.checkpoints.slice(0, -1) }),
    refusal: "no checkpoint shows organizations.groups/delete-group",
  },
  {
    rule: "a browser journey with no instance",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, instance: "none" }),
    refusal: "a browser journey needs a Local, service or hosted instance",
  },
  {
    rule: "a local-web journey on a hosted instance",
    journey: "browse-apps.web",
    change: (journey) => ({ ...journey, instance: "cloud" }),
    refusal: "a local-web journey needs a Local instance or the service",
  },
  {
    rule: "checkpoints on a journey that is not a browser journey",
    journey: "read-skills.mcp",
    change: (journey) => ({
      ...journey,
      checkpoints: [
        { id: "listed", behavior: "skills.read-skills/list-skills", caption: "Listed" },
      ],
    }),
    refusal: "only browser journeys have checkpoints",
  },
];

const blockedRows: ReadonlyArray<{
  readonly rule: string;
  readonly entry: Blocked;
  readonly refusal: string;
}> = [
  {
    rule: "a blocked behavior the map does not have on that surface",
    entry: { behavior: "apps.browse-apps/cli-list", surface: "local-web", seam: "waits" },
    refusal:
      "blocked local-web apps.browse-apps/cli-list is not in the feature map; correct its behavior or surface, or remove it from the blocked lists",
  },
  {
    rule: "a blocked behavior that also has a journey",
    entry: { behavior: "apps.browse-apps/list", surface: "local-web", seam: "waits" },
    refusal:
      "blocked local-web apps.browse-apps/list also has a journey (browse-apps.web); remove it from the blocked lists",
  },
];

tests(declarations, {
  "refuses-each-broken-rule": property(
    {
      rotation: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: baseIds.length - 1 })),
      blockedBefore: Schema.Boolean,
    },
    ({ rotation, blockedBefore }) =>
      Effect.sync(() => {
        const order = [...baseIds.slice(rotation), ...baseIds.slice(0, rotation)];
        const suite = (replace?: { readonly id: BaseId; readonly with: ReadonlyArray<Journey> }) =>
          order.flatMap((id) => (id === replace?.id ? replace.with : [declared(id)]));
        expect(checkJourneys(featureMap, suite(), [])).toEqual([]);

        for (const row of rows) {
          const changed = row.change(declared(row.journey));
          const replaced = Array.isArray(changed) ? changed : [changed];
          const problems = checkJourneys(
            featureMap,
            suite({ id: row.journey, with: replaced }),
            [],
          );
          const refused = replaced[0]?.id;
          expect(
            problems.some(
              (problem) => problem.journey === refused && problem.message.includes(row.refusal),
            ),
            `${row.rule}: ${JSON.stringify(problems)}`,
          ).toBe(true);
        }

        for (const row of blockedRows) {
          const blocked: ReadonlyArray<Blocked> = blockedBefore
            ? [
                row.entry,
                { ...row.entry, surface: "cloud-web", behavior: "apps.browse-apps/empty" },
              ]
            : [
                { ...row.entry, surface: "cloud-web", behavior: "apps.browse-apps/empty" },
                row.entry,
              ];
          const problems = checkJourneys(featureMap, suite(), blocked);
          expect(
            problems.some(
              (problem) => problem.journey === undefined && problem.message.includes(row.refusal),
            ),
            `${row.rule}: ${JSON.stringify(problems)}`,
          ).toBe(true);
          expect(problems).toHaveLength(1);
        }
      }),
  ),
});
