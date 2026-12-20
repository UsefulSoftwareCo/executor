// oxlint-disable-next-line typescript/triple-slash-reference -- external: declarations for the untyped packages OpenApi.tools uses (js-yaml, swagger-client, @scalar/types) stay ambient only in a .d.ts reached from the subpath entry, so an author's project typechecks them as declarations, not as augmentations of JavaScript modules.
/// <reference path="./internal/openapi/untyped-modules.d.ts" />
/**
 * `apps/openapi`: an OpenAPI document as tools of the app's MCP server. A subpath of its own, so
 * an app that does not use it carries none of its code.
 *
 * ```ts
 * import { OpenApi } from "apps/openapi"
 * ```
 */
export * as OpenApi from "./internal/openapi/part.ts";
