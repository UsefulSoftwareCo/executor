import { appFileCacheSeconds } from "../contracts/limits.ts";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { readIcon } from "./storage.ts";
import { canParseUrl } from "@executor-js/utils/url";

export const iconBounds = {
  perList: 64,
  listBytes: 1024 * 1024,
} as const;

export type IconTheme = "light" | "dark";

export interface ListedIcon {
  readonly src: string;
  readonly mimeType?: string | undefined;
  readonly sizes?: ReadonlyArray<string> | undefined;
  readonly theme?: IconTheme | undefined;
}

export interface AppIconEntry {
  readonly hash: string;
  readonly theme?: IconTheme | undefined;
}

export interface ListedToolIcons {
  readonly tool: string;
  readonly icons: ReadonlyArray<ListedIcon>;
}

export interface KeptIcon {
  readonly hash: string;
  readonly mimeType: string;
  readonly sizes?: ReadonlyArray<string> | undefined;
}

export interface IconBytes {
  readonly hash: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface DroppedIcon {
  readonly src: string;
  readonly position: number;
  readonly reason: string;
}

const addressKind = (src: string) => {
  if (src.startsWith("data:")) return { kind: "data" };
  if (!canParseUrl(src)) return { kind: "not a URL" };
  const url = new URL(src);
  return url.protocol === "https:" || url.protocol === "http:"
    ? {
        kind: url.protocol.slice(0, -1),
        origin: `${url.protocol}//${url.hostname}${url.port === "" ? "" : `:${url.port}`}`,
      }
    : { kind: "another scheme" };
};

export const droppedIconFields = (dropped: DroppedIcon) => ({
  position: dropped.position,
  ...addressKind(dropped.src),
  reason: dropped.reason,
});

export type CheckedIcon =
  | { readonly ok: true; readonly mimeType: string; readonly base64: string }
  | { readonly ok: false; readonly reason: string };

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

const hashOf = (bytes: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)).pipe(
    Effect.map(hex),
  );

export const keptIcons = <E>(
  sources: ReadonlyArray<ListedIcon>,
  checked: (src: string) => Effect.Effect<CheckedIcon, E>,
  reasonOf: (error: E) => string,
) =>
  Effect.gen(function* () {
    const kept = new Map<string, KeptIcon>();
    const stored = new Map<string, IconBytes>();
    const dropped: Array<DroppedIcon> = [];
    let total = 0;
    for (const [position, icon] of sources.entries()) {
      if (kept.has(icon.src) || dropped.some((entry) => entry.src === icon.src)) continue;
      if (kept.size >= iconBounds.perList) {
        dropped.push({
          src: icon.src,
          position,
          reason: `the list already keeps ${iconBounds.perList} icons`,
        });
        continue;
      }
      const answer: CheckedIcon = yield* checked(icon.src).pipe(
        Effect.catch((error) => Effect.succeed({ ok: false as const, reason: reasonOf(error) })),
      );
      if (!answer.ok) {
        dropped.push({ src: icon.src, position, reason: answer.reason });
        continue;
      }
      const bytes = Uint8Array.from(atob(answer.base64), (char) => char.charCodeAt(0));
      const hash = yield* hashOf(bytes);
      if (!stored.has(hash)) {
        if (total + bytes.byteLength > iconBounds.listBytes) {
          dropped.push({
            src: icon.src,
            position,
            reason: `the list's icons would pass ${iconBounds.listBytes} bytes`,
          });
          continue;
        }
        total += bytes.byteLength;
        stored.set(hash, { hash, mimeType: answer.mimeType, bytes });
      }
      kept.set(icon.src, {
        hash,
        mimeType: answer.mimeType,
        ...(icon.sizes === undefined ? {} : { sizes: icon.sizes }),
      });
    }
    return { kept, stored: [...stored.values()], dropped };
  });

export const iconsPath = "/dashboard/api/apps-host/icons";

const hashPattern = /^[0-9a-f]{64}$/u;

const iconHeaders = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const;

const refusedIcon = (status: 404 | 503) =>
  HttpServerResponse.empty({ status, headers: { ...iconHeaders, "cache-control": "no-store" } });

export const iconRoute = (sql: SqlClient.SqlClient) =>
  HttpRouter.add(
    "GET",
    `${iconsPath}/:hash`,
    Effect.gen(function* () {
      const hash = (yield* HttpRouter.params)["hash"] ?? "";
      if (!hashPattern.test(hash)) return refusedIcon(404);
      const icon = yield* readIcon(hash).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      if (icon === undefined) return refusedIcon(404);
      return HttpServerResponse.uint8Array(icon.bytes, {
        status: 200,
        contentType: icon.mime,
        headers: {
          ...iconHeaders,
          "cache-control": `public, max-age=${appFileCacheSeconds}, immutable`,
        },
      });
    }).pipe(Effect.catch(() => Effect.succeed(refusedIcon(503)))),
  );
