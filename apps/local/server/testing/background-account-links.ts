import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Layer } from "effect";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundCrypto,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { localActor, localResourceLifecycle } from "../src/implementation/app-accounts.ts";
import { openStorage } from "../src/implementation/storage.ts";

const linked: ReadonlyArray<{
  readonly name: string;
  readonly provider?: "earlier";
  readonly owner?: string;
  readonly subject?: string;
}> = [
  { name: "outdated", provider: "earlier" },
  { name: "current" },
  { name: "removed" },
  { name: "elsewhere", owner: "someone" },
  { name: "guests", subject: "guest" },
];

export const localAccountLinks = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const { storage, sql } = yield* openStorage(yield* files.makeTempDirectoryScoped());
  const { executor, connect, disconnect, chosen } = yield* backgroundApps({
    owner: "local",
    storage,
  });
  for (const [index, account] of linked.entries()) {
    const { name, subject: other } = account;
    yield* connect(name, account);
    for (const [requirement, subject] of other === undefined
      ? [
          ["team", null],
          ["own", localActor],
        ]
      : [["own", other]])
      yield* sql`insert into local_app_account_links
        (app, requirement, subject, account, created_at)
        values (${backgroundApp}, ${requirement}, ${subject}, ${accountOf(name)},
          ${new Date(index)})`;
  }
  yield* disconnect("removed");
  const hooks = localResourceLifecycle(Effect.succeed(executor), sql);
  return {
    app: yield* hooks.appLinks({ app: backgroundApp }),
    user: yield* hooks.userLinks({ app: backgroundApp, subject: localActor }),
    chosen: yield* chosen(hooks, { actor: localActor }),
  };
}).pipe(Effect.provide(Layer.mergeAll(backgroundCrypto, NodeServices.layer)));
