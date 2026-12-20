import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  areas,
  type Area,
  type Behavior,
  type Feature,
  type FeatureMap,
  type Reach,
} from "../src/contracts/feature.ts";
import { checkFeatureMap } from "../src/implementation/check.ts";
import declarations from "./feature-map-check.verifies.ts";

const mapOf = (make: (area: Area) => ReadonlyArray<Feature>): FeatureMap => ({
  local: make("local"),
  install: make("install"),
  "sign-in": make("sign-in"),
  organizations: make("organizations"),
  profile: make("profile"),
  billing: make("billing"),
  apps: make("apps"),
  publishing: make("publishing"),
  accounts: make("accounts"),
  tools: make("tools"),
  skills: make("skills"),
  automation: make("automation"),
  approvals: make("approvals"),
  connections: make("connections"),
  activity: make("activity"),
  desktop: make("desktop"),
});

const reach: Reach = {
  surface: "local-web",
  steps: ["Open the dashboard"],
  entrypoints: [{ kind: "web-route", path: "/apps/$appId" }],
};
const behavior: Behavior = {
  id: "opens",
  outcome: "works",
  observed: "The thing opens.",
  proof: "The page shows the thing.",
  surfaces: ["local-web"],
};
const featureIn = (area: Area, noun: string): Feature => ({
  id: `${area}.${noun}`,
  title: `Open the ${noun}`,
  summary: `A person opens the ${noun}.`,
  reaches: [reach],
  behaviors: [behavior],
});

type Row = {
  readonly rule: string;
  readonly change: (feature: Feature, area: Area) => Feature;
  readonly refusal: string;
};

const withReach = (feature: Feature, change: Partial<Reach>): Feature => ({
  ...feature,
  reaches: [{ ...reach, ...change }],
});
const withBehaviors = (
  feature: Feature,
  behaviors: readonly [Behavior, ...Array<Behavior>],
): Feature => ({ ...feature, behaviors });
const otherArea = (area: Area): Area => (area === "install" ? "local" : "install");

const featureRows: ReadonlyArray<Row> = [
  {
    rule: "a feature id that is not area.kebab-name",
    change: (feature, area) => ({ ...feature, id: `${area}.Not_Kebab` }),
    refusal: "is not area.kebab-name",
  },
  {
    rule: "a feature id of another area",
    change: (feature, area) => ({ ...feature, id: `${otherArea(area)}.elsewhere` }),
    refusal: "is listed under area",
  },
  {
    rule: "an empty title",
    change: (feature) => ({ ...feature, title: "" }),
    refusal: "title is empty",
  },
  {
    rule: "a title with surrounding whitespace",
    change: (feature) => ({ ...feature, title: ` ${feature.title}` }),
    refusal: "title has surrounding whitespace",
  },
  {
    rule: "a title on more than one line",
    change: (feature) => ({ ...feature, title: `Open\nthe thing` }),
    refusal: "title spans more than one line",
  },
  {
    rule: "a title naming an implementation detail",
    change: (feature) => ({ ...feature, title: "Open src/thing" }),
    refusal: "title names an implementation detail",
  },
  {
    rule: "a title ending with a period",
    change: (feature) => ({ ...feature, title: `${feature.title}.` }),
    refusal: "title ends with a period",
  },
  {
    rule: "a summary that is not a sentence",
    change: (feature) => ({ ...feature, summary: "A person opens the thing" }),
    refusal: "summary is not a sentence",
  },
  {
    rule: "an unsure note that is not a sentence",
    change: (feature) => ({ ...feature, unsure: "Whether it opens twice" }),
    refusal: "unsure is not a sentence",
  },
  {
    rule: "a reach step that breaks the text rules",
    change: (feature) => withReach(feature, { steps: ["Open the dashboard."] }),
    refusal: "local-web reach step ends with a period",
  },
  {
    rule: "a reach that repeats an entrypoint",
    change: (feature) =>
      withReach(feature, {
        entrypoints: [
          { kind: "web-route", path: "/apps" },
          { kind: "web-route", path: "/apps" },
        ],
      }),
    refusal: "local-web reach repeats web-route",
  },
  {
    rule: "an entrypoint its surface cannot have",
    change: (feature) =>
      withReach(feature, { entrypoints: [{ kind: "cli", command: "executor apps" }] }),
    refusal: "local-web reach cannot have a cli entrypoint",
  },
  {
    rule: "a web route that is not a route path",
    change: (feature) =>
      withReach(feature, { entrypoints: [{ kind: "web-route", path: "/Apps Page" }] }),
    refusal: "is not a route path",
  },
  {
    rule: "an HTTP endpoint that is not METHOD /path",
    change: (feature) =>
      withReach(feature, { entrypoints: [{ kind: "http", method: "GET", path: "/api/a b" }] }),
    refusal: "is not METHOD /path with :params",
  },
  {
    rule: "a CLI command that is not a command path",
    change: (feature) => ({
      ...feature,
      reaches: [
        {
          surface: "cli",
          steps: ["Run it"],
          entrypoints: [{ kind: "cli", command: "executor Apps" }],
        },
      ],
      behaviors: [{ ...behavior, surfaces: ["cli"] }],
    }),
    refusal: "is not a command path",
  },
  {
    rule: "an MCP tool that is not a tool name",
    change: (feature) => ({
      ...feature,
      reaches: [
        {
          surface: "mcp",
          steps: ["Call it"],
          entrypoints: [{ kind: "mcp-tool", tool: "Bad Tool" }],
        },
      ],
      behaviors: [{ ...behavior, surfaces: ["mcp"] }],
    }),
    refusal: "is not a tool name",
  },
  {
    rule: "an IPC channel that is not a channel",
    change: (feature) => ({
      ...feature,
      reaches: [
        {
          surface: "desktop",
          steps: ["Open it"],
          entrypoints: [{ kind: "ipc", channel: "nochannel" }],
        },
      ],
      behaviors: [{ ...behavior, surfaces: ["desktop"] }],
    }),
    refusal: "is not a channel",
  },
  {
    rule: "a behavior id that is not kebab-case",
    change: (feature) => withBehaviors(feature, [{ ...behavior, id: "Opens_Twice" }]),
    refusal: "behavior id Opens_Twice is not kebab-case",
  },
  {
    rule: "a behavior id used twice",
    change: (feature) => withBehaviors(feature, [behavior, behavior]),
    refusal: "behavior id opens repeats",
  },
  {
    rule: "a behavior's observed text that is not a sentence",
    change: (feature) => withBehaviors(feature, [{ ...behavior, observed: "The thing opens" }]),
    refusal: "behavior opens observed is not a sentence",
  },
  {
    rule: "a behavior's proof text that is not a sentence",
    change: (feature) => withBehaviors(feature, [{ ...behavior, proof: "The page shows it" }]),
    refusal: "behavior opens proof is not a sentence",
  },
  {
    rule: "a behavior naming a surface the feature has no reach on",
    change: (feature) => withBehaviors(feature, [{ ...behavior, surfaces: ["cli"] }]),
    refusal: "behavior opens names cli, which the feature has no reach on",
  },
];

tests(declarations, {
  "refuses-each-broken-rule": property(
    {
      area: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: areas.length - 1 })),
      noun: Schema.Literals(["thing", "notebook", "kitchen-timer"]),
    },
    ({ area: index, noun }) =>
      Effect.sync(() => {
        const area = areas[index] ?? "local";
        const valid = mapOf((each) => [featureIn(each, noun)]);
        expect(checkFeatureMap(valid)).toEqual([]);

        const empty = mapOf((each) => (each === area ? [] : [featureIn(each, noun)]));
        expect(checkFeatureMap(empty)).toEqual([
          { feature: undefined, message: `area ${area} has no features` },
        ]);

        const twice = mapOf((each) =>
          each === otherArea(area)
            ? [featureIn(each, noun), featureIn(area, noun)]
            : [featureIn(each, noun)],
        );
        const repeated = checkFeatureMap(twice).map((problem) => problem.message);
        expect(repeated.some((message) => message.startsWith("id is also used in area"))).toBe(
          true,
        );

        for (const row of featureRows) {
          const changed = row.change(featureIn(area, noun), area);
          const problems = checkFeatureMap(
            mapOf((each) => (each === area ? [changed] : [featureIn(each, noun)])),
          );
          expect(
            problems.some(
              (problem) => problem.feature === changed.id && problem.message.includes(row.refusal),
            ),
            `${row.rule}: ${JSON.stringify(problems)}`,
          ).toBe(true);
        }
      }),
  ),
});
