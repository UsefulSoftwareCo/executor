# GitHub workflow schema

`scripts/workflow-schema/github-workflow.json` is the JSON schema for GitHub Actions workflow files
published by the SchemaStore project (https://json.schemastore.org/github-workflow.json), under the
Apache License 2.0. It is kept here, unchanged, so `scripts/check-workflows.ts` (the `workflows`
step of `bun run check`) needs no network.

When GitHub adds workflow syntax the schema does not know yet, the check refuses it: download the
current file from that address over this one, run `bun run check`, and commit the new file on its
own.
