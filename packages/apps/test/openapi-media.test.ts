import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import {
  isOpenapiJsonMedia,
  isOpenapiTextMedia,
  openapiMediaKind,
} from "../src/contracts/openapi.ts";
import declarations from "./openapi-media.verifies.ts";

const seed = 20261210;

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const spelling = choose<(type: string) => string>([
  (type) => type,
  (type) => type.toUpperCase(),
  (type) =>
    [...type]
      .map((character, index) => (index % 2 === 0 ? character.toUpperCase() : character))
      .join(""),
]);

const parameters = choose([
  "",
  "; charset=utf-8",
  ";charset=UTF-8",
  " ; version=1.2",
  "; a=b; c=d",
]);

const yamlMedia = choose([
  "application/yaml",
  "application/x-yaml",
  "application/openapi+yaml",
  "application/vnd.oai.openapi+yaml",
  "application/vnd.config+yaml",
  "application/x.custom-1+yaml",
  "application/vnd.foo+bar+yaml",
  "text/yaml",
  "text/x-yaml",
]);

const binaryMedia = choose([
  "application/octet-stream",
  "application/pdf",
  "application/yaml-binary",
  "application/x-yaml+zip",
  "application/vnd.config+yaml+zip",
  "application/zip",
  "application/vnd.ms-excel",
  "image/png",
  "audio/mpeg",
  "video/mp4",
  "font/woff2",
]);

const classify = (type: string) => ({
  kind: openapiMediaKind(type),
  text: isOpenapiTextMedia(type),
  json: isOpenapiJsonMedia(type),
});

tests(declarations, {
  "yaml-is-text": property(
    { base: yamlMedia, spell: spelling, parameter: parameters },
    ({ base, spell, parameter }) =>
      Effect.gen(function* () {
        const type = `${spell(base)}${parameter}`;
        const seen = classify(type);
        if (seen.kind !== "text" || !seen.text || seen.json)
          return yield* new Violation({
            message: `${JSON.stringify(type)} classifies as ${JSON.stringify(seen)}, not text`,
          });
      }),
    { seed, runs: 300 },
  ),
  "binary-stays-binary": property(
    { base: binaryMedia, spell: spelling, parameter: parameters },
    ({ base, spell, parameter }) =>
      Effect.gen(function* () {
        const type = `${spell(base)}${parameter}`;
        const seen = classify(type);
        if (seen.kind !== "binary" || seen.text || seen.json)
          return yield* new Violation({
            message: `${JSON.stringify(type)} classifies as ${JSON.stringify(seen)}, not binary`,
          });
      }),
    { seed, runs: 300 },
  ),
});
