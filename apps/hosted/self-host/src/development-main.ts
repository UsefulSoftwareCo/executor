import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { Effect } from "effect";
import { main } from "./main.ts";
import { SelfHostPageBuilds } from "./implementation/apps-host-bun.ts";

BunRuntime.runMain(main.pipe(Effect.provideService(SelfHostPageBuilds, "unconfined")));
