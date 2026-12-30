// #region access
import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

// Anyone may post here; every other path needs a signed-in member of the organization.
export const access = Access.declare({ public: ["/webhooks/stripe"] });

export const StripeWebhook = HttpRouter.add(
  "POST",
  "/webhooks/stripe",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.text;
    yield* Effect.log(`received ${body.length} bytes`);
    return HttpServerResponse.text("ok");
  }).pipe(Effect.orDie),
);
// #endregion access
