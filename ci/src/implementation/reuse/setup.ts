import { reuseStore, type Place } from "./results.ts";

export const checkout = (): Place => ({ root: process.cwd(), store: reuseStore() });

export const alwaysInFull = (args: ReadonlyArray<string>, env = process.env) =>
  args.includes("--fresh") || (env.CI !== undefined && !["", "0", "false"].includes(env.CI));
