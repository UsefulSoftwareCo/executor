import {
  areas,
  entrypointKindsBySurface,
  type Area,
  type Entrypoint,
  type Feature,
  type FeatureMap,
  type MapProblem,
} from "../contracts/feature.ts";
import { entrypointKey } from "./entrypoints.ts";

const featureIdPattern = /^([a-z]+(?:-[a-z]+)*)\.([a-z0-9]+(?:-[a-z0-9]+)*)$/u;
const behaviorIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const webRoutePattern = /^\/$|^(?:\/(?:[a-z0-9][a-z0-9.-]*|\$[A-Za-z][A-Za-z0-9]*|\$))+$/u;
const httpPathPattern = /^\/$|^(?:\/(?:[A-Za-z0-9_.-]+|:[A-Za-z][A-Za-z0-9]*))*(?:\/\*)?$/u;
const cliPattern = /^executor(?: [a-z][a-z-]*)*$/u;
const mcpToolPattern = /^[a-z][a-z0-9_-]*$/u;
const ipcPattern = /^[a-z]+(?:-[a-z]+)*:[a-z]+(?:-[a-z]+)*$/u;
const implementationDetail = /\.(?:ts|tsx|js|mjs)\b|\bsrc\/|\bpackages\/|\bnode_modules\b/u;

const textProblems = (field: string, text: string, sentence: boolean): ReadonlyArray<string> => [
  ...(text.trim().length === 0 ? [`${field} is empty`] : []),
  ...(text !== text.trim() ? [`${field} has surrounding whitespace`] : []),
  ...(/[\r\n]/u.test(text) ? [`${field} spans more than one line`] : []),
  ...(implementationDetail.test(text) ? [`${field} names an implementation detail: ${text}`] : []),
  ...(sentence && !/[.?!]$/u.test(text) ? [`${field} is not a sentence: ${text}`] : []),
  ...(!sentence && text.endsWith(".") ? [`${field} ends with a period: ${text}`] : []),
];

export const entrypointProblem = (entrypoint: Entrypoint): string | undefined => {
  const key = entrypointKey(entrypoint);
  switch (entrypoint.kind) {
    case "web-route":
      return webRoutePattern.test(entrypoint.path)
        ? undefined
        : `web route ${key} is not a route path such as /apps/$appId`;
    case "http":
      return httpPathPattern.test(entrypoint.path)
        ? undefined
        : `HTTP endpoint ${key} is not METHOD /path with :params`;
    case "cli":
      return cliPattern.test(entrypoint.command)
        ? undefined
        : `CLI command ${key} is not a command path such as executor apps deploy`;
    case "mcp-tool":
      return mcpToolPattern.test(entrypoint.tool)
        ? undefined
        : `MCP tool ${key} is not a tool name`;
    case "ipc":
      return ipcPattern.test(entrypoint.channel)
        ? undefined
        : `IPC channel ${key} is not a channel such as executor-app:call`;
  }
};

const featureProblems = (area: Area, feature: Feature): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const id = featureIdPattern.exec(feature.id);
  if (id === null) problems.push(`id ${feature.id} is not area.kebab-name`);
  else if (id[1] !== area) problems.push(`id ${feature.id} is listed under area ${area}`);
  problems.push(...textProblems("title", feature.title, false));
  problems.push(...textProblems("summary", feature.summary, true));
  if (feature.unsure !== undefined) problems.push(...textProblems("unsure", feature.unsure, true));
  if (feature.reaches.length === 0) problems.push("has no reach");
  if (feature.behaviors.length === 0) problems.push("has no behavior");
  const surfaces = new Set(feature.reaches.map((reach) => reach.surface));
  if (surfaces.size === 0) problems.push("exists on no surface");
  for (const reach of feature.reaches) {
    if (reach.steps.length === 0) problems.push(`${reach.surface} reach has no steps`);
    for (const step of reach.steps)
      problems.push(...textProblems(`${reach.surface} reach step`, step, false));
    const seen = new Set<string>();
    for (const entrypoint of reach.entrypoints) {
      const key = `${entrypoint.kind} ${entrypointKey(entrypoint)}`;
      if (seen.has(key)) problems.push(`${reach.surface} reach repeats ${key}`);
      seen.add(key);
      if (!entrypointKindsBySurface[reach.surface].includes(entrypoint.kind))
        problems.push(`${reach.surface} reach cannot have a ${entrypoint.kind} entrypoint`);
      const problem = entrypointProblem(entrypoint);
      if (problem !== undefined) problems.push(problem);
    }
  }
  const behaviorIds = new Set<string>();
  for (const behavior of feature.behaviors) {
    if (!behaviorIdPattern.test(behavior.id))
      problems.push(`behavior id ${behavior.id} is not kebab-case`);
    if (behaviorIds.has(behavior.id)) problems.push(`behavior id ${behavior.id} repeats`);
    behaviorIds.add(behavior.id);
    problems.push(...textProblems(`behavior ${behavior.id} observed`, behavior.observed, true));
    problems.push(...textProblems(`behavior ${behavior.id} proof`, behavior.proof, true));
    for (const surface of behavior.surfaces ?? [])
      if (!surfaces.has(surface))
        problems.push(
          `behavior ${behavior.id} names ${surface}, which the feature has no reach on`,
        );
  }
  return problems;
};

export const checkFeatureMap = (map: FeatureMap): ReadonlyArray<MapProblem> => {
  const problems: Array<MapProblem> = [];
  const owners = new Map<string, Area>();
  for (const area of areas) {
    if (map[area].length === 0)
      problems.push({ feature: undefined, message: `area ${area} has no features` });
    for (const feature of map[area]) {
      const owner = owners.get(feature.id);
      if (owner !== undefined)
        problems.push({ feature: feature.id, message: `id is also used in area ${owner}` });
      owners.set(feature.id, area);
      for (const message of featureProblems(area, feature))
        problems.push({ feature: feature.id, message });
    }
  }
  return problems;
};
