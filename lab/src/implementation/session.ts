import type { EgressGuard } from "./egress.ts";
import type { Tripwires } from "./tripwires.ts";

export interface LabSession {
  readonly seed: number;
  readonly t0: number;
  readonly templateDirectory: string;
  readonly emptyCluster: string;
  readonly egress: EgressGuard;
  readonly tripwires: Tripwires;
  readonly misuse: Array<string>;
}

const key = Symbol.for("executor.lab.session");

export const installSession = (session: LabSession) => {
  Object.defineProperty(globalThis, key, { value: session, configurable: true });
  return session;
};

export const currentSession = (): LabSession | undefined =>
  (globalThis as { [key]?: LabSession })[key];

export const requireSession = () => {
  const session = currentSession();
  if (session === undefined)
    throw new Error(
      "The lab session is not installed. Run tests through `bun run test`, whose vitest configuration loads lab/src/vitest/setup.ts.",
    );
  return session;
};
