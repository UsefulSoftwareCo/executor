export const refreshKinds = ["held", "fails", "interrupted"] as const;
export type RefreshKind = (typeof refreshKinds)[number];

export interface GateStub {
  readonly pass: () => Promise<void>;
  readonly entered: () => Promise<void>;
  readonly open: () => Promise<void>;
}
export interface Gates {
  readonly getByName: (name: string) => GateStub;
}
