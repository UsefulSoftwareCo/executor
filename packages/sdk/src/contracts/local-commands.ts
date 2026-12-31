import { Schema } from "effect";

export const localCommandsHost = "local-commands.executor.internal";
export const localCommandsOrigin = `https://${localCommandsHost}`;
export const localCommandAppHeader = "x-executor-app";
export const localCommandSecretHeader = "x-executor-secret-";
export const localCommandRefusedHeader = "x-executor-refused";

const withoutNull = Schema.makeFilter((value: string) => !value.includes("\0"), {
  expected: "text without null characters",
});
const Text = Schema.String.check(withoutNull);

const variableName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
export const VariableName = Schema.String.check(Schema.isPattern(variableName));
export const SecretReference = Schema.Struct({ secret: VariableName });
export type SecretReference = typeof SecretReference.Type;

export const LocalCommandArgument = Schema.Union([
  Text,
  Schema.NonEmptyArray(Schema.Union([Text, SecretReference])),
]);
export type LocalCommandArgument = typeof LocalCommandArgument.Type;

export const LocalCommandVariable = Schema.Union([
  Text,
  Schema.Struct({ secret: Schema.Literal(true) }),
]);

const codeLoading = new RegExp(
  `^(?:${[
    "path|pathext|comspec|shell|editor|visual|pager|browser|env|bash_env|shellopts|prompt_command",
    "home|homedrive|homepath|userprofile|appdata|localappdata|programdata|systemroot|windir|te?mp|tmpdir|xdg_.*",
    "ld_.*|dyld_.*|(?:https?|all|no|ftp)_proxy|ssl_cert_.*|curl_ca_bundle|requests_ca_bundle",
    "node_(?:options|path|extra_ca_certs|tls_.*|repl_.*)|npm_config_.*|pnpm_config_.*|pnpm_home|yarn_(?:registry|npm_registry_server|rc_filename)|bun_.*|deno_(?:dir|cert|tls_.*)|electron_run_as_node",
    "python.*|pip_.*|pipx_.*|uv_.*|virtual_env|ruby(?:opt|lib|shell)|gem_(?:home|path|host)|bundle_(?:gemfile|path|config)|perl5?(?:opt|lib|db)",
    "java_(?:home|opts|tool_options)|_java_options|jdk_java_options|classpath|dotnet_.*|cargo_(?:home|build_.*|target_.*|registr.*)|rust(?:c.*|up_.*|flags)|go(?:path|root|proxy|flags|bin|env|toolchain|sumdb|private)",
    "docker_(?:host|config|context)|git_(?:ssh.*|exec_path|config.*|askpass|proxy_.*|template_dir)|ssh_(?:askpass.*|auth_sock)",
    "openssl_(?:conf.*|modules|engines)|zdotdir|gconv_path|kubeconfig|aws_(?:config_file|shared_credentials_file)",
  ].join("|")})$`,
  "i",
);

export const loadsCode = (variable: string) => codeLoading.test(variable);

const argumentSecrets = (argument: LocalCommandArgument) =>
  typeof argument === "string"
    ? []
    : argument.flatMap((piece) => (typeof piece === "string" ? [] : [piece.secret]));

const CommandFields = Schema.Struct({
  command: Schema.NonEmptyString.check(withoutNull),
  args: Schema.Array(LocalCommandArgument),
  cwd: Schema.optionalKey(Schema.NonEmptyString.check(withoutNull)),
  env: Schema.Record(Schema.String, LocalCommandVariable).check(
    Schema.makeFilter((variables) => {
      const wrong = Object.keys(variables).find((name) => !variableName.test(name));
      return wrong === undefined
        ? undefined
        : `${JSON.stringify(wrong.slice(0, 128))} is not a variable name. Use letters, digits and underscores, and don't start with a digit.`;
    }),
  ),
});

const plainlyCredential =
  /(?:^|_)(?:API_?KEY|ACCESS_?KEY|SECRET_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PAT)$/i;

export const secretsInTheYes = (command: typeof CommandFields.Type) =>
  [
    ...new Set([
      ...Object.entries(command.env).flatMap(([name, value]) =>
        typeof value === "string" || plainlyCredential.test(name) ? [] : [name],
      ),
      ...command.args.flatMap(argumentSecrets),
    ]),
  ].sort();

export const localCommandSecrets = (command: typeof CommandFields.Type) =>
  [
    ...new Set([
      ...Object.entries(command.env).flatMap(([name, value]) =>
        typeof value === "string" ? [] : [name],
      ),
      ...command.args.flatMap(argumentSecrets),
    ]),
  ].sort();

export const LocalCommand = CommandFields.check(
  Schema.makeFilter((command) => {
    const secrets = localCommandSecrets(command);
    const hidden = secrets.find(loadsCode);
    if (hidden !== undefined)
      return `${hidden} can decide which code runs, so its value must be visible and can't be a secret.`;
    if (new Set(secrets.map((name) => name.toLowerCase())).size !== secrets.length)
      return "Two secret names differ only in upper and lower case. Rename one.";
    return undefined;
  }),
);
export type LocalCommand = typeof LocalCommand.Type;
export const LocalCommandJson = Schema.fromJsonString(LocalCommand);
