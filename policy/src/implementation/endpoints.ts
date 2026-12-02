import { entrypointScopes, type EntrypointScope } from "@executor-js/journeys";

export type Endpoint = {
  readonly id: string;
  readonly scope: EntrypointScope;
  readonly key: string;
  readonly claim: string;
};

const byCodePoint = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export const parseEntrypoints = (text: string): ReadonlyArray<Endpoint> =>
  text
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .flatMap((line) => {
      const scope = entrypointScopes.find((candidate) => line.startsWith(`${candidate} `));
      if (scope === undefined) return [];
      const rest = line.slice(scope.length + 1);
      const split = rest.indexOf("  ");
      const key = split === -1 ? rest : rest.slice(0, split);
      const claim = split === -1 ? "" : rest.slice(split + 2);
      return [{ id: `${scope} ${key}`, scope, key, claim }];
    })
    .toSorted((left, right) => byCodePoint(left.id, right.id));

export const renderEndpointIds = (endpoints: ReadonlyArray<Endpoint>): string =>
  [
    "export const endpointIds = [",
    ...endpoints.map((endpoint) => `  ${JSON.stringify(endpoint.id)},`),
    "] as const;",
    "",
    "export type EndpointId = (typeof endpointIds)[number];",
    "",
  ].join("\n");
