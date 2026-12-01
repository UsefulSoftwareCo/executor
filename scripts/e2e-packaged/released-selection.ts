export const releasedFlavours = {
  "self-host": "selfHostApps",
  local: "localApps",
} as const;

export type ReleasedFlavour = keyof typeof releasedFlavours;

export const isReleasedFlavour = (name: string): name is ReleasedFlavour =>
  Object.hasOwn(releasedFlavours, name);

export const releasedKeys = (flavour: ReleasedFlavour, keys: Iterable<string>) =>
  [...keys].filter((key) => key.startsWith(releasedFlavours[flavour]));
