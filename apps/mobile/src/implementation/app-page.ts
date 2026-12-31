import { AppSignInId } from "@executor-js/hosted-server/app-ui/contracts";
import { Option, Schema } from "effect";
import { cloud } from "../contracts/cloud.ts";

export type Navigation =
  | { readonly kind: "load" }
  | { readonly kind: "sign-in"; readonly request: AppSignInId; readonly fragment: string }
  | { readonly kind: "sign-in-failed" }
  | { readonly kind: "outside"; readonly url: string }
  | { readonly kind: "blocked" };

const inPage = new Set(["about:blank", "about:srcdoc"]);

export const navigation = (url: string, home: URL): Navigation => {
  if (inPage.has(url)) return { kind: "load" };
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.protocol !== "https:" && parsed.protocol !== "http:"))
    return { kind: "blocked" };
  if (parsed.origin === cloud.dashboard && parsed.pathname === "/app-auth") {
    const request = Schema.decodeUnknownOption(AppSignInId)(parsed.searchParams.get("request"));
    return Option.isSome(request)
      ? { kind: "sign-in", request: request.value, fragment: parsed.hash }
      : { kind: "sign-in-failed" };
  }
  const labels = home.hostname.split(".");
  const domain = labels.slice(/--[a-z0-9]{25}$/u.test(labels[0] ?? "") ? 1 : 2).join(".");
  const appPage =
    parsed.origin === home.origin ||
    (domain.includes(".") &&
      parsed.protocol === home.protocol &&
      parsed.port === home.port &&
      parsed.hostname.endsWith(`.${domain}`));
  return appPage
    ? { kind: "load" }
    : parsed.protocol === "https:"
      ? { kind: "outside", url }
      : { kind: "blocked" };
};
