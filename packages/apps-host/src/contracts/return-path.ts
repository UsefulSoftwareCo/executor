import { Schema } from "effect";
import { PAGE_HOST_PATHS } from "./page-host-paths.ts";

const returnableHostPages: ReadonlyArray<string> = [
  PAGE_HOST_PATHS.menubar,
  PAGE_HOST_PATHS.accountLink,
];

const unsafe = (character: string) => {
  const code = character.charCodeAt(0);
  return character === "\\" || code <= 0x20 || code === 0x7f;
};

export const NewFormatReturnPath = Schema.String.check(
  Schema.isMaxLength(8192),
  Schema.makeFilter((value) => {
    if (!value.startsWith("/") || value.startsWith("//") || [...value].some(unsafe)) return false;
    try {
      const url = new URL(value, "https://app.invalid");
      return (
        url.origin === "https://app.invalid" &&
        (returnableHostPages.includes(url.pathname) ||
          !/^\/(?:_executor|dashboard|auth|v1|mcp)(?:\/|$)/.test(decodeURIComponent(url.pathname)))
      );
    } catch {
      return false;
    }
  }),
).pipe(Schema.brand("AppReturnPath"));
