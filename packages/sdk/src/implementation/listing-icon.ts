import { Effect, Option, Schema } from "effect";
import { appUiIcon, appUiIconMaxBytes } from "apps/ui/contracts";
import { AppRequirements } from "../contracts/apps.ts";
import type { BlobStorage } from "../contracts/blobs.ts";
import { PublicationIcon, listingIconBuilds, publicationIcon } from "../contracts/registry.ts";
import { JsonObject, StorageError, VersionId, type AppCodeId } from "../contracts/shared.ts";
import {
  appsMajorOfSource,
  encodeBase64,
  isNewFormatMajor,
  sourceText,
  splitSource,
  type SourceFiles,
} from "../contracts/source.ts";
import { query, type Query } from "./database.ts";
import { uiIconProblem } from "./ui-icon.ts";
import { findVersionSource } from "./version-source.ts";

const DeployedIcons = Schema.Struct({
  id: VersionId,
  requirements: Schema.Struct({ icons: AppRequirements.fields.icons }),
});

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.keys(value)
      .toSorted()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
};

const manifestWithoutListingWords = (content: string) => {
  const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject))(content);
  if (Option.isNone(parsed)) return `text:${content}`;
  const { name: _name, description: _description, executor, ...rest } = parsed.value;
  const kept =
    typeof executor === "object" && executor !== null && !Array.isArray(executor)
      ? Object.fromEntries(Object.entries(executor).filter(([key]) => key !== "title"))
      : executor;
  return `json:${canonicalJson(
    kept === undefined ||
      (typeof kept === "object" && kept !== null && Object.keys(kept).length === 0)
      ? rest
      : { ...rest, executor: kept },
  )}`;
};

const codeWithoutListingWords = (files: SourceFiles): ReadonlyMap<string, string> =>
  new Map(
    splitSource(files)
      .code.filter((file) => file.path !== "README.md")
      .map((file) => [
        file.path,
        file.path === "package.json"
          ? manifestWithoutListingWords(file.content)
          : `text:${file.content}`,
      ]),
  );

export const sameIconInputs = (left: SourceFiles, right: SourceFiles) => {
  const a = codeWithoutListingWords(left);
  const b = codeWithoutListingWords(right);
  if (a.size !== b.size) return false;
  for (const [path, content] of a) if (b.get(path) !== content) return false;
  return true;
};

const newFormatIcon = (files: SourceFiles): PublicationIcon | undefined => {
  const content = sourceText(files, appUiIcon.source);
  if (content === undefined) return undefined;
  const body = new TextEncoder().encode(content);
  if (body.length > appUiIconMaxBytes || uiIconProblem(content) !== undefined) return undefined;
  const icon = { src: `data:image/svg+xml;base64,${encodeBase64(body)}` };
  return Schema.is(PublicationIcon)(icon) ? icon : undefined;
};

export const listingIcon = (
  db: Query,
  blobs: BlobStorage,
  code: AppCodeId,
  commit: string | undefined,
  files: SourceFiles,
  limit: number = listingIconBuilds,
): Effect.Effect<PublicationIcon | undefined, StorageError> =>
  Effect.gen(function* () {
    if (isNewFormatMajor(appsMajorOfSource(files))) return newFormatIcon(files);
    const decode = Schema.decodeUnknownEffect(DeployedIcons);
    const exact =
      commit === undefined
        ? null
        : yield* query(() =>
            db.findFirst("deployments", {
              select: ["id", "requirements"],
              where: (b) => b.and(b("code", "=", code), b("sourceCommit", "=", commit)),
              orderBy: ["createdAt", "desc"],
            }),
          );
    if (exact !== null)
      return publicationIcon(
        (yield* decode(exact).pipe(Effect.mapError(() => new StorageError()))).requirements.icons,
      );
    if (limit <= 0) return undefined;
    const recent = yield* query(() =>
      db.findMany("deployments", {
        select: ["id", "requirements"],
        where: (b) => b("code", "=", code),
        orderBy: ["createdAt", "desc"],
        limit,
      }),
    );
    for (const row of recent) {
      const deployed = yield* decode(row).pipe(Effect.mapError(() => new StorageError()));
      const icon = publicationIcon(deployed.requirements.icons);
      if (icon === undefined) continue;
      const built = yield* findVersionSource(blobs, deployed.id);
      if (Option.isSome(built) && sameIconInputs(files, built.value)) return icon;
    }
    return undefined;
  }).pipe(Effect.withSpan("sdk.publications.icon"));
