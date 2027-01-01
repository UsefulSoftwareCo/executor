import { AppSkillMetadata, AppSkillName } from "@executor-js/sdk/core";
import { Schema } from "effect";
import type { StoredSkill } from "./storage.ts";

export interface CatalogSkill extends StoredSkill {
  readonly paths: ReadonlyArray<string>;
  readonly digests: unknown;
  readonly failure?: string | undefined;
}

export type ServedSkill = StoredSkill & Partial<CatalogSkill>;

export interface ServedSkills {
  readonly skills: ReadonlyArray<ServedSkill>;
  readonly replaced: ReadonlyArray<string>;
  readonly shadowed: ReadonlyArray<string>;
}

export const servedSkills = (
  generated: ReadonlyArray<StoredSkill>,
  packaged: ReadonlyArray<StoredSkill>,
  catalog: ReadonlyArray<CatalogSkill>,
): ServedSkills => {
  const fixed = new Set(generated.map((skill) => skill.name));
  const fromCatalog = new Map<string, CatalogSkill>();
  const shadowed: Array<string> = [];
  for (const skill of catalog) {
    if (fixed.has(skill.name)) {
      if (!shadowed.includes(skill.name)) shadowed.push(skill.name);
      continue;
    }
    if (!fromCatalog.has(skill.name)) fromCatalog.set(skill.name, skill);
  }
  const kept = packaged.filter((skill) => !fromCatalog.has(skill.name));
  const replaced = [
    ...new Set(packaged.filter((skill) => fromCatalog.has(skill.name)).map((skill) => skill.name)),
  ];
  return { skills: [...generated, ...kept, ...fromCatalog.values()], replaced, shadowed };
};

const isName = Schema.is(AppSkillName);
const isMetadata = Schema.is(AppSkillMetadata);

export const skillFault = ({ name, description }: Pick<StoredSkill, "name" | "description">) => {
  if (isMetadata({ name, description })) return undefined;
  if (!isName(name))
    return "its name is not 1 to 64 lowercase letters and digits separated by single hyphens";
  return description.trim() === ""
    ? "it has no description"
    : `its description has ${[...description].length} characters, and at most 1024 are allowed`;
};

export interface LeftOutSkill {
  readonly name: string;
  readonly reason: string;
}

export const usableSkills = <S extends StoredSkill>(skills: ReadonlyArray<S>) => {
  const usable: Array<S> = [];
  const leftOut: Array<LeftOutSkill> = [];
  for (const skill of skills) {
    const fault = skillFault(skill);
    if (fault === undefined) usable.push(skill);
    else
      leftOut.push({
        name: skill.name,
        reason: `The skill “${skill.name.slice(0, 80)}” is left out: ${fault}. Correct the header of its SKILL.md and deploy the app again.`,
      });
  }
  return { usable, leftOut };
};

export const inNameOrder = <S extends Pick<StoredSkill, "name">>(
  skills: ReadonlyArray<S>,
): ReadonlyArray<S> => skills.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

export const skillsRevision = (skills: ReadonlyArray<ServedSkill>): string =>
  JSON.stringify(
    skills.map(({ paths: _paths, digests, failure: _failure, ...skill }) =>
      digests === undefined ? skill : { ...skill, files: digests },
    ),
  );
