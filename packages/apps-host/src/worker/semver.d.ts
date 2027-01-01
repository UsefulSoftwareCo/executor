declare module "semver/functions/satisfies.js" {
  const satisfies: (version: string, range: string) => boolean;
  export default satisfies;
}

declare module "semver/ranges/valid.js" {
  const validRange: (range: string) => string | null;
  export default validRange;
}

declare module "semver/ranges/max-satisfying.js" {
  const maxSatisfying: (versions: ReadonlyArray<string>, range: string) => string | null;
  export default maxSatisfying;
}

declare module "semver/functions/compare.js" {
  const compare: (left: string, right: string) => -1 | 0 | 1;
  export default compare;
}

declare module "semver/functions/major.js" {
  const major: (version: string) => number;
  export default major;
}

declare module "semver/functions/valid.js" {
  const valid: (version: string) => string | null;
  export default valid;
}
