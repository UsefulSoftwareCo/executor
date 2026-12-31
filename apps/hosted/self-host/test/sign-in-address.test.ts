import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { signInAddress } from "../web/src/contracts/sign-in-address.ts";
import declarations from "./sign-in-address.verifies.ts";

const Address = Schema.Struct({
  scheme: Schema.Literals(["http", "https", "HTTP"]),
  host: Schema.Literals([
    "localhost",
    "LOCALHOST",
    "127.0.0.1",
    "[::1]",
    "192.168.1.20",
    "executor.example.com",
    "Executor.Example.com",
  ]),
  port: Schema.Literals(["", ":80", ":443", ":4400"]),
});
const Page = Schema.Struct({
  path: Schema.Literals(["/login", "/login/", "//evil.example/login", "/\\\\evil.example/login"]),
  query: Schema.Literals(["", "?redirect=%2Faccount", "?redirect=https://evil.example/", "?a=1#b"]),
});

tests(declarations, {
  "leads-only-to-the-configured-origin": property(
    {
      configured: Arbitrary.schema(Address),
      opened: Arbitrary.schema(Address),
      page: Arbitrary.schema(Page),
    },
    ({ configured, opened, page }) =>
      Effect.sync(() => {
        const origin = new URL(`${configured.scheme}://${configured.host}${configured.port}`)
          .origin;
        const here = new URL(
          `${opened.scheme}://${opened.host}${opened.port}${page.path}${page.query}`,
        );
        const link = signInAddress(origin, here.href);
        if (link === null) return expect(here.origin).toBe(origin);
        expect(here.origin).not.toBe(origin);
        const target = new URL(link);
        expect(target.origin).toBe(origin);
        expect(target.pathname + target.search).toBe(here.pathname + here.search);
      }),
  ),
});
