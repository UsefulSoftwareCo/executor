---
name: app-publishing
description: Get an app ready for Explore and publish it. Package name, description, title and version, icon, README, screenshots, an interactive preview, a privacy check, and deploy, verify and publish, for Apps v1 and Apps v2.
---

# Publish an app to Explore

A published app is a public listing on `executor.sh/explore`: anyone can read
its source and install their own copy. The listing shows the app's icon, title,
`@handle · vX.Y.Z`, description, README and screenshots, and for an Apps v2 app
with a page, a live demo that runs offline in the visitor's browser. Connected
accounts and app data are never published.

An app is **Apps v2** when `package.json` depends on `apps` 2 or later
(`"apps": "^2..."`), and **Apps v1** otherwise. Most steps are the same; the
icon and the interactive preview differ.

Work in the app's own source (`executor apps source`, `commit`, `deploy`, or
Git). Change only listing files unless the user asked for more.

## package.json

```json
{
  "name": "@acme.executor.community/release-notes",
  "version": "1.2.0",
  "description": "Turn merged pull requests into release notes your team can edit and share.",
  "executor": {
    "title": "Release Notes",
    "screenshots": [{ "path": "ui/public/screenshots/01-overview.png", "alt": "This week's notes" }]
  }
}
```

- `name` is `@<scope>/<slug>`: the organization's publishing scope (shown in
  the Publish dialog and refusals) and a lowercase slug of letters, numbers
  and hyphens. The slug is the listing's address; keep it when republishing.
- `description` is one plain sentence, at most 2,000 characters, about what the
  person gets, not how it is built. Explore cards show only its start, so lead
  with the point.
- `executor.title` is the name people see (1 to 120 characters). Without it,
  Explore title-cases the slug.
- `version` is semver. Bump it on every republish: patch for fixes, minor for
  new tools or screens, major for breaking changes.
- Remove `"private": true` if a template added it.
- `executor.screenshots` is optional; it picks screenshots and gives them alt
  text. Without it, Explore takes the images in `ui/public/screenshots/`.

## Icon

**Apps v2:** commit `ui/icon.svg`. It must be one `<svg
xmlns="http://www.w3.org/2000/svg">` element with no `<script>`,
`<foreignObject>`, `on*` attributes, DOCTYPE, processing instructions or `href`
to anything but `#id` inside the file. Keep it at most 24 KiB, which fits the
32 KiB data URI a listing keeps. Use a square `viewBox`, a solid shape that
reads at 24 px, and no text smaller than the icon itself.

**Apps v1:** declare an inline icon on `defineApp`:

```ts
export default defineApp({
  icons: [{ src: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0i..." }],
  // ...
});
```

The `src` must be base64 `data:image/svg+xml`, `png`, `webp` or `jpeg`; an
`https:` URL shows on the dashboard but not on a listing. Prefer one icon with
no `theme`, or add a `theme: "light"` one; the listing keeps that. A v1 icon is
read from a build, so **deploy the commit** after adding it. A later commit
that changes only `README.md` or package.json's `name`, `description` or
`executor.title` keeps the icon of that build.

## README.md

Write the root `README.md` for someone deciding whether to install the app:

1. One or two sentences on what it does and who it's for.
2. Key capabilities as a short list.
3. The tools an agent can call, each with one line on what it does.
4. An "In action" section: two or three requests a person might make and what
   happens, using made-up data.
5. Accounts or settings it needs and how to connect them.

No placeholder text, internal notes, raw source dumps, TODOs or setup steps
only the author needs. At most 512 KB of Markdown.

## Screenshots

Up to 5 images under `ui/public/screenshots/`, PNG, WebP or JPEG, at most 2 MB
each. Explore shows them in path order, so name them `01-overview.png`,
`02-detail.png` and so on, or list them in `executor.screenshots` with alt
text. Capture the app's real page at a desktop width (about 1440x900) with
clean demo data: invented names, `example.com` addresses, no real accounts,
tokens, customers or internal URLs. Crop browser chrome and personal
bookmarks. Larger files and other formats are skipped.

## Skills (static skill packs and app skills)

Any directory at `skills/<name>/SKILL.md` (with YAML frontmatter declaring a
matching `name` and a short `description`, plus optional companion `.md` files
in the same folder) is automatically extracted when you publish. Explore renders
an interactive **Skill Reader** so visitors can browse every skill and its
companion docs directly on the listing page before installing. A skills-only
app with no UI does not need screenshots or `preview.ts`.

## Interactive preview (Apps v2 with a page)

An Apps v2 app with `ui/index.html` may add a root `preview.ts`. Explore then
runs the app's own server and page in the visitor's browser over SQLite in
WASM, with no Executor and no network. Apps v1 and apps without a page have no
preview.

```ts
import * as Preview from "apps/preview";
import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Preview.define({
  session: { id: "maya", name: "Maya Chen", email: "maya@example.com" },
  settings: { GREETING: "Welcome" },
  tokens: { "github:maya": "demo-token" },
  http: Preview.respond((request) =>
    request.url === "https://api.github.com/user" ? Response.json({ login: "maya" }) : undefined,
  ),
  seed: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO items (user_id, title, created_at) VALUES (${"maya"}, ${"Plan the launch"}, ${now})`;
  }),
});
```

- `session` is who the page is signed in as; `settings` and `tokens` work as
  in `apps/testing`; `now` sets where the clock starts.
- `seed` is an Effect run after migrations and app registration, before the
  page loads, with `SqlClient`, `KeyValueStore`, `HttpClient` and settings as
  `Config`. Write realistic demo data, including any app events the page shows.
- `http` answers the app's outbound requests and every linked account's
  `http`. `Preview.respond(fn)` answers from a function; a request it returns
  `undefined` for fails as offline. For mocks that keep state, pass a factory,
  `http: () => Preview.respond(...)` or `() => HttpClient.make(...)`, so
  **Reset demo** starts from fresh state.
- `preview.ts` and everything the app imports must run in a browser: no
  `node:*` imports, filesystem or child processes.
- The preview page has an opaque origin (`self.origin === "null"`) and no
  network. Use relative URLs such as `_executor/icon.svg`, and make a custom
  router accept an opaque origin instead of comparing against a host.
- The deploy builds the preview. A preview that can't be built is a deploy
  warning, never a failed deploy; read the warning, fix it and deploy again.
  Publishing attaches the preview a deploy of the same code built, so deploy
  before publishing.

## Privacy and hygiene check

Before publishing, search every file that will be public:

```sh
grep -rnIiE --exclude-dir=node_modules "[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|api[_-]?key|bearer [a-z0-9]|sk-[a-z0-9]{8}|xox[bp]-|ghp_|github_pat_|localhost:[0-9]|\.internal\b|\.corp\b" .
```

Then check by eye for people's names, email addresses, organization or
customer names, internal hostnames and URLs, account IDs, API keys or tokens,
and real customer data in seeds, fixtures, screenshots and the README. Replace
them with invented data. `.env` files, `.npmrc`, `node_modules/`, `.git` and
`.executor` can't be published; delete test fixtures, scratch files and build
output the app doesn't need. A listing holds at most 512 code files and 4 MB
of code.

## Deploy, verify and publish

1. Commit the listing changes, then deploy that commit:
   `executor apps deploy --app <app-id> --commit <commit>`. Deploying records a
   v1 icon and builds a v2 preview; read any warnings.
2. Open the app's **Publish** dialog. Its listing preview shows the icon,
   title, `@handle · version`, description and which of icon, description,
   README, screenshots and preview are present. Fix anything missing and
   repeat step 1.
3. Ask the user to review the listing before it goes public. Publishing
   shares the source with everyone; never publish without their go-ahead.
4. Publish from the dialog, or with the CLI:
   - `executor apps publish --app <app-id> --commit <commit>` updates the
     listing to that commit.
   - `executor apps publish-version --app <app-id> --commit <commit>
[--visibility public|private]` publishes a signed, immutable version; its
     `version` must be new. `private` keeps it to the organization. A package
     keeps the visibility of its first version.
5. Check `executor apps published` and open the listing on Explore.

To update a listing, make the change, bump `version`, deploy and publish the
new commit. Existing installed copies keep the version they installed.
`executor apps unpublish --package <name>` removes a listing; copies keep
working.
