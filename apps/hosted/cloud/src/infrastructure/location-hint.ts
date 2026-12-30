import { AlchemyContext } from "alchemy";
import type { DurableObjectLocationHint } from "@cloudflare/workers-types";
import { Config, Effect, Option } from "effect";

const regionToHint = (region: string): DurableObjectLocationHint | undefined => {
  const normalized = region.toLowerCase();
  if (normalized.includes("us-east") || normalized.includes("ca-central")) return "enam";
  if (normalized.includes("us-west") || normalized.includes("ca-west")) return "wnam";
  if (normalized.includes("eu-west") || normalized.includes("eu-north")) return "weur";
  if (normalized.includes("eu-central") || normalized.includes("eu-south")) return "eeur";
  if (normalized.includes("ap-southeast-2") || normalized.includes("ap-southeast-4")) return "oc";
  if (normalized.includes("ap-")) return "apac";
  if (normalized.includes("sa-")) return "sam";
  if (normalized.includes("me-")) return "me";
  if (normalized.includes("af-")) return "afr";
  return undefined;
};

export const doLocationHintBinding = Effect.gen(function* () {
  if ((yield* AlchemyContext).dev) return {};
  const region = yield* Config.NonEmptyString("CLOUD_PLACEMENT_REGION").pipe(Config.option);
  const hint = Option.isSome(region) ? regionToHint(region.value) : undefined;
  return hint === undefined ? {} : { EXECUTOR_DO_LOCATION_HINT: hint };
});

const validHints = new Set<string>([
  "wnam",
  "enam",
  "sam",
  "weur",
  "eeur",
  "apac",
  "oc",
  "afr",
  "me",
]);

export const doLocationHintFromEnv = (
  env: Record<string, unknown>,
): { readonly locationHint: DurableObjectLocationHint } | undefined => {
  const raw = env["EXECUTOR_DO_LOCATION_HINT"];
  return typeof raw === "string" && validHints.has(raw)
    ? { locationHint: raw as DurableObjectLocationHint }
    : undefined;
};
