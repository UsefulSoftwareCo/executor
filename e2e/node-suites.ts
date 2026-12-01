export const nodeSuiteScripts: ReadonlyArray<string> = [
  "apps-next:test",
  "e2e:apps-next",
  "e2e:apps-next-many",
  "e2e:apps-next-failing",
  "e2e:apps-next-page",
  "e2e:apps-records",
  "e2e:apps-settings-cipher",
  "e2e:apps-two-organisations",
  "e2e:apps-r2-stores",
  "e2e:vendor-set-digest",
  "e2e:member-tools",
  "e2e:graphql-tools",
  "e2e:openapi-tools",
  "e2e:skills-github",
  "e2e:cloud-apps-host-tables",
  "e2e:cloud-control-failure-cause",
  "e2e:cloud-domain-pending-wake",
  "e2e:cloud-format-lookup-failure",
  "e2e:cloud-mcp-pass-through-labels",
  "e2e:cloud-public-rate-limit",
  "e2e:cloud-recheck-hook-refused",
  "e2e:hosted-activate-missing-version",
];

export const nodeSuiteInputs: ReadonlyArray<string> = [
  "packages/",
  "apps/hosted/",
  "apps/local/",
  "e2e/support/",
  "e2e/sdk/",
  "e2e/tests/",
  "e2e/node-suites.ts",
  "package.json",
  "bun.lock",
  ".github/workflows/checks.yml",
];

export const nodeSuitesChanged = (files: ReadonlyArray<string>) =>
  files.some((file) =>
    nodeSuiteInputs.some((input) =>
      input.endsWith("/") ? file.startsWith(input) : file === input,
    ),
  );

export const notRunInChecks: Readonly<Record<string, string>> = {
  "vendor-install.config.ts":
    "Reaches the public npm registry and waits out an install's timeout; run by hand (bun run e2e:vendor-install).",
  "subrequest-depth.config.ts":
    "Needs a Cloudflare API token and a deployed stage's MCP key and URL. Predates the new app format and is not wired here.",
  "welcome-email.config.ts":
    "Needs a Cloudflare API token and a deployed stage's email capture. Predates the new app format and is not wired here.",
  "billing.config.ts":
    "Needs a hosted stage with a billing provider configured. Predates the new app format and is not wired here.",
  "chatgpt-sign-in.config.ts":
    "Needs the ChatGPT callback, edge and preview origins of a deployed stage. Predates the new app format and is not wired here.",
  "desktop-update.config.ts":
    "Stands in for Squirrel.Mac, so it runs only on macOS. Predates the new app format and is not wired here.",
  "local-upgrade-rollback.config.ts":
    "Needs a packaged local entry and the previous released version, which only a release build makes.",
};
