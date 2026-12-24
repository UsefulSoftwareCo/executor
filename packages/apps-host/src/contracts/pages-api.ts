import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

export const PagesRefusal = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optional(Schema.String),
});

const Check = Schema.Struct({
  status: Schema.String,
  kind: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.NullOr(Schema.String),
  info: Schema.Unknown,
  checkedAt: Schema.Unknown,
});

export const AppAccountLinkView = Schema.Struct({
  owner: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("user"), userId: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("app") }),
  ]),
  account: Schema.String,
  label: Schema.String,
  state: Schema.String,
  needsReconnection: Schema.Boolean,
  checking: Schema.Boolean,
  check: Schema.NullOr(Check),
});

export const AppAccountView = Schema.Struct({
  name: Schema.String,
  owner: Schema.Literals(["user", "app"]),
  provider: Schema.Struct({
    id: Schema.NullOr(Schema.String),
    name: Schema.String,
    hosts: Schema.Array(Schema.String),
    methods: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        type: Schema.String,
        label: Schema.NullOr(Schema.String),
      }),
    ),
    checked: Schema.Boolean,
  }),
  many: Schema.Boolean,
  links: Schema.Array(AppAccountLinkView),
  choices: Schema.Array(Schema.Struct({ account: Schema.String, label: Schema.String })),
  linkedForYou: Schema.Boolean,
});

export const AppHookFailureView = Schema.Struct({
  id: Schema.String,
  hook: Schema.Literals(["link", "unlink"]),
  cause: Schema.String,
  name: Schema.String,
  userId: Schema.NullOr(Schema.String),
  account: Schema.String,
  label: Schema.String,
  error: Schema.NullOr(Schema.String),
  attempts: Schema.Number,
  since: Schema.String,
  lastAttemptAt: Schema.NullOr(Schema.String),
  retryAt: Schema.NullOr(Schema.String),
});

export const AppAccountsAnswer = Schema.Struct({
  accounts: Schema.Array(AppAccountView),
  hookFailures: Schema.Array(AppHookFailureView),
});

export const AppSettingView = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["text", "secret", "generated"]),
  label: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  default: Schema.NullOr(Schema.String),
  checked: Schema.Boolean,
  set: Schema.Boolean,
  value: Schema.NullOr(Schema.String),
});

export const CheckAnswer = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.optional(
    Schema.Struct({ status: Schema.String, message: Schema.NullOr(Schema.String) }),
  ),
  error: Schema.optional(Schema.Unknown),
});

const App = Schema.Struct({ app: Schema.String });
const Named = Schema.Struct({ app: Schema.String, name: Schema.String });

export const appPagesGroup = <P extends `/${string}`>(prefix: P) =>
  HttpApiGroup.make("appPages")
    .add(
      HttpApiEndpoint.get("accounts", "/apps/:app/accounts", {
        params: App,
        success: AppAccountsAnswer,
        error: PagesRefusal,
      }),
      HttpApiEndpoint.post("connect", "/apps/:app/accounts/:name/connections", {
        params: Named,
        success: Schema.Struct({
          connection: Schema.String,
          scope: Schema.String,
          url: Schema.RedactedFromValue(Schema.String),
        }),
        error: PagesRefusal,
      }),
      HttpApiEndpoint.put("link", "/apps/:app/accounts/:name/link", {
        params: Named,
        payload: Schema.Struct({ account: Schema.String }),
        success: Schema.Struct({
          linked: Schema.Boolean,
          check: Schema.optionalKey(Schema.Struct({ kind: Schema.String, message: Schema.String })),
        }),
        error: PagesRefusal,
      }),
      HttpApiEndpoint.delete("unlink", "/apps/:app/accounts/:name/link", {
        params: Named,
        query: Schema.Struct({
          userId: Schema.optionalKey(Schema.String),
          account: Schema.optionalKey(Schema.String),
        }),
        success: Schema.Struct({ unlinking: Schema.Boolean }),
        error: PagesRefusal,
      }),
      HttpApiEndpoint.post("retryHook", "/apps/:app/accounts/hooks/:event/retry", {
        params: Schema.Struct({ app: Schema.String, event: Schema.String }),
        success: Schema.Struct({ retrying: Schema.Boolean }),
        error: PagesRefusal,
      }),
      HttpApiEndpoint.post("checkAccount", "/apps/:app/accounts/:name/check", {
        params: Named,
        payload: Schema.Struct({ account: Schema.String }),
        success: Schema.Unknown,
        error: PagesRefusal,
      }),
      HttpApiEndpoint.get("settings", "/apps/:app/settings", {
        params: App,
        success: Schema.Struct({ settings: Schema.Array(AppSettingView) }),
        error: PagesRefusal,
      }),
      HttpApiEndpoint.put("setSetting", "/apps/:app/settings/:name", {
        params: Named,
        payload: Schema.Struct({ value: Schema.String }),
        success: Schema.Struct({ saved: Schema.Boolean }),
        error: PagesRefusal,
      }),
      HttpApiEndpoint.post("checkSetting", "/apps/:app/settings/:name/check", {
        params: Named,
        success: CheckAnswer,
        error: PagesRefusal,
      }),
    )
    .prefix(prefix);

export const LocalAppPagesApi = HttpApi.make("local-app-pages").add(
  appPagesGroup("/dashboard/api/apps-host"),
);
