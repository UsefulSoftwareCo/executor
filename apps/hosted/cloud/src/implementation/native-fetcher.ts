import type { Fetcher } from "@cloudflare/workers-types";
import { Schema } from "effect";

export const NativeFetcher = Schema.declare(
  (value): value is Pick<Fetcher, "fetch"> =>
    typeof value === "object" &&
    value !== null &&
    "fetch" in value &&
    typeof value.fetch === "function",
);
