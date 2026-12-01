import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Observed = Schema.Struct({
  dataKeys: Schema.Struct({
    none: Schema.Unknown,
    list: Schema.Unknown,
    record: Schema.Unknown,
    dataKey: Schema.String,
  }),
  session: Schema.Struct({
    user: Schema.String,
    organization: Schema.String,
    url: Schema.String,
    signedOut: Schema.String,
    failed: Schema.String,
  }),
  refresh: Schema.Struct({
    stable: Schema.Boolean,
    streams: Schema.Array(Schema.String),
    counts: Schema.Array(Schema.Number),
    after: Schema.Array(Schema.String),
    posted: Schema.NullOr(Schema.String),
    reloadsAfterDeploy: Schema.Number,
    closedOnUnmount: Schema.Boolean,
  }),
  closedForGood: Schema.Struct({ stillShown: Schema.Boolean }),
  link: Schema.Array(Schema.String),
  desktop: Schema.Struct({
    inTab: Schema.Boolean,
    layerInTab: Schema.Boolean,
    otherVersion: Schema.Boolean,
    layerCalls: Schema.Array(Schema.String),
    pressCount: Schema.Number,
    shortcutCalls: Schema.Array(Schema.String),
    retriedCalls: Schema.Array(Schema.String),
    takenTag: Schema.String,
    unsupportedTag: Schema.String,
    windowEvents: Schema.Array(Schema.String),
  }),
});

const observe = Effect.gen(function* () {
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* processes.string(
    ChildProcess.make("bun", ["packages/apps-next/testing/page-library.ts"]),
  );
  const last = output.trim().split("\n").at(-1) ?? "";
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Observed))(last);
});

layer(NodeServices.layer, { excludeTestServices: true })("apps/page and apps/desktop", (it) => {
  it.effect("the page reads the session from Executor, with typed failures", () =>
    Effect.gen(function* () {
      const { session } = yield* observe;
      expect(session).toEqual({
        user: "u1",
        organization: "o1",
        url: "http://app.test/_executor/session",
        signedOut: "NotSignedIn",
        failed: "PageRequestFailed",
      });
    }),
  );

  it.effect("queries carry the data key and refetch on a change, a reconnect and a mutation", () =>
    Effect.gen(function* () {
      const { dataKeys, refresh, closedForGood } = yield* observe;
      expect(dataKeys.none).toEqual([dataKeys.dataKey]);
      expect(dataKeys.list).toEqual([dataKeys.dataKey, "mine"]);
      expect(dataKeys.record).toEqual({ mine: [1], [dataKeys.dataKey]: [] });
      expect(refresh.stable).toBe(true);
      expect(refresh.streams).toEqual(["http://app.test/_executor/changes"]);
      expect(refresh.counts).toEqual([1, 2, 3, 4]);
      expect(refresh.after).toEqual(["first", "second"]);
      expect(refresh.posted).toBe(JSON.stringify({ body: "typed" }));
      expect(refresh.reloadsAfterDeploy).toBe(1);
      expect(refresh.closedOnUnmount).toBe(true);
      expect(closedForGood.stillShown).toBe(true);
    }),
  );

  it.effect("linking an account leaves for Executor's page and comes back", () =>
    Effect.gen(function* () {
      const { link } = yield* observe;
      expect(link).toEqual(["/_executor/accounts/link?name=github&return=%2Finbox%3Fq%3D1"]);
    }),
  );

  it.effect("Desktop is absent in a tab and a scoped, typed service in the desktop app", () =>
    Effect.gen(function* () {
      const { desktop } = yield* observe;
      expect(desktop).toEqual({
        inTab: false,
        layerInTab: false,
        otherVersion: false,
        layerCalls: ["badge:3", "window:focus"],
        pressCount: 2,
        shortcutCalls: [
          "register:CommandOrControl+K",
          "register:CommandOrControl+J",
          "unregister:s2",
          "unregister:s1",
        ],
        retriedCalls: ["register:F5", "unregister:s1"],
        takenTag: "ShortcutTaken",
        unsupportedTag: "DesktopUnsupported",
        windowEvents: ["blur", "focus"],
      });
    }),
  );
});
