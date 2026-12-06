import { proofLimits } from "./proof-store.ts";

export type OutputLimit = {
  readonly output: string;
  readonly limit: number;
  readonly unit: "bytes" | "characters" | "files" | "jobs";
  readonly enforcedBy: string;
};

export const outputLimits = {
  manifestBytes: {
    output: "the proof manifest",
    limit: proofLimits.maxManifestBytes,
    unit: "bytes",
    enforcedBy: "the proof store, which refuses a larger manifest with 413",
  },
  bundleFiles: {
    output: "a proof bundle's files",
    limit: proofLimits.maxFiles,
    unit: "files",
    enforcedBy: "the proof store, which refuses a bundle with more files with 413",
  },
  bundleBytes: {
    output: "a proof bundle's bytes",
    limit: proofLimits.maxBundleBytes,
    unit: "bytes",
    enforcedBy: "the proof store, which refuses a larger bundle with 413",
  },
  fileBytes: {
    output: "one file or pack in a proof bundle",
    limit: proofLimits.maxFileBytes,
    unit: "bytes",
    enforcedBy: "the proof store, which refuses a larger file with 413",
  },
  commentCharacters: {
    output: "the proof comment on a pull request",
    limit: 65_536,
    unit: "characters",
    enforcedBy: "GitHub, which refuses a longer comment body with 422",
  },
  statusDescription: {
    output: "a commit status description",
    limit: 140,
    unit: "characters",
    enforcedBy: "GitHub, which cuts or refuses a longer description",
  },
  jobSummaryBytes: {
    output: "a job step's summary",
    limit: 1024 * 1024,
    unit: "bytes",
    enforcedBy: "GitHub Actions, which drops a larger step summary",
  },
  jobOutputBytes: {
    output: "the plan job's outputs (the journey and admission matrices)",
    limit: 1024 * 1024,
    unit: "bytes",
    enforcedBy: "GitHub Actions, which fails a job whose outputs are larger",
  },
  matrixJobs: {
    output: "the jobs of one matrix",
    limit: 256,
    unit: "jobs",
    enforcedBy: "GitHub Actions, which refuses a larger matrix",
  },
} as const satisfies Record<string, OutputLimit>;

export const outputWarnShare = 0.7;

export const manifestBoundBytes = {
  fixed: 700_000,
  perEvidenceItem: 2_000,
  perFeature: 2_200,
} as const;

export const manifestBoundOf = (counts: {
  readonly evidenceItems: number;
  readonly features: number;
}) =>
  manifestBoundBytes.fixed +
  manifestBoundBytes.perEvidenceItem * counts.evidenceItems +
  manifestBoundBytes.perFeature * counts.features;

export const bundledReportBytes = 8 * 1024 * 1024;

const clipStrings = (value: unknown, characters: number): unknown =>
  typeof value === "string"
    ? value.length <= characters
      ? value
      : `${value.slice(0, characters - 1)}…`
    : Array.isArray(value)
      ? value.map((entry) => clipStrings(entry, characters))
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, clipStrings(entry, characters)]),
          )
        : value;

export const boundedReportOf = (value: unknown) => {
  for (const characters of [Number.POSITIVE_INFINITY, 400, 120, 40]) {
    const text = JSON.stringify(clipStrings(value, characters));
    if (Buffer.byteLength(text) <= bundledReportBytes) return text;
  }
  return JSON.stringify({
    cut: `the report was larger than ${bundledReportBytes} bytes with every text cut to 40 characters; the run's gate-report artifact holds it whole`,
  });
};
