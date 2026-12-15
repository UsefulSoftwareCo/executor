import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

const endpoints = [
  http("*", "/api/browser-bridge/*"),
  http("GET", "/browsers"),
  http("GET", "/browsers/sessions"),
  http("DELETE", "/browsers/sessions/:sessionId"),
] as const;

export const feature: Feature = {
  id: "tools.browser",
  title: "Control a connected browser",
  summary:
    "A browser extension connects to this server, and agents drive that browser through the Executor Browser app (via Executor's MCP and CLI) or the direct browser MCP endpoint.",
  reaches: [
    reach(
      "local-api",
      [
        "Connect Executor Browser with the server API key or a full-consent local OAuth token",
        "Call a browser tool",
      ],
      endpoints,
    ),
    reach(
      "self-host-api",
      [
        "Connect Executor Browser with Sign in with Executor or an organization API key",
        "Call a browser tool",
      ],
      endpoints,
    ),
    reach(
      "self-host-web",
      ["Open Browsers in the sidebar"],
      [route("/org/$organizationSlug/browsers")],
    ),
    reach(
      "cloud-api",
      [
        "Connect Executor Browser with Sign in with Executor or an organization API key",
        "Call a browser tool",
      ],
      endpoints,
    ),
    reach(
      "cloud-web",
      ["Open Browsers in the sidebar"],
      [route("/org/$organizationSlug/browsers")],
    ),
  ],
  behaviors: [
    {
      id: "connect",
      outcome: "works",
      observed:
        "A browser that presents a valid API key or full-consent OAuth grant opens a session and is listed for that credential.",
      proof:
        "The session list and Browsers page identify the connected browser. The dashboard links to extension installation and app account setup and shows when timed control expires.",
    },
    {
      id: "drive",
      outcome: "works",
      observed: "An agent calls a tool and the connected browser runs it.",
      proof:
        "Invalid arguments are rejected before dispatch. A call reaches the selected browser, and an ambiguous call asks for a connection. Cloud preserves queued calls during a negotiated WebSocket refresh.",
      surfaces: ["local-api", "self-host-api", "cloud-api"],
    },
    {
      id: "refuse-limited-grant",
      outcome: "refuses",
      observed:
        "A missing or rejected key, and a grant that is not full consent, cannot open a session or call a tool.",
      proof:
        "Missing or invalid credentials answer 401, a limited grant answers 403, and a limited grant does not count as signed in on the status page. Cloud returns 503 on a temporary credential lookup failure and keeps the session connected.",
      surfaces: ["local-api", "self-host-api", "cloud-api"],
    },
  ],
};
