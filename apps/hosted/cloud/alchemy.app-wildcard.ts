import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Cloudflare from "alchemy/Cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Config, Effect } from "effect";

export default Alchemy.Stack(
  "executor-app-wildcard",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    if ((yield* Stage) !== "shared") return yield* Effect.die(new Error("Use the shared stage."));
    const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;
    const name = yield* Config.NonEmptyString("EXECUTOR_APP_DOMAIN_ZONE");
    const zone = yield* Cloudflare.Zone.findZoneByName({ accountId, name }).pipe(Effect.orDie);
    if (!zone) return yield* Effect.die(new Error(`Cloudflare zone ${name} is missing`));
    // external: a proxied wildcard needs some address. The Worker's route answers first, so this is a documentation one.
    yield* Cloudflare.DNS.Record("AppWildcard", {
      zoneId: zone.id,
      zoneName: name,
      name: `*.${name}`,
      type: "A",
      content: "192.0.2.1",
      proxied: true,
      ttl: "1",
    }).pipe(adopt(), retain());
  }),
);
