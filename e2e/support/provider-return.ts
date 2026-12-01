import { Effect } from "effect";
import { replaceResponses } from "./browser-responses.ts";

export const returnProviderRedirectsToServer = (input: {
  readonly provider: string;
  readonly callback: string;
  readonly server: string;
}) =>
  Effect.gen(function* () {
    const provider = new URL(input.provider);
    const callback = new URL(input.callback).origin;
    const returned: Array<{ readonly from: string; readonly to: string }> = [];
    yield* replaceResponses(`${provider.origin}/*`, (response) => {
      const location = response.headers["location"];
      if (response.status < 300 || response.status >= 400 || location === undefined)
        return "unchanged";
      const target = new URL(location, response.url);
      if (target.origin !== callback) return "unchanged";
      const here = new URL(`${target.pathname}${target.search}`, input.server);
      returned.push({ from: target.href, to: here.href });
      return {
        status: response.status,
        body: "",
        contentType: "text/html",
        headers: { location: here.href },
      };
    });
    return { returned: Effect.sync(() => [...returned]) };
  });
