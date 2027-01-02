import { Effect } from "effect";
import { overflowApiBinding, WebhookOverflow } from "./webhook-overflow-worker.ts";

interface Bindable {
  readonly bind: (
    template: TemplateStringsArray,
    ...args: ReadonlyArray<unknown>
  ) => (binding: { readonly bindings: ReadonlyArray<unknown> }) => Effect.Effect<void>;
}
export const bindWebhookOverflow = (api: { readonly workerName: unknown }) =>
  Effect.gen(function* () {
    const overflow = (yield* WebhookOverflow) as unknown as Bindable;
    yield* overflow.bind`${api}`({
      bindings: [{ type: "service", name: overflowApiBinding, service: api.workerName }],
    });
  });
