import { retain } from "alchemy/RemovalPolicy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Duration, Effect, Option } from "effect";
import { testStage } from "./stage.ts";

export const HeldAppData = Cloudflare.R2.Bucket(
  "HeldAppData",
  testStage.pipe(
    Effect.map((stage) => ({
      forceDestroy: Option.isSome(stage),
      lifecycleRules: [
        {
          id: "expire",
          deleteObjectsTransition: {
            condition: { type: "Age" as const, maxAge: Duration.toSeconds("30 days") },
          },
        },
      ],
    })),
    Effect.orDie,
  ),
).pipe(retain(testStage.pipe(Effect.map(Option.isNone), Effect.orDie)));
