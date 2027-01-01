import type { App } from "@executor-js/sdk";
import { Cause, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

const notFound = (cause: Cause.Cause<unknown>) =>
  Option.exists(
    Cause.findErrorOption(cause),
    (error) =>
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      error._tag === "AppNotFound",
  );

export const useDeletingApp = (
  id: string,
  app: App | undefined,
  result: AsyncResult.AsyncResult<unknown, unknown>,
): { readonly app: App; readonly gone: boolean } | undefined => {
  const [seen, setSeen] = useState<App>();
  if (app?.deleting === true && app.id !== seen?.id) setSeen(app);
  const deleting = app?.deleting === true ? app : seen?.id === id ? seen : undefined;
  if (deleting === undefined || (app !== undefined && app.deleting !== true)) return undefined;
  return { app: deleting, gone: AsyncResult.isFailure(result) && notFound(result.cause) };
};
