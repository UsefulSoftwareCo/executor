import { type Context, Effect } from "effect";
import {
  AppId,
  OwnerId,
  StorageError,
  VersionId,
} from "../../../../packages/sdk/src/contracts/shared.ts";
import { VersionNotFound } from "../../../../packages/sdk/src/contracts/version.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { activateApp } from "../src/implementation/apps.ts";

const app = AppId.make("app_missing_version");
const version = VersionId.make("dpl_never_kept");
const reads: Array<string> = [];
const executor = {
  apps: {
    source: () => {
      reads.push("source");
      return Effect.fail(new VersionNotFound({ app, version }));
    },
    list: () => {
      reads.push("list");
      return Effect.fail(new StorageError({}));
    },
  },
};

Effect.runPromise(
  activateApp(OwnerId.make("org_one"), app, version, VersionId.make("dpl_stale")).pipe(
    Effect.provideService(
      HostedExecutor,
      Effect.succeed(executor) as unknown as Context.Service.Shape<typeof HostedExecutor>,
    ),
    Effect.flip,
    Effect.map((error) => ({
      tag: (error as { readonly _tag: string })._tag,
      status: (error as { readonly status?: number }).status ?? null,
      reads,
    })),
  ) as Effect.Effect<unknown>,
).then((observed) => console.log(JSON.stringify(observed)));
