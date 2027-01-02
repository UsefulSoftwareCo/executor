export const resultsDirectory = process.env.LAB_RESULTS_DIR ?? ".lab/results";
export const resultFile = `${resultsDirectory}/run.json`;
export const tripwireDirectory = `${resultsDirectory}/tripwires`;

const day = 24 * 60 * 60_000;
const t0Base = Date.UTC(2026, 0, 1);

export const t0FromSeed = (seed: number) => {
  const mixed = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  return t0Base + (mixed % 3653) * day + ((Math.imul(mixed, 0xc2b2ae35) >>> 0) % 86_400) * 1_000;
};

export const testInclude = [
  "lab/test/**/*.test.ts",
  "{apps,packages,ci,journeys}/**/test/**/*.test.ts",
];

export const hostedTestInclude = [
  "apps/hosted/**/test/hosted/**/*.test.ts",
  "lab/test/hosted/**/*.test.ts",
];

export const authorTestExclude = [
  "packages/apps-next/example/**",
  "packages/apps-next/template/**",
  "packages/apps-next/skills/app-authoring/samples/**",
  "packages/apps-next/test-apps/**",
];

declare module "vitest" {
  export interface ProvidedContext {
    labSeed: number;
    labT0: number;
    labTemplate: string;
    labEmptyCluster: string;
  }
}
