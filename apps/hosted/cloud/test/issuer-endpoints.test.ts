import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { endpointsOnIssuerOrigin } from "../src/contracts/issuer-endpoints.ts";
import declarations from "./issuer-endpoints.verifies.ts";

const browser = "https://app.executor.sh";
const issuer = "https://executor.sh/api/auth";
const answered = [
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/introspect",
  "/api/auth/oauth2/revoke",
  "/api/auth/oauth2/device-authorization",
];

const Member = Schema.Struct({
  key: Schema.Literals(["an endpoint", "a non-endpoint member"]),
  origin: Schema.Literals(["browser", "issuer", "another host", "browser on another port"]),
  path: Schema.Literals(["answered", "another sign-in path", "answered with a trailing slash"]),
  query: Schema.Literals(["none", "a query"]),
  value: Schema.Literals(["a URL", "not a URL", "a list"]),
  pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
});
type Member = typeof Member.Type;

const originOf = (member: Member) => {
  switch (member.origin) {
    case "browser":
      return browser;
    case "issuer":
      return "https://executor.sh";
    case "another host":
      return "https://signin.executor.sh";
    case "browser on another port":
      return "https://app.executor.sh:8443";
  }
};

const pathOf = (member: Member) => {
  const path = answered[member.pick % answered.length]!;
  switch (member.path) {
    case "answered":
      return path;
    case "another sign-in path":
      return "/api/auth/oauth2/userinfo";
    case "answered with a trailing slash":
      return `${path}/`;
  }
};

const valueOf = (member: Member) => {
  const url = `${originOf(member)}${pathOf(member)}${member.query === "a query" ? "?x=1" : ""}`;
  switch (member.value) {
    case "a URL":
      return url;
    case "not a URL":
      return "S256";
    case "a list":
      return [url];
  }
};

const moves = (member: Member) =>
  member.key === "an endpoint" &&
  member.value === "a URL" &&
  member.origin === "browser" &&
  member.path === "answered";

tests(declarations, {
  "sign-in-endpoints-on-the-issuer-origin": property(
    { members: Schema.Array(Member).check(Schema.isBetweenLength(1, 16)) },
    ({ members }) =>
      Effect.sync(() => {
        const metadata = Object.fromEntries(
          members.map((member, index) => [
            member.key === "an endpoint" ? `member_${index}_endpoint` : `member_${index}_supported`,
            valueOf(member),
          ]),
        );
        const published = endpointsOnIssuerOrigin(metadata, { browser, issuer });
        expect(Object.keys(published)).toEqual(Object.keys(metadata));
        members.forEach((member, index) => {
          const key =
            member.key === "an endpoint" ? `member_${index}_endpoint` : `member_${index}_supported`;
          const expected = moves(member)
            ? `https://executor.sh${pathOf(member)}${member.query === "a query" ? "?x=1" : ""}`
            : metadata[key];
          expect([key, published[key]]).toEqual([key, expected]);
        });
      }),
    { runs: 80 },
  ),
});
