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
