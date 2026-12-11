import {
  entrypointScopes,
  unclaimedKinds,
  type ClaimedEntrypoints,
  type EntrypointScope,
  type FeatureId,
  type Unclaimed,
} from "@executor-js/journeys";
import type { SurfaceFile } from "../../contracts/surface.ts";
import { textFile } from "./files.ts";
import { sortLines } from "./schema-lines.ts";

export type ServedEntrypoints = Readonly<Record<EntrypointScope, ReadonlyArray<string>>>;

const claimedByScope = (
  claimed: ClaimedEntrypoints,
): Record<EntrypointScope, ReadonlyMap<string, ReadonlyArray<FeatureId>>> => {
  const index = (list: ClaimedEntrypoints["cli"]) =>
    new Map(list.map((entry) => [entry.key, entry.features]));
  return {
    "web local": index(claimed.webRoutes.local),
    "web cloud": index(claimed.webRoutes.cloud),
    "web self-host": index(claimed.webRoutes["self-host"]),
    "web docs": index(claimed.webRoutes.docs),
    "web marketing": index(claimed.webRoutes.marketing),
    "http local": index(claimed.http.local),
    "http cloud": index(claimed.http.cloud),
    "http self-host": index(claimed.http["self-host"]),
    cli: index(claimed.cli),
    mcp: index(claimed.mcpTools),
    ipc: index(claimed.ipc),
  };
};

export const joinFeatureMap = (
  served: ServedEntrypoints,
  claimed: ClaimedEntrypoints,
  unclaimed: ReadonlyArray<Unclaimed>,
): {
  file: SurfaceFile;
  problems: ReadonlyArray<string>;
  unclaimedServed: ReadonlyArray<string>;
} => {
  const claims = claimedByScope(claimed);
  const problems: Array<string> = [];
  const unclaimedServed: Array<string> = [];
  const lines: Array<string> = [];
  const excluded = new Map<string, Unclaimed>();
  for (const entry of unclaimed) {
    const id = `${entry.scope} ${entry.key}`;
    if (excluded.has(id)) problems.push(`journeys/src/unclaimed.ts lists ${id} twice`);
    excluded.set(id, entry);
  }
  for (const scope of entrypointScopes) {
    const keys = new Set(served[scope]);
    for (const [key, features] of claims[scope])
      if (!keys.has(key))
        problems.push(
          `${features.join(", ")} claims ${scope} ${key}, which the product does not serve`,
        );
    for (const key of keys) {
      const id = `${scope} ${key}`;
      const features = claims[scope].get(key);
      const exclusion = excluded.get(id);
      if (features !== undefined && exclusion !== undefined)
        problems.push(`${id} is claimed by ${features.join(", ")} and also listed as unclaimed`);
      if (features !== undefined) lines.push(`${id}  ${features.join(", ")}`);
      else if (exclusion !== undefined)
        lines.push(`${id}  not a feature, ${exclusion.kind}: ${exclusion.reason}`);
      else {
        unclaimedServed.push(id);
        problems.push(
          `${id} is served but no feature claims it; claim it in a feature or list it in journeys/src/unclaimed.ts with its reason`,
        );
      }
    }
    for (const [id] of excluded)
      if (id.startsWith(`${scope} `) && !keys.has(id.slice(scope.length + 1)))
        problems.push(`journeys/src/unclaimed.ts lists ${id}, which the product does not serve`);
  }
  const file = textFile(
    "entrypoints.txt",
    [
      "Every entrypoint the snapshots enumerate, joined to the feature map: the features that claim it, or why none does.",
      "Scopes: web routes per web app, HTTP routes per server (every host and role host of that server together),",
      "CLI command paths, MCP tool names and desktop IPC channels. Reasons for unclaimed entries are listed in",
      "journeys/src/unclaimed.ts, one of these kinds:",
      ...Object.entries(unclaimedKinds).map(([kind, meaning]) => `  ${kind}: ${meaning}.`),
    ],
    sortLines(lines),
  );
  return { file, problems: problems.toSorted(), unclaimedServed: unclaimedServed.toSorted() };
};
