import { APIError } from "@better-auth/core/error";
import { textWithoutNul } from "@executor-js/sdk/contracts";

const holdsNul = (value: unknown): boolean =>
  typeof value === "string" ? value.includes("\0") : Array.isArray(value) && value.some(holdsNul);

// external: Better Auth answers a request with the APIError its database driver throws.
export const refusedText = (parameters: ReadonlyArray<unknown>) =>
  parameters.some(holdsNul)
    ? new APIError("BAD_REQUEST", { code: "INVALID_TEXT", message: `Expected ${textWithoutNul}.` })
    : undefined;
