export interface MachineBindings {
  readonly ON_CLOUDFLARE?: boolean;
  readonly WAKES?: unknown;
  readonly STARTS?: unknown;
  readonly LOADED_APPS_LIMIT?: number;
}

export const missingMachineBindings = (env: MachineBindings): ReadonlyArray<string> =>
  env.ON_CLOUDFLARE === true
    ? []
    : [
        env.WAKES === undefined ? "WAKES" : undefined,
        env.STARTS === undefined ? "STARTS" : undefined,
        env.LOADED_APPS_LIMIT === undefined ? "LOADED_APPS_LIMIT" : undefined,
      ].filter((name) => name !== undefined);

export const requireMachineBindings = (env: MachineBindings): void => {
  const missing = missingMachineBindings(env);
  if (missing.length > 0)
    throw new Error(
      `The app host is missing ${missing.join(", ")}. Every host but Cloudflare binds them; Cloudflare's own Workers set ON_CLOUDFLARE to say it leaves them out on purpose.`,
    );
};
