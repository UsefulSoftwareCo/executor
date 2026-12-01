import type { StoredSkill } from "./storage.ts";

export interface ServedSkills {
  readonly skills: ReadonlyArray<StoredSkill>;
  readonly replaced: ReadonlyArray<string>;
  readonly shadowed: ReadonlyArray<string>;
}

export const servedSkills = (
  generated: ReadonlyArray<StoredSkill>,
  packaged: ReadonlyArray<StoredSkill>,
  catalog: ReadonlyArray<StoredSkill>,
): ServedSkills => {
  const fixed = new Set(generated.map((skill) => skill.name));
  const fromCatalog = new Map<string, StoredSkill>();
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
