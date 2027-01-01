import {
  surfaces,
  type Behavior,
  type Feature,
  type FeatureMap,
  type Surface,
} from "../contracts/feature.ts";
import {
  apiInstance,
  apiPage,
  checkpointIdPattern,
  isApiSurface,
  hostedSurface,
  isWebSurface,
  type HostedInstance,
  journeyIdPattern,
  type Blocked,
  type Journey,
  type JourneyProblem,
} from "../contracts/journey.ts";
import { allFeatures, byCodePoint } from "./entrypoints.ts";

export type BehaviorOnSurface = {
  readonly feature: Feature;
  readonly behavior: Behavior;
  readonly id: string;
  readonly surface: Surface;
};

export const behaviorSurfaces = (feature: Feature, behavior: Behavior): ReadonlyArray<Surface> => {
  const reached = new Set(feature.reaches.map((reach) => reach.surface));
  return surfaces.filter(
    (surface) => reached.has(surface) && (behavior.surfaces?.includes(surface) ?? true),
  );
};

export const behaviorsOnSurfaces = (map: FeatureMap): ReadonlyArray<BehaviorOnSurface> =>
  allFeatures(map).flatMap((feature) =>
    feature.behaviors.flatMap((behavior) =>
      behaviorSurfaces(feature, behavior).map((surface) => ({
        feature,
        behavior,
        id: `${feature.id}/${behavior.id}`,
        surface,
      })),
    ),
  );

export const behaviorIdsOf = (map: FeatureMap): ReadonlyArray<string> =>
  allFeatures(map)
    .flatMap((feature) => feature.behaviors.map((behavior) => `${feature.id}/${behavior.id}`))
    .toSorted(byCodePoint);

export const renderBehaviorIds = (map: FeatureMap): string =>
  [
    "export const behaviorIds = [",
    ...behaviorIdsOf(map).map((id) => `  ${JSON.stringify(id)},`),
    "] as const;",
    "",
    "export type BehaviorId = (typeof behaviorIds)[number];",
    "",
  ].join("\n");

const hostedInstanceOf = { "cloud-web": "cloud", "self-host-web": "self-host" } as const;

export const checkJourneys = (
  map: FeatureMap,
  journeys: ReadonlyArray<Journey>,
  blocked: ReadonlyArray<Blocked>,
): ReadonlyArray<JourneyProblem> => {
  const problems: Array<JourneyProblem> = [];
  const known = new Map(
    behaviorsOnSurfaces(map).map((entry) => [`${entry.surface} ${entry.id}`, entry]),
  );
  const features = new Map(allFeatures(map).map((feature) => [feature.id, feature]));
  const ids = new Set<string>();
  const proven = new Map<string, Array<string>>();
  const prove = (key: string, journey: string) =>
    proven.set(key, [...(proven.get(key) ?? []), journey]);
  for (const journey of journeys) {
    const problem = (message: string) => problems.push({ journey: journey.id, message });
    if (!journeyIdPattern.test(journey.id))
      problem("the id must be `<feature-slug>.<name>` in lowercase kebab case");
    if (ids.has(journey.id)) problem("another journey has this id");
    ids.add(journey.id);
    if (!features.has(journey.feature))
      problem(`the feature map has no feature ${journey.feature}`);
    for (const behavior of journey.proves) {
      if (!behavior.startsWith(`${journey.feature}/`))
        problem(`${behavior} belongs to another feature than ${journey.feature}`);
      const elsewhere = journey.checkpoints.some(
        (checkpoint) => checkpoint.behavior === behavior && checkpoint.surface !== undefined,
      );
      if (known.has(`${journey.surface} ${behavior}`))
        prove(`${journey.surface} ${behavior}`, journey.id);
      else if (!(journey.surface === "desktop" && elsewhere))
        problem(`the feature map has no behavior ${behavior} on ${journey.surface}`);
    }
    const repeated = journey.proves.filter(
      (behavior, index) => journey.proves.indexOf(behavior) !== index,
    );
    for (const behavior of new Set(repeated)) problem(`${behavior} is listed twice in proves`);
    const checkpoints = new Set<string>();
    for (const checkpoint of journey.checkpoints) {
      if (!checkpointIdPattern.test(checkpoint.id))
        problem(`checkpoint ${checkpoint.id} must be lowercase kebab case`);
      if (checkpoints.has(checkpoint.id)) problem(`checkpoint ${checkpoint.id} appears twice`);
      checkpoints.add(checkpoint.id);
      if (!journey.proves.includes(checkpoint.behavior))
        problem(
          `checkpoint ${checkpoint.id} names ${checkpoint.behavior}, which the journey does not prove`,
        );
    }
    const hosted = journey.instance === "self-host" || journey.instance === "cloud";
    if (journey.person !== undefined && !hosted)
      problem("only a Cloud or self-host journey chooses whether its person is signed in");
    if (isWebSurface(journey.surface) && journey.surface !== "local-web") {
      if (!hosted || hostedSurface[journey.instance as HostedInstance] !== journey.surface)
        problem(
          `a ${journey.surface} journey needs the ${hostedInstanceOf[journey.surface]} instance, not ${journey.instance}`,
        );
    }
    if (journey.npmRegistry !== undefined && journey.instance !== "self-host")
      problem(
        "only a self-host journey asks for the npm registry stand-in: self-host installs the apps framework from a registry when it builds an app, while Local and Cloud build against the framework they ship",
      );
    if (journey.agent !== undefined && journey.surface === "cli")
      problem("a CLI journey has no agent; name the approval mode on an MCP or browser journey");
    if (journey.agent !== undefined && journey.instance !== "local" && !hosted)
      problem(
        `an agent (${journey.agent} approvals) connects to a Local, self-host or Cloud instance, not ${journey.instance}`,
      );
    if (journey.agent === "native" && journey.surface !== "mcp")
      problem("approvals in the client are seen only by the agent; prove them on mcp");
    if (
      journey.personIn !== undefined &&
      (journey.surface !== "mcp" || journey.instance !== "local")
    )
      problem("only an MCP journey on a Local instance has a person in the dashboard beside it");
    if (
      journey.client !== undefined &&
      !(
        (journey.instance === "local" && journey.surface === "local-web") ||
        (hosted && isWebSurface(journey.surface)) ||
        (hosted && isApiSurface(journey.surface) && journey.browser !== undefined)
      )
    )
      problem(
        "an OAuth client signs in through the Local or a hosted dashboard, so it needs a browser journey or a hosted API journey that names its dashboard",
      );
    if (journey.limits !== undefined && journey.instance !== "local")
      problem("lower execute limits are settings of a Local instance");
    if (journey.catalog !== undefined && journey.instance !== "local")
      problem("a stand-in catalog feed is given to a Local instance");
    if (journey.leavesOut !== undefined && !hosted)
      problem(
        "only a Cloud or self-host journey leaves out the managed items those products provision in the background",
      );
    if (
      journey.olderData !== undefined &&
      journey.instance !== "local" &&
      journey.instance !== "self-host"
    )
      problem("only a Local or self-host instance starts on the data folder of an older version");
    if (isApiSurface(journey.surface) && journey.instance !== apiInstance[journey.surface])
      problem(`a ${journey.surface} journey needs the ${apiInstance[journey.surface]} instance`);
    if (journey.providerTokens !== undefined && journey.provider === undefined)
      problem("a token rule belongs to the journey's provider stand-in");
    for (const checkpoint of journey.checkpoints) {
      if (checkpoint.surface === undefined) continue;
      if (journey.surface !== "desktop")
        problem(`checkpoint ${checkpoint.id} names a surface; only desktop journeys do`);
      if (!known.has(`${checkpoint.surface} ${checkpoint.behavior}`))
        problem(`the feature map has no behavior ${checkpoint.behavior} on ${checkpoint.surface}`);
      prove(`${checkpoint.surface} ${checkpoint.behavior}`, journey.id);
    }
    if (journey.surface === "desktop") {
      if (journey.instance !== "desktop") problem("a desktop journey needs the desktop instance");
      if (
        journey.browser !== undefined &&
        journey.browser !== "local-web" &&
        (journey.signsInTo === undefined || hostedSurface[journey.signsInTo] !== journey.browser)
      )
        problem(
          "a desktop journey's browser shows the local dashboard, or the hosted server it signs in to",
        );
      for (const behavior of journey.proves)
        if (
          !journey.checkpoints.some(
            (checkpoint) =>
              checkpoint.behavior === behavior &&
              (checkpoint.surface === undefined || !known.has(`desktop ${behavior}`)),
          )
        )
          problem(
            known.has(`desktop ${behavior}`)
              ? `no checkpoint on the desktop shows ${behavior}`
              : `no checkpoint shows ${behavior}`,
          );
    } else if (journey.instance === "desktop" || journey.signsInTo !== undefined)
      problem(
        "only desktop journeys use the desktop instance or sign the desktop in to a hosted server",
      );
    else if (journey.browser !== undefined) {
      if (isApiSurface(journey.surface)) {
        if (apiPage[journey.surface] !== journey.browser)
          problem(`a ${journey.surface} journey shows its effect on ${apiPage[journey.surface]}`);
      } else if (journey.surface !== "cli")
        problem("only CLI and API journeys name a browser surface");
      else if (!hosted || hostedSurface[journey.instance as HostedInstance] !== journey.browser)
        problem(
          journey.browser === "local-web"
            ? "a CLI journey names a browser only on a self-host or Cloud instance (self-host-web or cloud-web), not local-web"
            : `a CLI journey in the ${journey.browser} browser needs the ${hostedInstanceOf[journey.browser]} instance, not ${journey.instance}`,
        );
      for (const checkpoint of isApiSurface(journey.surface) ? [] : journey.checkpoints) {
        if (!known.has(`${journey.browser} ${checkpoint.behavior}`))
          problem(`the feature map has no behavior ${checkpoint.behavior} on ${journey.browser}`);
        prove(`${journey.browser} ${checkpoint.behavior}`, journey.id);
      }
    } else if (isWebSurface(journey.surface)) {
      for (const behavior of journey.proves)
        if (!journey.checkpoints.some((checkpoint) => checkpoint.behavior === behavior))
          problem(`no checkpoint shows ${behavior}`);
      if (journey.instance === "none")
        problem("a browser journey needs a Local, service or hosted instance");
      if (journey.surface === "local-web" && hosted)
        problem("a local-web journey needs a Local instance or the service");
    } else if (journey.checkpoints.length > 0)
      problem(
        "only browser journeys have checkpoints; CLI, MCP and API journeys keep a transcript unless they name a browser",
      );
  }
  for (const entry of blocked) {
    const key = `${entry.surface} ${entry.behavior}`;
    if (!known.has(key))
      problems.push({
        journey: undefined,
        message: `blocked ${key} is not in the feature map; correct its behavior or surface, or remove it from the blocked lists in journeys/src/journeys`,
      });
    const provers = proven.get(key);
    if (provers !== undefined)
      problems.push({
        journey: undefined,
        message: `blocked ${key} also has a journey (${provers.join(", ")}); remove it from the blocked lists in journeys/src/journeys`,
      });
  }
  return problems;
};
