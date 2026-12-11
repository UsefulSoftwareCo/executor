export const notDeployInputs: ReadonlyArray<{ readonly path: RegExp; readonly holds: string }> = [
  { path: /^notes\//, holds: "engineering notes" },
  {
    path: /^\.github\/workflows\/(?!deploy\.yml$)[^/]+$/,
    holds: "workflows other than Deploy, which calls no other workflow",
  },
  { path: /^[^/]+\.md$/, holds: "the repository's own documents" },
  {
    path: /^patches\/[^/]+\.md$/,
    holds:
      "notes on each dependency patch: bun applies only the `.patch` files the root manifest names",
  },
  {
    path: /^\.github\/pull_request_template\.md$/,
    holds: "the pull request template, which only GitHub's web form reads",
  },
];
