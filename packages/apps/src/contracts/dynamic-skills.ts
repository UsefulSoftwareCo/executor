/** Lazy skill loading, shaped like dynamic tools. Only skill reads call it. */
import type { Effect } from "effect";
import type { AppSkillSource } from "./skills.ts";

/**
 * `list` returns complete skills, including their files, added to the static catalog. Every
 * skill read calls it. Built-in loaders with a cache then read only the files that read needs, as
 * long as the callback leaves `files` alone. Names must not repeat across both catalogs.
 */
export interface DynamicSkills {
  readonly list: () => Effect.Effect<readonly AppSkillSource[], unknown>;
}
