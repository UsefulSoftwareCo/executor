import { Effect } from "effect";
import type { Executor } from "../contracts/executor.ts";

export const DescribedAppList: unique symbol = Symbol.for("@executor-js/apps-host/AppList");

export const shownApp = (executor: Executor, input: Parameters<Executor["apps"]["get"]>[0]) =>
  Effect.flatMap(executor.apps.get(input), (app) =>
    app.activeVersion !== null || !(DescribedAppList in executor)
      ? Effect.succeed(app)
      : Effect.map(
          executor.apps.list({
            ids: [app.id],
            ...(input.owner === undefined ? {} : { owner: input.owner }),
          }),
          (apps) => apps.find((listed) => listed.id === app.id) ?? app,
        ),
  );
