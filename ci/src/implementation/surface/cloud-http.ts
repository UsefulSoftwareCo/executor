import { HttpApi } from "effect/http-api";
import { ExecutorCloudApi } from "../../../../apps/hosted/cloud/src/contracts/api.ts";
import type { TypedOperation } from "../../contracts/surface.ts";
import { describeTyped } from "./served-http.ts";

export type DeclaredRoute = {
  readonly method: string;
  readonly path: string;
  readonly typed: TypedOperation;
};

export const cloudDeclaredRoutes = () => {
  const routes: Array<DeclaredRoute> = [];
  HttpApi.reflect(ExecutorCloudApi, {
    onGroup: () => undefined,
    onEndpoint: ({ group, endpoint }) => {
      routes.push({
        method: endpoint.method,
        path: endpoint.path,
        typed: describeTyped({ group: group.identifier, endpoint }),
      });
    },
  });
  const declared = Object.values(ExecutorCloudApi.groups).reduce(
    (count, group) => count + Object.keys(group.endpoints).length,
    0,
  );
  if (routes.length !== declared)
    throw new Error(
      `The cloud API declares ${declared} endpoints but ${routes.length} were described`,
    );
  return routes;
};
