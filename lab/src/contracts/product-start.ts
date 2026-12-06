export const productStartFileVariable = "JOURNEY_START_RECORD";

export type CloudStartPhases = {
  readonly templateMs: number;
  readonly standInsMs: number;
  readonly postgresMs: number;
  readonly prepareMs: number;
  readonly planMs: number;
  readonly readyMs: number;
};

export type SelfHostStartPhases = {
  readonly imageMs: number;
  readonly registryMs: number;
};

export type ProductStart = {
  readonly startedAt: number;
  readonly readyAt: number;
  readonly cloud?: CloudStartPhases;
  readonly "self-host"?: SelfHostStartPhases;
};

export const productStartMs = (start: ProductStart) => start.readyAt - start.startedAt;
