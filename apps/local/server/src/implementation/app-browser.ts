import { HttpApiBuilder } from "effect/http-api";
import type { Executor } from "@executor-js/sdk/core";
import type { SqlClient } from "effect/sql";
import { DashboardApi } from "../contracts/dashboard.ts";
import { linkedOperation } from "./app-accounts.ts";
import type { OnePassword } from "./one-password.ts";
import { savedCatalog } from "./saved-catalog.ts";

export const localSkills = (sql: SqlClient.SqlClient, executor: Executor): Executor["skills"] => {
  const linked = linkedOperation(sql, executor);
  return {
    bundle: linked(executor.skills.bundle),
    list: linked(executor.skills.list),
    open: linked(executor.skills.open),
    read: linked(executor.skills.read),
  };
};

export const localAppBrowserHandlers = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  onePassword: OnePassword,
) => {
  const saved = savedCatalog(executor, onePassword);
  const { bundle, list, read } = executor.skills;
  const skills = localSkills(sql, {
    ...executor,
    skills: {
      ...executor.skills,
      bundle: (input) => saved(input, (options) => bundle(input, options)),
      list: (input) => saved(input, (options) => list(input, options)),
      read: (input) => saved(input, () => read(input)),
    },
  });
  return HttpApiBuilder.group(DashboardApi, "appBrowser", (handlers) =>
    handlers
      .handle("skillBundle", ({ params, query }) => skills.bundle({ ...params, ...query }))
      .handle("skills", ({ params, query }) => skills.list({ ...params, ...query }))
      .handle("skill", ({ params, query }) => skills.read({ ...params, ...query })),
  );
};
