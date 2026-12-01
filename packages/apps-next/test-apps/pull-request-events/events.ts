import { McpServer } from "apps";
import { Schema } from "effect";

export const PullRequestOpened = McpServer.event("pull_request.opened", {
  description: "A pull request was opened on a member's repository",
  payload: Schema.Struct({
    repository: Schema.String,
    title: Schema.String,
    url: Schema.String,
  }),
  filters: ["repository"],
});
