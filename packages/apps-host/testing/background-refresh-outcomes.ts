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
  readonly cutOff: { readonly cutEnded: boolean; readonly nextEnded: boolean };
}
export const reportMark = "background refreshes: ";
