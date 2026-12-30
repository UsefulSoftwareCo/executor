import "./split-views-development.ts";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { keepsServerView, serverViewUpdates } from "./split-views-cases.ts";
import { serverHtml } from "./split-views-page.ts";
import declarations from "./split-views-strict.verifies.ts";

tests(declarations, {
  "strict-mode-keeps-the-server-view": property(
    serverViewUpdates,
    keepsServerView("page", { strict: true }),
    { setup: Effect.promise(serverHtml) },
  ),
});
