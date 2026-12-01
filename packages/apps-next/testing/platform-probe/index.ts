/**
 * A fixture, not an example: one route that reads back everything the host gives an app, raw
 * credentials included, so the stub host's scenario can check each arrives as it should.
 */
import { Accounts, App, Provider, Settings } from "apps";
import { Config, Effect, FileSystem, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";

const GitHub = Provider.oauth2({
  name: "GitHub",
  authorizationUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  scopes: ["read:user"],
  hosts: ["api.github.com"],
});
const Slack = Provider.apiKey({ name: "Slack", label: "Bot token", hosts: ["slack.com"] });

export const accounts = Accounts.declare({ user: { github: GitHub }, app: { slack: Slack } });

export const settings = Settings.declare({
  GREETING: Settings.text("Greeting", { default: "hello" }),
});

export const app = HttpRouter.add(
  "GET",
  "/platform",
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory("/notes", { recursive: true });
    yield* fs.writeFileString("/notes/hello.txt", "hello file");
    const kv = yield* KeyValueStore.KeyValueStore;
    yield* kv.set("greeting", "hello kv");
    const github = yield* accounts.user.github.mine;
    return HttpServerResponse.jsonUnsafe({
      setting: yield* Config.String("GREETING"),
      url: yield* App.url,
      file: yield* fs.readFileString("/notes/hello.txt"),
      listing: yield* fs.readDirectory("/notes"),
      kv: (yield* kv.get("greeting")) ?? null,
      token: Redacted.value(yield* github.accessToken),
      slackToken: Redacted.value(yield* (yield* accounts.app.slack).accessToken),
      chmod: yield* Effect.match(fs.chmod("/notes/hello.txt", 0o600), {
        onFailure: (e) => e.message,
        onSuccess: () => "ok",
      }),
    });
  }).pipe(Effect.orDie),
);
