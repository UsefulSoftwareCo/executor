import {
  entrypointKinds,
  surfaceNames,
  surfaces,
  type ClaimedEntrypoint,
  type Entrypoint,
  type FeatureMap,
  type Reach,
} from "../contracts/feature.ts";
import { allFeatures, byCodePoint, claimedEntrypoints, entrypointKey } from "./entrypoints.ts";

const code = (text: string) => `\`${text}\``;

const surfaceOrder = (reach: Reach) => surfaces.indexOf(reach.surface);

const entrypointOrder = (left: Entrypoint, right: Entrypoint) =>
  entrypointKinds.indexOf(left.kind) - entrypointKinds.indexOf(right.kind) ||
  byCodePoint(entrypointKey(left), entrypointKey(right));

const reachLines = (reach: Reach, index: number): ReadonlyArray<string> => {
  const label = `reach ${code(reach.surface)} ${index}`;
  return [
    `- ${label}: ${reach.steps.join(" › ")}`,
    ...reach.entrypoints
      .toSorted(entrypointOrder)
      .map((entrypoint) => `- ${label} ${entrypoint.kind}: ${code(entrypointKey(entrypoint))}`),
  ];
};

const claimedLines = (title: string, claimed: ReadonlyArray<ClaimedEntrypoint>) => [
  `- ${title}: ${claimed.length}`,
];

export const renderFeatureMap = (map: FeatureMap): string => {
  const features = allFeatures(map);
  const lines: Array<string> = [
    "# Executor features",
    "",
    "Generated from the feature map in `journeys/src/features` by `bun run features`. Do not edit it by hand.",
    "",
    "## Surfaces",
    "",
    ...surfaces.map((surface) => `- ${code(surface)}: ${surfaceNames[surface]}`),
    "",
    "## Counts",
    "",
    `- features: ${features.length}`,
    `- behaviors: ${features.reduce((total, feature) => total + feature.behaviors.length, 0)}`,
    ...surfaces.map(
      (surface) =>
        `- features on ${code(surface)}: ${features.filter((feature) => feature.reaches.some((reach) => reach.surface === surface)).length}`,
    ),
  ];
  const claimed = claimedEntrypoints(map);
  lines.push(
    ...claimedLines("claimed local web routes", claimed.webRoutes.local),
    ...claimedLines("claimed Cloud web routes", claimed.webRoutes.cloud),
    ...claimedLines("claimed self-host web routes", claimed.webRoutes["self-host"]),
    ...claimedLines("claimed docs routes", claimed.webRoutes.docs),
    ...claimedLines("claimed marketing routes", claimed.webRoutes.marketing),
    ...claimedLines("claimed local HTTP endpoints", claimed.http.local),
    ...claimedLines("claimed Cloud HTTP endpoints", claimed.http.cloud),
    ...claimedLines("claimed self-host HTTP endpoints", claimed.http["self-host"]),
    ...claimedLines("claimed CLI commands", claimed.cli),
    ...claimedLines("claimed MCP tools", claimed.mcpTools),
    ...claimedLines("claimed IPC channels", claimed.ipc),
  );
  for (const feature of features) {
    const reaches = feature.reaches
      .map((reach, authored) => ({ reach, authored }))
      .toSorted(
        (left, right) =>
          surfaceOrder(left.reach) - surfaceOrder(right.reach) || left.authored - right.authored,
      )
      .map(({ reach }) => reach);
    const onSurface = new Map<string, number>();
    const featureSurfaces = surfaces.filter((surface) =>
      feature.reaches.some((reach) => reach.surface === surface),
    );
    lines.push(
      "",
      `## ${feature.id}`,
      "",
      `- title: ${feature.title}`,
      `- summary: ${feature.summary}`,
      ...(feature.unsure === undefined ? [] : [`- unsure: ${feature.unsure}`]),
      `- surfaces: ${featureSurfaces.map(code).join(", ")}`,
    );
    for (const reach of reaches) {
      const index = (onSurface.get(reach.surface) ?? 0) + 1;
      onSurface.set(reach.surface, index);
      lines.push(...reachLines(reach, index));
    }
    for (const behavior of feature.behaviors) {
      const label = `behavior ${code(behavior.id)}`;
      lines.push(`- ${label} ${behavior.outcome}: ${behavior.observed}`);
      lines.push(`- ${label} proof: ${behavior.proof}`);
      if (behavior.surfaces !== undefined)
        lines.push(`- ${label} only on: ${behavior.surfaces.map(code).join(", ")}`);
    }
  }
  return `${lines.join("\n")}\n`;
};
