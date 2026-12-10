/**
 * Settings and secrets. Declared here so Executor can ask a person for them on
 * the app's page; read with Effect's own `Config`, as environment variables
 * would be on a computer.
 *
 * ```ts
 * export const settings = Settings.declare({
 *   GITHUB_HOOK_SECRET: Settings.generated(),                        // Executor makes it
 *   STRIPE_SIGNING_SECRET: Settings.secret("Stripe signing secret"), // a person pastes it on Executor's page
 *   TIME_ZONE: Settings.text("Time zone", { default: "UTC" }),
 * })
 *
 * const zone = yield* Config.String("TIME_ZONE")    // or: yield* settings.TIME_ZONE
 * const secret = yield* settings.STRIPE_SIGNING_SECRET  // Redacted
 * ```
 *
 * Values are read when the app starts; Executor restarts the app when one
 * changes.
 */
import { Config, ConfigProvider, Context, Effect, Redacted } from "effect";
import { rememberSetting } from "./internal/secrets.ts";
import type { CheckResult, SettingDeclaration } from "./contract.ts";

/** A setting's own check, run when a person asks on the app's page. Fail with a message a person can act on. */
export type Check = Effect.Effect<void, { readonly message: string }>;

interface Spec<A> {
  readonly declaration: Omit<SettingDeclaration, "name">;
  readonly config: (name: string) => Config.Config<A>;
  readonly check: Check | undefined;
}

export interface TextOptions {
  readonly default?: string;
  readonly description?: string;
  readonly check?: Check;
}

export interface SecretOptions {
  readonly description?: string;
  readonly check?: Check;
}

/** A value a person types on the app's page. */
export const text = (label: string, options: TextOptions = {}): Spec<string> => ({
  declaration: {
    kind: "text",
    label,
    description: options.description ?? null,
    default: options.default ?? null,
    checked: options.check !== undefined,
  },
  config: (name) =>
    options.default === undefined
      ? Config.String(name)
      : Config.withDefault(Config.String(name), options.default),
  check: options.check,
});

/** A secret a person pastes on the app's page. It is never shown again. */
export const secret = (
  label: string,
  options: SecretOptions = {},
): Spec<Redacted.Redacted<string>> => ({
  declaration: {
    kind: "secret",
    label,
    description: options.description ?? null,
    default: null,
    checked: options.check !== undefined,
  },
  config: (name) => Config.Redacted(name),
  check: options.check,
});

/** A random secret Executor makes once, e.g. to sign webhooks. */
export const generated = (
  options: { readonly description?: string } = {},
): Spec<Redacted.Redacted<string>> => ({
  declaration: {
    kind: "generated",
    label: null,
    description: options.description ?? null,
    default: null,
    checked: false,
  },
  config: (name) => Config.Redacted(name),
  check: undefined,
});

/** Every declaration in this bundle, for `describe()`. */
export const declarations: Array<SettingDeclaration> = [];
const checks = new Map<string, Check>();

export type Declared<S extends Record<string, Spec<unknown>>> = {
  readonly [K in keyof S]: S[K] extends Spec<infer A> ? Config.Config<A> : never;
};

/** Declare the app's settings and secrets. Each entry is also a `Config` for reading it. */
export const declare = <const S extends Record<string, Spec<unknown>>>(spec: S): Declared<S> => {
  const declared: Record<string, Config.Config<unknown>> = {};
  for (const [name, entry] of Object.entries(spec)) {
    const declaration = { name, ...entry.declaration };
    const at = declarations.findIndex((each) => each.name === name);
    if (at === -1) declarations.push(declaration);
    else declarations[at] = declaration;
    if (entry.check !== undefined) checks.set(name, entry.check);
    declared[name] = entry.config(name);
  }
  return declared as Declared<S>;
};

/** Runs a setting's own check, in the app's own context. */
export const runCheck = (setting: string): Effect.Effect<CheckResult> => {
  const check = checks.get(setting);
  if (check === undefined)
    return Effect.succeed({ status: "failed", message: `${setting} has no check` });
  return check.pipe(
    Effect.as<CheckResult>({ status: "ok", message: null }),
    Effect.catch((error) =>
      Effect.succeed<CheckResult>({ status: "failed", message: error.message }),
    ),
  );
};

/**
 * The app's `Config` source: the values Executor holds, then each declared setting's default,
 * so `Config.String("X")` and `settings.X` read the same. A declared
 * setting nobody has filled in fails where it is read, with a `ConfigError` that
 * names it and the page where a person sets it, so an app starts before its
 * settings are filled in and only the work that needs the value fails.
 */
export const configProvider = (
  values: Readonly<Record<string, string>>,
  url: string | null,
): ConfigProvider.ConfigProvider => {
  for (const declared of declarations)
    if (declared.kind === "secret" && values[declared.name] !== undefined)
      rememberSetting(declared.name, values[declared.name]!);
  return ConfigProvider.orElse(
    ConfigProvider.fromEnvRecord(values),
    ConfigProvider.make((path) => {
      const name = path.length === 1 && typeof path[0] === "string" ? path[0] : undefined;
      const declared = declarations.find((entry) => entry.name === name);
      if (declared === undefined) return Effect.succeed(undefined);
      if (declared.default !== null)
        return Effect.succeed(ConfigProvider.makeValue(declared.default));
      const where =
        url === null
          ? "on the app's settings page in Executor"
          : `on the app's settings page: ${url}`;
      return Effect.flatMap(CurrentMissing, (missing) => {
        missing?.add(declared.name);
        return Effect.fail(
          new ConfigProvider.SourceError({
            message: `The setting ${declared.name} has no value yet. A person sets it ${where}`,
          }),
        );
      });
    }),
  );
};

/**
 * Where the declared settings with no value that one piece of work read are collected: each
 * request and each start provides its own, so one never names another's settings.
 */
export const CurrentMissing = Context.Reference<Set<string> | undefined>(
  "apps/Settings/CurrentMissing",
  { defaultValue: () => undefined },
);
