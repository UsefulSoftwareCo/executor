export interface StandInOpState {
  readonly version: string;
  readonly app:
    | "unlocked"
    | "locked"
    | "closed"
    | "declines"
    | "asks"
    | "approves-only-the-open-question";
  readonly accounts: ReadonlyArray<{
    readonly url: string;
    readonly email: string;
    readonly user_uuid: string;
  }>;
  readonly services: ReadonlyArray<{
    readonly token: string;
    readonly vaults: ReadonlyArray<string>;
  }>;
  readonly vaults: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly account: string;
    readonly items: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly fields: ReadonlyArray<{
        readonly id: string;
        readonly type: string;
        readonly label: string;
        readonly section?: { readonly id: string; readonly label?: string };
        readonly value?: string;
      }>;
    }>;
  }>;
}

export interface StandInOpCommand {
  readonly args?: ReadonlyArray<string>;
  readonly signIn?: string;
  readonly leaked?: ReadonlyArray<string>;
  readonly question?: "open" | "declined";
}
