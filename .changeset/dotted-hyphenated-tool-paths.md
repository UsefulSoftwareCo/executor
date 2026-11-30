---
"@executor-js/mcp": patch
"@executor-js/app-templates": patch
---

`call`, `describe` and `search` accept the dotted form of a path whose app slug
has a hyphen or starts with a digit, such as `tools.my-app.sources.add`. It
names the same tool as `tools["my-app"].sources.add` and `my-app.sources.add`.
Before, `call` answered `UnknownTool` with no closest paths, `describe` listed
the path as missing with no matches, and `search` found nothing in that
namespace. A program passed to `execute` is JavaScript, where that form is a
subtraction, so it still needs brackets there. The Executor app's `executor` and
`code-mode` skills show the bracket form.
