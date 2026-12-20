import type { Effect } from "effect";
import type {
  AccountConnectionRefused,
  AccountConnectionTargetChanged,
  AccountId,
  AppId,
  OwnerId,
  StorageError,
} from "@executor-js/sdk/core";

export type LinkAuthority = (input: {
  readonly connection: string | null;
  readonly app: { readonly id: AppId; readonly owner: OwnerId };
  readonly requirement: string;
  readonly scope: "user" | "app";
  readonly subject: string;
  readonly account: { readonly id: AccountId; readonly owner: OwnerId };
}) => Effect.Effect<void, StorageError | AccountConnectionRefused | AccountConnectionTargetChanged>;
