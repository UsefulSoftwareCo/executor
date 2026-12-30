// #region routed
import { Accounts, Provider, Settings, Webhooks } from "apps";
import { Cron, Effect, Layer, Schema } from "effect";

const X = Provider.oauth2({
  name: "X",
  authorizationUrl: "https://x.com/i/oauth2/authorize",
  tokenUrl: "https://api.x.com/2/oauth2/token",
  scopes: ["dm.read", "users.read", "offline.access"],
  hosts: ["api.x.com"],
});

export const accounts = Accounts.declare({ user: { x: X } });

const settings = Settings.declare({
  X_CLIENT_SECRET: Settings.secret("X OAuth 2.0 client secret", {
    description: "X signs its CRC answers and deliveries with this.",
  }),
});

const Delivery = Schema.fromJsonString(
  Schema.Struct({ data: Schema.Struct({ filter: Schema.Struct({ user_id: Schema.String }) }) }),
);

// X sends every member's events to the app's one webhook and signs with the app's own secret,
// so the app has one address, and route names which linked account a delivery is for.
export const DirectMessages = Webhooks.make({
  account: accounts.user.x,
  path: "/webhooks/x",
  state: Schema.Struct({ subscriptionId: Schema.String }),
  signature: Webhooks.hmacSha256({
    header: "x-twitter-webhooks-signature",
    prefix: "sha256=",
    encoding: "base64",
  }),
  secret: settings.X_CLIENT_SECRET,
  handshake: Webhooks.xCrc,
  route: ({ body }) =>
    Effect.map(Schema.decodeUnknownEffect(Delivery)(new TextDecoder().decode(body)), (delivery) => [
      delivery.data.filter.user_id,
    ]),
  register: () => Effect.succeed({ subscriptionId: "the member's subscription at X" }),
  unregister: () => Effect.void,
  renew: {
    cron: Cron.parseUnsafe("0 0 * * * *", "UTC"),
    run: ({ state }) => Effect.succeed(state),
  },
  handle: ({ account }) => Effect.log(`a direct message for ${account.userId}`),
});

export const app = Layer.mergeAll(DirectMessages);
// #endregion routed
