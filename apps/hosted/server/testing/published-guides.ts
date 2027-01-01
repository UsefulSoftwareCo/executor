import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { publishedSkillRoutes } from "@executor-js/app-templates/executor";
import { wellKnownSkills } from "apps/skills";
import { Clock, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { skillCache } from "../../../../packages/apps/test/skill-cache.ts";

const url = "https://guides.invalid/.well-known/agent-skills/index.json";

export const guide = (text: string) => [
  { path: "data.md", content: `${text} data\n` },
  { path: "page.md", content: `${text} page\n` },
  { path: "SKILL.md", content: `---\nname: guide\ndescription: ${text} entry.\n---\n\n${text}\n` },
];

export type GuideServer = (request: Request) => Promise<Response>;

export const unavailable: GuideServer = async () => new Response(null, { status: 503 });

export const guideServer = (text: string, clock: Clock.Clock) =>
  Effect.gen(function* () {
    const { handler, dispose } = HttpRouter.toWebHandler(
      publishedSkillRoutes(
        Effect.succeed(
          guide(text).map(({ path, content }) => ({ path: `skills/guide/${path}`, content })),
        ),
        { renewCopiesEvery: "1 hour" },
      ).pipe(
        Layer.provideMerge(
          Layer.mergeAll(Layer.succeed(Clock.Clock, clock), NodeCrypto.layerDigest),
        ),
      ),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
    const server: GuideServer = (request) => handler(request);
    return server;
  });

const withoutPeriod = async (response: Response) =>
  new Response((await response.text()).replace(/-\d+"/gu, '"'));

export const guideReader = Effect.map(skillCache, (cache) => {
  return (
    server: GuideServer,
    options: {
      readonly except?: { readonly file: string; readonly server: GuideServer };
      readonly unchangingIndex?: boolean;
    } = {},
  ) => {
    let requests = 0;
    const fetch = (async (input, init) => {
      requests++;
      const request = new Request(input, init);
      const { except } = options;
      if (except !== undefined && request.url.endsWith(`/${except.file}`))
        return except.server(request);
      const response = await server(request);
      return options.unchangingIndex === true && request.url === url
        ? withoutPeriod(response)
        : response;
    }) satisfies typeof globalThis.fetch;
    return Effect.promise(() =>
      wellKnownSkills({ url, cache: cache(), fetch, freshFor: 0 }).then(
        (skills) => ({ files: skills.flatMap((skill) => [...skill.files]), requests }),
        () => ({ files: "failed" as const, requests }),
      ),
    );
  };
});
