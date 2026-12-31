export interface WebhookOverflowLimits {
  readonly maxSaved: number;
  readonly maxSavedBytes: number;
  readonly keepMs: number;
  readonly perSecond: number;
  readonly atOnce: number;
  readonly backOffMs: ReadonlyArray<number>;
  readonly askMs: number;
  readonly saveMs: number;
  readonly replayMs: number;
  readonly countsMs: number;
}

const hour = 60 * 60_000;
export const defaultWebhookOverflowLimits: WebhookOverflowLimits = {
  maxSaved: 5_000,
  maxSavedBytes: 100_000_000,
  keepMs: 24 * hour,
  perSecond: 5,
  atOnce: 2,
  backOffMs: [10_000, 20_000, 40_000, 80_000, 120_000],
  askMs: 1_000,
  saveMs: 2_000,
  replayMs: 60_000,
  countsMs: 7 * 24 * hour,
};

export interface DeliveryName {
  readonly id: string;
  readonly app: string;
  readonly subscription: string;
}
export interface DeliveryToSave extends DeliveryName {
  readonly sealed: Uint8Array;
}

export const saveOutcomes = ["saved", "already-saved", "full"] as const;
export type SaveOutcome = (typeof saveOutcomes)[number];

export type ReplayOutcome =
  | { readonly kind: "answered"; readonly status: number }
  | { readonly kind: "refused" }
  | { readonly kind: "unclear" };

export interface SavedDeliveries {
  readonly subscription: string;
  readonly waiting: number;
  readonly oldest: number | null;
  readonly handled: number;
  readonly failed: number;
  readonly unclear: number;
  readonly expired: number;
}

export const savedDeliveriesPath = "/api/internal/saved-deliveries";
export const replayOutcomeHeader = "x-executor-replay";
export const webhookOverflowSetting = "EXECUTOR_WEBHOOK_OVERFLOW";
