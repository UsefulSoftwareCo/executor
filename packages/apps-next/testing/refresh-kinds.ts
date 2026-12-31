export const refreshKinds = ["held", "stuck", "fails", "interrupted"] as const;
export type RefreshKind = (typeof refreshKinds)[number];

export interface GateStub {
  readonly pass: () => Promise<void>;
  readonly entered: () => Promise<void>;
  readonly open: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly stopped: () => Promise<void>;
  readonly meet: (all: number) => Promise<void>;
  readonly passes: () => Promise<number>;
}
export interface Gates {
  readonly getByName: (name: string) => GateStub;
}
