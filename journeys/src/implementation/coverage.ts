import { surfaceNames, surfaces, type FeatureMap } from "../contracts/feature.ts";
import { isApiSurface, type Blocked, type Journey } from "../contracts/journey.ts";
import { byCodePoint } from "./entrypoints.ts";
import { behaviorsOnSurfaces } from "./journey-check.ts";

const code = (text: string) => `\`${text}\``;

const table = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) => {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (cells: ReadonlyArray<string>) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`;
  return [line(header), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)];
};

const journeyCoverage = (
  map: FeatureMap,
  journeys: ReadonlyArray<Journey>,
  blocked: ReadonlyArray<Blocked>,
) => {
  const entries = behaviorsOnSurfaces(map);
  const proving = (surface: string, id: string) =>
    journeys
      .filter((journey) =>
        journey.surface === surface
          ? journey.proves.some((behavior) => behavior === id)
          : journey.checkpoints.some(
              (checkpoint) =>
                checkpoint.behavior === id &&
                (checkpoint.surface === surface ||
                  (journey.browser === surface &&
                    !isApiSurface(journey.surface) &&
                    journey.surface !== "desktop")),
            ),
      )
      .map((journey) => journey.id)
      .toSorted(byCodePoint);
  const blocking = (surface: string, id: string) =>
    blocked.find((entry) => entry.surface === surface && entry.behavior === id);
  const rows: Array<ReadonlyArray<string>> = [];
  const sections: Array<string> = [];
  for (const surface of surfaces) {
    const here = entries
      .filter((entry) => entry.surface === surface)
      .toSorted((left, right) => byCodePoint(left.id, right.id));
    const covered = here.filter((entry) => proving(surface, entry.id).length > 0).length;
    const stuck = here.filter((entry) => blocking(surface, entry.id) !== undefined).length;
    rows.push([
      code(surface),
      String(here.length),
      String(covered),
      String(stuck),
      String(here.length - covered - stuck),
    ]);
    sections.push(`## ${code(surface)}: ${surfaceNames[surface]}`, "");
    for (const entry of here) {
      const ids = proving(surface, entry.id);
      const stop = blocking(surface, entry.id);
      const state =
        ids.length > 0
          ? `journey ${ids.map(code).join(", ")}`
          : stop !== undefined
            ? `blocked: ${stop.seam}`
            : "none";
      sections.push(`- ${code(entry.id)} (${entry.behavior.outcome}): ${state}`);
    }
    sections.push("");
  }
  return { rows, sections };
};

export const renderCoverageCounts = (
  map: FeatureMap,
  journeys: ReadonlyArray<Journey>,
  blocked: ReadonlyArray<Blocked>,
): string =>
  table(
    ["Surface", "Behaviors", "With a journey", "Blocked", "Without"],
    journeyCoverage(map, journeys, blocked).rows,
  ).join("\n");

export const renderCoverage = (
  map: FeatureMap,
  journeys: ReadonlyArray<Journey>,
  blocked: ReadonlyArray<Blocked>,
): string =>
  [
    "# Journey coverage",
    "",
    "Generated from `journeys/src/journeys` and the feature map by `bun run features`, which prints the totals. Do not edit it by hand.",
    "",
    ...journeyCoverage(map, journeys, blocked).sections,
  ].join("\n");
