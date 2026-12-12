export const BROWSER_SKILL_NAME = "browser-control";

export const BROWSER_SKILL_PATH = `skills/${BROWSER_SKILL_NAME}/SKILL.md` as const;

export const BROWSER_SKILL_CONTENT = `---
name: browser-control
description: Use Executor Browser to read and control connected Chrome tabs, target the right browser, fill forms, wait for changes, and diagnose failures with DevTools.
---

# Executor Browser

## Connect and check access

1. Search the installed app's namespace and use the returned paths and linked \`accountId\`. If the app is unavailable, check its Accounts tab. A connected extension alone does not establish an app account.
2. Use \`ping\` to test the connection and \`session.status\` to check \`mode\`, \`allowedHosts\`, \`advanced\` and \`expiresAt\`. When several browsers are connected or one is reconnecting, pass the bare \`connection\` name shown in the side panel, such as \`chrome-linux\`. Keep it on every call.
3. In Executor's \`execute\`, use JavaScript. Replace the example account, app slug and connection with the values for this task. Inspect \`isError\` before using the result.

\`\`\`js
const accountId = "ACCOUNT_ID";
const input = { connection: "chrome-linux" };
const r = await tools["executor-browser"].session.status({ accountId, input });
if (r.isError) return r.content[0].text;
const state = r.structuredContent ?? JSON.parse(r.content[0].text);
return { mode: state.mode, advanced: state.advanced, expiresAt: state.expiresAt };
\`\`\`

For direct browser MCP, call short tool names such as \`session.status\` with the inner arguments only. Batch dependent calls in order and return just the fields you need. Resume paused calls after approval. Do not repeat a submitted action after a timeout, disconnect or ambiguous result. Read the current page first.

## Choose a tab and target

- Use \`tabs.list\` for existing tabs or \`tabs.open\` with \`active: false\` for background work. Pin \`tabId\` from the chosen tab or the returned \`tab.id\`. \`navigate\`, \`back\`, \`forward\` and \`reload\` can change the document. On \`NO_TARGET_TAB\`, check the tab list before choosing a replacement. \`tabs.close\` requires an explicit tab ID.
- Prefer \`find\` for a known selector, text or role. It searches before applying the result limit. Use \`exact: true\` to narrow text matches. Check for multiple matches. Pass the chosen match's \`selector\` and \`frameId\` together. An allowed-sites list disables subframe targeting.
- Use \`snapshot\` for structure or form state. Pass a node's \`index\` as \`nodeIndex\` only with the latest snapshot of that tab. Take another snapshot after navigation, even at the same URL, after a frame or element is replaced, or on a stale handle error. If \`snapshot.truncated\` is true, use \`find\` to check for missing controls.
- \`wait\` needs a condition. For elements, \`visible\` is the default, \`hidden\` accepts hidden or absent elements, and \`gone\` requires absence. A URL substring alone waits for a match, or for it to stop matching with \`gone\` or \`hidden\`. With both a URL and an element condition the URL must match. The default is 10 seconds and the maximum is 120 seconds. Skip sleeps and redundant waits.

## Act and verify

- Use \`click\`, \`dblclick\` or \`hover\` with a selector, a current snapshot index or both viewport coordinates. On an obscured target, inspect the overlay and choose a visible control. With DevTools on, native input works in the active tab's top frame. Background tabs and subframes use DOM pointer events.
- \`focus\` moves focus to a field. \`type\` replaces text by default. Use \`append: true\` to append or \`submit: true\` to submit once. Without a target, typing requires a focused editable field. \`press\` needs an active tab. Use \`tabs.activate\` only when necessary. A targeted key fails if the element cannot receive focus.
- \`check\` defaults to checked. Verify the resulting state, particularly on disabled or cancelled controls. To change a radio selection choose a different option. \`select\` accepts option values or labels in \`values\`. An empty array clears a multi-select.
- \`scroll\` with just a target brings it into view. Use \`x\` and \`y\` for absolute offsets or \`deltaX\` and \`deltaY\` for relative motion. \`upload\` accepts file names without paths and base64 data. The entire MCP request must fit in 1 MiB.
- Check the resulting page or form state before reporting success. If \`dialogOpen\` is true, inspect the dialog and handle it once with \`dialog.handle\` when authorized. The default is dismissal. Do not repeat the action that opened it.

## DevTools and access limits

Use \`screenshot\` for visual details. Viewport capture can briefly activate a background tab. Full-page capture, \`pdf\`, \`viewport.set\`, \`evaluate\`, \`console.list\`, \`network.list\` and \`dialog.handle\` require Developer tools. Keep image and PDF data out of text output. Return metadata from \`structuredContent\`.

- \`evaluate\` runs in the top frame and awaits promises by default. Return small, plain values. If \`navigated\` is true, the code ran and its value was withheld. Inspect the new page.
- Console and network capture begins when the debugger attaches. Start capture before reproducing a problem. Use \`clear: true\` only to discard history. Network entries omit query strings, fragments, headers and bodies. Restore viewport changes with \`viewport.set\` and \`reset: true\`.
- \`TAB_OUTSIDE_EXECUTOR_GROUP\` limits work to the Executor group. \`downloads.list\` requires all-tabs access or a site filter. \`HOST_NOT_IN_ALLOWLIST\` means the host is unavailable. Browser-internal pages and the Executor server itself are off limits.
- On \`CONTROL_SESSION_REQUIRED\` or \`ADVANCED_MODE_DISABLED\`, explain which side-panel setting the task requires. Do not retry access denials or change permissions. Use \`session.stop\` only at the user's request. Only the user can restart timed access.
`;

export const BROWSER_SKILL_FILE = {
  path: BROWSER_SKILL_PATH,
  content: BROWSER_SKILL_CONTENT,
} as const;
