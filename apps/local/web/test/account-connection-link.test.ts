import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import {
  accountConnectionPage,
  linkedConnection,
} from "../src/contracts/account-connection-link.ts";
import declarations from "./account-connection-link.verifies.ts";

tests(declarations, {
  "opens-the-account-form": property(
    {
      connection: Schema.String.check(Schema.isPattern(/^con_[a-z0-9]{1,24}$/u)),
      token: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
      server: Schema.Literals(["http://localhost:4788", "https://executor.example"]),
      dashboard: Schema.Literals(["http://localhost:4788", "http://127.0.0.1:4788"]),
    },
    ({ connection, token, server, dashboard }) =>
      Effect.sync(() => {
        const link = Redacted.make(`${server}/account-connect/${connection}#token=${token}`);
        const opened = new URL(accountConnectionPage(link), dashboard);
        expect(opened.origin).toBe(dashboard);
        const linked = linkedConnection(opened);
        expect(linked?.connection).toBe(connection);
        expect(linked?.grant && Redacted.value(linked.grant.token)).toBe(token);
      }),
  ),
});
