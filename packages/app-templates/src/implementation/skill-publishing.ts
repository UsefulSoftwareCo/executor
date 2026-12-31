import { prepareAppSkills } from "@executor-js/sdk/skill-source";
import { SourceFiles, type SourceTextFile as SourceFile } from "@executor-js/sdk/core";
import { Clock, Duration, Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import { HttpRouter, HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/http";

export type SkillPublishing = {
  readonly renewCopiesEvery?: Duration.Input;
};

export const publishedSkillRoutes = (
  files: Effect.Effect<readonly SourceFile[]>,
  { renewCopiesEvery }: SkillPublishing = {},
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const digest = yield* Digest.Digest;
      const headers = { "cache-control": "no-cache" };
      const publish = Effect.gen(function* () {
        const skills = yield* prepareAppSkills(
          SourceFiles.make([
            { path: "index.ts", content: "" },
            ...(yield* files).filter((file) => file.path.startsWith("skills/")),
          ]),
        ).pipe(Effect.orDie);
        const entries = yield* Effect.forEach(skills, (skill) =>
          Effect.gen(function* () {
            const version = yield* digest
              .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(skill)))
              .pipe(Effect.map(Hex.encode));
            return {
              name: skill.name,
              description: skill.description,
              version,
              files: skill.files.map((file) => file.path),
            };
          }),
        );
        const index = Effect.map(Clock.currentTimeMillis, (now) => {
          const period =
            renewCopiesEvery === undefined
              ? ""
              : `-${Math.floor(now / Duration.toMillis(renewCopiesEvery))}`;
          return HttpServerResponse.jsonUnsafe(
            {
              skills: entries.map((entry) => ({ ...entry, version: `${entry.version}${period}` })),
            },
            { headers },
          );
        });
        const responses = new Map<string, HttpServerResponse.HttpServerResponse>(
          skills.flatMap((skill) =>
            skill.files.map(
              (file) =>
                [
                  `${skill.name}/${file.path}`,
                  HttpServerResponse.text(file.content, {
                    contentType: "text/markdown; charset=utf-8",
                    headers,
                  }),
                ] as const,
            ),
          ),
        );
        return { index, responses };
      });
      let published: Effect.Success<typeof publish> | undefined;
      return HttpRouter.add(
        "GET",
        "/.well-known/agent-skills/*",
        Effect.gen(function* () {
          if (published === undefined) published = yield* publish;
          const path = (yield* HttpRouter.params)["*"] ?? "";
          if (path === "index.json") return yield* published.index;
          const response = published.responses.get(path);
          if (response !== undefined) return response;
          return yield* new HttpServerError.HttpServerError({
            reason: new HttpServerError.RouteNotFound({
              request: yield* HttpServerRequest.HttpServerRequest,
            }),
          });
        }),
      );
    }),
  );
