export interface StepPage {
  readonly url: () => string;
  readonly isSettled: () => Promise<boolean>;
  readonly untilSettled: () => Promise<void>;
  readonly untilHydrated: () => Promise<void>;
}

export interface StepWait {
  readonly step: string;
  readonly waitedMs?: number;
  readonly whileLoading?: string;
}

export interface StepGate {
  readonly page: StepPage;
  readonly productOrigin: () => string | undefined;
  readonly now: () => number;
  readonly record: (wait: StepWait) => void;
}

export type StepKind = "act" | "read" | "actWhileLoading" | "readWhileLoading";

const onProduct = (gate: StepGate) => {
  const url = gate.page.url();
  if (!url.startsWith("http")) return false;
  const origin = gate.productOrigin();
  return origin === undefined || new URL(url).origin === origin;
};

const rethrown = (what: string) => (error: unknown) => {
  throw new Error(`${what}: ${error instanceof Error ? error.message : String(error)}`);
};

const settledFirst = async (gate: StepGate, step: string) => {
  if (!onProduct(gate)) return;
  if (await gate.page.isSettled()) return;
  const start = gate.now();
  await gate.page.untilSettled().catch(rethrown("wait for the page to settle"));
  gate.record({ step, waitedMs: gate.now() - start });
};

const hydratedFirst = async (gate: StepGate, step: string, because: string) => {
  gate.record({ step, whileLoading: because });
  if (!onProduct(gate)) return;
  await gate.page.untilHydrated().catch(rethrown("wait for the page to hydrate"));
};

const before: Record<StepKind, (gate: StepGate, step: string, because: string) => Promise<void>> = {
  act: (gate, step) => settledFirst(gate, step),
  read: (gate, step) => settledFirst(gate, step),
  actWhileLoading: hydratedFirst,
  readWhileLoading: hydratedFirst,
};

export const runStep = async <A>(
  gate: StepGate,
  kind: StepKind,
  step: string,
  action: () => Promise<A>,
  because = "",
): Promise<A> => {
  await before[kind](gate, step, because);
  return action();
};
