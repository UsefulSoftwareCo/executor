import { readdirSync, readFileSync } from "node:fs";
import type { AstroIntegration } from "astro";
import { bundledLanguages } from "shiki";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { defineConfig } from "blume";
import { parseSiteOrigin, siteOrigin } from "@executor-js/marketing/site-origin";
import { assetsInlineLimit } from "@executor-js/marketing/script-assets";
import { releaseCommandMarkdown } from "./release-commands.ts";
import { release } from "../../scripts/releases/config.ts";

const localFamily = (name: string, file: string) => ({
  name,
  variants: [
    { src: `./fonts/${file}.woff2`, style: "normal" as const },
    { src: `./fonts/${file}-italic.woff2`, style: "italic" as const },
  ],
});
const geist = localFamily("Geist", "geist-latin");
const geistMono = localFamily("Geist Mono", "geist-mono-latin");

const analyticsKey = process.env.PUBLIC_POSTHOG_KEY;
const analyticsPath = process.env.PUBLIC_POSTHOG_PATH ?? "";
if (analyticsKey && !/^\/api\/[a-f0-9]{16}$/.test(analyticsPath))
  throw new Error("PostHog proxy path is missing from this build");
const environment = process.env.PUBLIC_EXECUTOR_ENVIRONMENT ?? "";
const cloudMcpOrigin = "https://mcp.executor.sh";
const mcpOrigin = parseSiteOrigin(
  process.env.EXECUTOR_MCP_ORIGIN,
  "EXECUTOR_MCP_ORIGIN",
  cloudMcpOrigin,
);

const analyticsSettings = `(function(){
  var queued = window.posthog && window.posthog._i && window.posthog._i[0];
  if (!queued) return;
  var path = ${JSON.stringify(analyticsPath)};
  Object.assign(queued[1], {
    defaults: "2025-05-24",
    // One delivery hop, over the browser's own beacon transport, to a neutral
    // path the Worker rewrites onto PostHog ingestion. Returning null stops
    // the SDK's own send, so no vendor capture path or compression and
    // version query signature ever leaves the page. Consent, identity,
    // session attribution and campaign properties all run before this point.
    before_send: function (event) {
      if (event) {
        try {
          var body = new Blob([JSON.stringify(event)], { type: "application/json" });
          if (!navigator.sendBeacon(path + "/push", body)) console.warn("Could not queue analytics event");
        } catch (error) { console.warn("Could not encode analytics event"); }
      }
      return null;
    },
    ui_host: ${JSON.stringify(process.env.PUBLIC_POSTHOG_HOST ?? "https://us.posthog.com")},
    autocapture: false,
    // Blume captures a view per client-router navigation itself; this covers
    // the initial load only.
    capture_pageview: true,
    persistence: "localStorage",
    disable_session_recording: true,
    capture_exceptions: false,
    person_profiles: "identified_only",
    // Registered before the first capture, so every documentation event
    // carries the same surface properties as the marketing site.
    loaded: function (client) {
      client.register({
        product_version: "v2",
        surface: "docs",
        environment: ${JSON.stringify(environment)},
        executor_test: ${String(environment.startsWith("test-"))},
      });
    },
  });
})();`;

const errors: AstroIntegration = {
  name: "executor-docs-errors",
  hooks: {
    "astro:config:setup": ({ updateConfig }) => {
      updateConfig({
        vite: {
          build: { sourcemap: "hidden", assetsInlineLimit },
          plugins: process.env.SENTRY_AUTH_TOKEN
            ? [
                sentryVitePlugin({
                  telemetry: false,
                  sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] },
                }),
              ]
            : [],
        },
      });
    },
  },
};
const contentRoot = new URL("./content/", import.meta.url);
const fencedLanguages = new Set([
  "yaml",
  ...readdirSync(contentRoot, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.mdx?$/u.test(file))
    .flatMap((file) =>
      [
        ...readFileSync(new URL(file, contentRoot), "utf8").matchAll(
          /^\s*(?:`{3,}|~{3,})([A-Za-z][\w+-]*)/gmu,
        ),
      ].map((match) => match[1] ?? ""),
    ),
]);
const highlightedGrammars = (
  await Promise.all(
    Object.entries(bundledLanguages)
      .filter(([name]) => fencedLanguages.has(name))
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([, load]) => load()),
  )
).flatMap((grammar) => grammar.default);

const highlighting: AstroIntegration = {
  name: "executor-docs-highlighting",
  hooks: {
    "astro:config:setup": ({ updateConfig }) => {
      updateConfig({ markdown: { shikiConfig: { langs: highlightedGrammars } } });
    },
  },
};

const executor1DocsRedirects = [
  { from: "/hosted/docker", to: "/run/self-host/from-executor-1" },
  { from: "/hosted/cloudflare", to: "/run/self-host/from-executor-1" },
  { from: "/hosted/cloud", to: "/where-to-run" },
  { from: "/hosted/tracing", to: "/run/tracing" },
  { from: "/local/cli", to: "/run/cli" },
  { from: "/local/desktop", to: "/desktop" },
  { from: "/mcp-proxy", to: "/mcp" },
  { from: "/concepts/integrations", to: "/concepts/apps-and-versions" },
  { from: "/concepts/connections", to: "/concepts/providers-and-accounts" },
  { from: "/concepts/policies", to: "/concepts/tools-and-approvals" },
];

export default defineConfig({
  integrations: [errors, highlighting],
  title: "Executor docs",
  description: "Connect your accounts once, then use them from the dashboard or any MCP client.",
  content: { root: "content" },
  seo: { og: { logo: "/executor-og-logo.svg" } },
  ...(analyticsKey === undefined
    ? {}
    : {
        analytics: {
          posthog: { key: analyticsKey, host: analyticsPath },
          scripts: [{ content: analyticsSettings }],
        },
      }),
  deployment: { output: "static", site: siteOrigin, base: "/docs" },
  redirects: [
    {
      from: "/changelog/through-2-0-0-beta-61",
      to: "/changelog/through-2-0-0-beta-77",
    },
    {
      from: "/concepts/apps-and-deployments",
      to: "/concepts/apps-and-versions",
    },
    ...executor1DocsRedirects,
  ],
  theme: {
    accent: { light: "#111111", dark: "#ededed" },
    mode: "system",
    radius: "md",
    fonts: { display: geist, body: geist, mono: geistMono },
  },
  ai: {
    markdownComponents: {
      ReleaseCommand: ({ props }) => releaseCommandMarkdown(props.product),
      ReleaseDesktopLink: () =>
        `[Download the desktop installer.](${release.cloudOrigin}/#install)`,
    },
    llmsTxt: {
      enabled: true,
      details: [
        "## When to use Executor",
        "",
        "Executor stores credentials for services you already use and turns them into tools.",
        "Connect an account once, then call the app through one MCP endpoint.",
        `For Executor Cloud, connect to \`${cloudMcpOrigin}/mcp\`.`,
        ...(mcpOrigin === cloudMcpOrigin
          ? []
          : [`This build uses the MCP endpoint \`${mcpOrigin}/mcp\`.`]),
        "For a local or self-hosted instance, use that instance's origin followed by `/mcp`.",
      ].join("\n"),
    },
  },
  navigation: {
    sidebar: [
      {
        label: "Getting started",
        items: ["/", "/quickstart", "/where-to-run", "/connect-an-account"],
      },
      {
        label: "Agents and MCP",
        items: [
          "/mcp",
          "/mcp/code-mode",
          "/mcp/approval-modes",
          "/mcp/scoped-connections",
          "/mcp/events",
          "/mcp-clients",
          "/api-keys",
        ],
      },
      {
        label: "Apps",
        items: [
          "/apps",
          "/apps/add",
          "/apps/tools",
          "/apps/versions",
          "/apps/source-and-git",
          "/apps/share-and-copy",
          "/apps/publish",
          "/apps/executor-app",
        ],
      },
      { label: "Automation", items: ["/workflows", "/schedules", "/webhooks", "/approvals"] },
      { label: "Skills", items: ["/skills"] },
      {
        label: "Concepts",
        items: [
          "/concepts/providers-and-accounts",
          "/concepts/apps-and-versions",
          "/concepts/tools-and-approvals",
          "/concepts/organizations-and-access",
          "/concepts/publishing-on-atproto",
        ],
      },
      {
        label: "Build an app",
        items: [
          "/build",
          "/build/tools",
          "/build/accounts",
          "/build/import",
          "/build/storage",
          "/build/ui",
          "/build/input-and-approvals",
          "/build/skills",
          "/build/upgrades",
          "/desktop-apps",
        ],
      },
      { label: "Desktop app", items: ["/desktop", "/desktop/troubleshooting"] },
      { label: "Cloud", items: ["/cloud/sso"] },
      {
        label: "CLI and local",
        items: [
          "/run/cli",
          "/run/cli/background-server",
          "/run/cli/from-a-shell",
          "/run/cli/upgrade",
        ],
      },
      {
        label: "Self-host",
        items: [
          "/run/self-host",
          "/run/self-host/deploy",
          "/run/self-host/sign-in-and-sso",
          "/run/self-host/oauth-clients",
          "/run/self-host/storage-and-updates",
          "/run/self-host/from-executor-1",
          "/run/tracing",
          "/run/usage-analytics",
        ],
      },
      {
        label: "Organizations, accounts and Cloud",
        items: [
          "/organizations/members",
          "/organizations/groups",
          "/organizations/settings",
          "/cloud/billing",
          "/account",
          "/activity",
          "/security/credentials",
        ],
      },
      {
        label: "Reference",
        items: [
          "/reference/cli",
          "/reference/self-host-env",
          "/reference/mcp",
          "/reference/skills",
          "/changelog",
        ],
      },
    ],
  },
});
