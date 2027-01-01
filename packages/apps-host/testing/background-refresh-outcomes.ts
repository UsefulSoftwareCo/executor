export interface Crowded {
  readonly listed: ReadonlyArray<string>;
  readonly refreshes: number;
  readonly endedEarly: number;
  readonly logs: ReadonlyArray<string>;
  readonly refreshed: string;
}
export interface FromTransaction {
  readonly listed: string;
  readonly began: boolean;
  readonly refreshes: number;
  readonly refreshed: string;
}
export interface FromHeldTransaction extends FromTransaction {
  readonly beganWhileOpen: boolean;
}
export interface RefreshOutcomes {
  readonly apart: {
    readonly besideEnded: boolean;
    readonly ownEndedEarly: boolean;
    readonly ownEnded: boolean;
    readonly ownRefreshed: string;
  };
  readonly settled: {
    readonly failed: boolean;
    readonly interrupted: boolean;
    readonly severalEndedEarly: boolean;
    readonly severalEnded: boolean;
    readonly severalRefreshed: string;
  };
  readonly transactions: {
    readonly committed: FromTransaction;
    readonly rolledBack: FromTransaction;
    readonly heldThenCommitted: FromHeldTransaction;
    readonly heldThenRolledBack: FromHeldTransaction;
  };
  readonly atOnce: { readonly plain: Crowded; readonly prefixed: Crowded };
  readonly noted: {
    readonly stopped: boolean;
    readonly listed: string;
    readonly refreshes: number;
    readonly otherCopy: number;
    readonly otherBuild: number;
    readonly otherBuildAgain: number;
  };
  readonly cutOff: { readonly cutEnded: boolean; readonly nextEnded: boolean };
}
export const reportMark = "background refreshes: ";
