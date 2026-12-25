import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-trace-sampling",
  kind: "invariant",
  tests: {
    "only-the-busiest-workers-are-sampled": {
      title:
        "Production samples Cloudflare's own traces at 1% on AppData, AppsHost, Api, McpServer, AppPages, AppsCapabilities, AppsControl and Marketing, keeps every trace of every other traced Worker, and leaves each Worker's logs and tail consumer alone",
      invariant: "cloud-traces-sampled-only-on-the-busiest-workers",
    },
  },
} as const satisfies TestFile;
