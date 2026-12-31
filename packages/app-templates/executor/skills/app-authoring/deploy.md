## Local source with the CLI

Use this path when you can run shell commands and `executor apps --help` works.
If the command is missing, or it has no `framework` subcommand, install the
current release. An older CLI can also fail against a newer host with `NotFound`
or `UnexpectedResponse`. Install it with npm, or without Node on macOS or Linux
with the install script:

```sh
npm i -g executor@beta --include=optional
curl -fsSL https://executor.sh/docs/install.sh | sh
```

Keep the `beta` tag. If `executor apps` is still missing afterwards, the
computer's `executor` runs the previous Executor. Then write
`EXECUTOR_MAJOR=2 npx executor@beta` in place of `executor` in every command,
such as `EXECUTOR_MAJOR=2 npx executor@beta apps --help`. After the install
script, write `~/.local/bin/executor` instead. Installing globally changes the
user's machine, so ask first if that has not been approved.

Keep one directory per app with `index.ts` and `package.json` at its root. The
CLI sends the whole directory, skipping `.git`, `node_modules` and `.DS_Store`.
Keep scratch files out of it; files missing from the directory are deleted
from the app. `--files` also accepts a JSON file holding an array of
`{ "path", "content" }` objects.

Code, every file outside `ui/public/`, is UTF-8 text: at most 4,096 files and
16 MiB of file contents, on every host. Each of the app's own JavaScript or
TypeScript files is at most 2,000,000 bytes (2 MB). JSON files are outside this
limit, so keep a large document such as an OpenAPI description in a `.json`
file. The host checks this limit while it builds, not the CLI before uploading:
a build that reaches a larger file of the app's own fails with
`VersionBuildFailed` at the `source` stage, naming the file, its size and the
limit; no app or version is created. Files inside npm packages the app imports
are not limited and are still compiled. On self-host and the local server a
build compiles on the thread that runs apps, so a large package file delays
every app call, and any other request served from that thread, while it
compiles: a 3,000,000-byte module of dense code took about 1.2 seconds in our
tests. Files under `ui/public/` are served as
they are and may be binary, such as images, fonts, audio, WebAssembly or a
prebuilt bundle: at most 10,000 files, each at most 32 MB and 1 GB in total.
Builds never load them; each deploy copies them to the host's own storage.
The CLI checks the other limits before it uploads anything. A source over them
fails with `SourceRejected`, which states the count or size and names the
largest files; a binary file outside `ui/public/` fails the same way and is
named. The host rejects a larger source with `SourceError` and HTTP 413.

A directory of at most 16 MiB in total is sent as files, with binary files as
base64. A larger one is pushed with Git: `executor apps create`, `commit` and
`deploy --files` do this themselves, send only the files the app does not
already hold, and split large uploads into several pushes. Deploy a directory
in one step with `executor apps deploy --app <app-id> --files ./app`.

Reading source lists a `ui/public/` file that is not UTF-8 text, or does not
fit beside the rest of the source, as `{ "path", "object", "size" }` without
its bytes. Send that entry back unchanged in a commit to keep the file. Through
`appManagement.commit`, send a small binary file as
`{ "path", "content": "<base64>", "encoding": "base64" }`. `executor apps source
--app <app-id> --out ./copy` writes every file, binary files included, and a
Git clone has them all.

Read these docs with
`executor skills --app executor --name app-authoring --file deploy.md`.

Commands use `--host`, then `EXECUTOR_HOST`, then the host the CLI signed in to
last. Without any of them, they use the local background Executor, starting it
if it is not running, and need no API key. A set
`EXECUTOR_API_KEY` is sent in place of the background Executor's own
credential, so it must be that server's current key. A `--host` that names
another local server, such as `http://127.0.0.1:4400`, needs that server's API
key in `EXECUTOR_API_KEY`; if the variable is unset, ask the user to set it, and
do not search files for it. For hosted Executor, run
`executor login` once; add `--host <origin>` for a self-hosted Executor.
It prints a link and a code and waits; ask the user to open the link, leave
**All apps** chosen and approve the code. The tool commands use the same
sign-in. Later commands use that host without `--host`.
`--organization` defaults to the organization you signed in to.

A command that fails exits with status 1. Its standard error states the
message, the error code, the HTTP status when the host answered, and the
host's recovery: `Next step` for the user and `For agents` for you. When
standard output is not a terminal, the command also prints the same failure
there as JSON, so scripts can read it:

```json
{
  "error": {
    "code": "VersionBuildFailed",
    "status": 422,
    "message": "App build failed at the declaration stage: ...",
    "details": {
      "stage": "declaration",
      "location": { "file": "index.ts", "line": 3, "column": 7 }
    }
  }
}
```

`recovery` holds `action` and `instructions` when the error declares them;
follow the instructions. `details` holds the error's other fields. When a newer
CLI release exists, `update` says so with the install command, and standard error
ends with the same line; update the CLI before retrying.

A new app is a directory with `index.ts` and a `package.json` that pins the
exact `apps` version the host runs. `executor apps framework` prints that
version. Create the app from both files, then deploy its first commit.
`mkdir` and `index.ts` run first. If `executor apps framework` fails, the `&&`
chain stops before it writes `package.json` or creates the app; install the
current release as above and run the chain again:

```sh
mkdir hello
cat > hello/index.ts <<'EOF'
import { defineApp, object, query, router } from "apps";

export default defineApp({}, async () => ({
  tools: router({
    hello: query({ description: "Say hello", input: object({}) }, async () => ({ message: "Hello" })),
  }),
}));
EOF
version="$(executor apps framework | jq -er .version)" &&
  printf '{"name":"hello","private":true,"type":"module","dependencies":{"apps":"%s"}}\n' \
    "$version" > hello/package.json &&
  executor apps create --name "Hello" --files ./hello    # prints the app, including its id
executor apps source --app <app-id> | jq -r .revision.commit
executor apps deploy --app <app-id> --commit <first-commit>
```

`hello` takes no input. A handler that does takes the context first and the
parsed input second, `async (_ctx, { name }) => ...`; see [tools.md](tools.md).

To work on an existing app, fetch its source into a directory.
`executor apps list` shows app IDs:

```sh
executor apps source --app <app-id> > /tmp/source.json
jq -r .revision.commit /tmp/source.json    # the commit your edits are based on
node -e 'const fs=require("fs"),p=require("path");for(const f of JSON.parse(fs.readFileSync(0)).files){const t=p.join(process.argv[1],f.path);fs.mkdirSync(p.dirname(t),{recursive:true});fs.writeFileSync(t,f.content)}' ./hello < /tmp/source.json
```

Each iteration saves the directory as a commit and deploys it:

```sh
executor apps commit --app <app-id> --files ./hello \
  --expected <last-commit> --message "Add search" > /tmp/commit.json
jq .removed /tmp/commit.json             # { count, paths }: files this save deleted
jq -r .revision.commit /tmp/commit.json
executor apps deploy --app <app-id> --commit <new-commit>
```

The commit prints the new revision; its `commit` is the next `--expected`.
`removed` gives how many files the save deleted and at most 100 of their paths. If it
names a file you meant to keep, it is still in the `--expected` commit
(`git show <last-commit>:<path>` in a clone): restore it and commit again before
deploying. A path cannot be both a file and a folder (`a` and `a/b`); such a
save fails with `SourcePathConflict` and saves nothing.
`--expected` is the commit your edits are based on. If someone else saved in
between, the commit is rejected. Read the source again and reconcile before
retrying. A commit alone does not change the running app.

On hosted Executor you can also use Git. `executor apps git --app <app-id>`
prints the clone URL. Clone with the credential helper configured in the clone, so later
pushes and fetches use it too:

```sh
git clone -c credential.helper= -c credential.helper='!executor apps credential' \
  -c credential.useHttpPath=true <url>
```

The empty `credential.helper` stops other helpers, such as the macOS keychain, from keeping
copies of the helper's short-lived tokens. In a clone made without it, run
`git config credential.helper ''` and then
`git config --add credential.helper '!executor apps credential'`.

Pushes save source but do not deploy it. Deploy the pushed commit with
`executor apps deploy --app <app-id> --commit "$(git rev-parse HEAD)"`.
Pushes stream to the repository, so Executor sets no push size limit of its own. On
hosted Executor the repository host accepts files up to 32 MB each and repositories up
to 1 GB, and a single push of more than about 64 MiB of packed data currently fails;
push a larger history in several pushes. The CLI does this for you. A pushed source
over the limits above cannot be read or deployed. The limits apply to the commit being
read, not to the history before it.

Type-check locally before deploying. A deploy compiles the app and reports
build errors, but it does not type-check. The framework is published to npm as
`apps` under the `beta` tag. The `latest` tag and the `1.0.0-beta` versions are
unrelated packages, so install only the exact version pinned in `package.json`,
never `apps@latest` or an unpinned `apps`:

```sh
cd hello
npm install --no-package-lock
npx -y -p typescript@7 tsc --ignoreConfig --noEmit --strict --skipLibCheck \
  --module nodenext --moduleResolution nodenext --target es2022 index.ts
```

For a React UI, declare `@types/react@19` and `@types/react-dom@19` in
`devDependencies`, and declare the asset types the UI imports in
`ui/assets.d.ts`. Images and fonts import as URL strings; declare other
extensions, such as `*.png`, the same way:

```ts
declare module "*.css";
declare module "*.svg" {
  const url: string;
  export default url;
}
declare module "*.woff2" {
  const url: string;
  export default url;
}
```

The `live-inbox` example already has the type packages and `ui/assets.d.ts`.
An example from an older `apps` release may lack them and import `./schema.ts`;
add them and change those imports to `.js`. Then add `--jsx react-jsx`, the UI
entry and the declaration file:

```sh
npx -y -p typescript@7 tsc --ignoreConfig --noEmit --strict --skipLibCheck \
  --module nodenext --moduleResolution nodenext --target es2022 \
  --jsx react-jsx index.ts ui/main.tsx ui/assets.d.ts
```

Executor offers no type check of its own, over MCP or otherwise. Without npm
access, check the source against `framework.describe` signatures, deploy, and
tell the user it was not type-checked.

Neither this check nor the build reads `tsconfig.json`; `--ignoreConfig` skips
it. A `tsconfig.json` is still useful for editors, but its `include` does not
add files here, so name the declaration file in the command.

Write relative imports as NodeNext requires: `import { provider } from "./provider.js"`
loads `provider.ts`, in server and UI files alike. The build fails at an import
that matches no deployed file. Failed builds report the source file and line
when known.
`node_modules` is never uploaded. Keep lockfiles out of the directory. Verify
the running behavior as described in [SKILL.md](SKILL.md). After a deploy,
start a new `execute` to discover the app's tools.

## Deploy through MCP

MCP exposes `skills` for these docs and `execute` for programs. Model and browser modes also
expose `resume` for pending approvals and tool input.
Both local and hosted expose an Executor management app. First discover its
exact signatures with `execute`:

```js
return await tools.search({ query: "Executor" });
```

Search returns `items` with the exact callable `path`, the first line of the
`description` and the `input` type on one line. `namespaces` lists each app,
with its linked accounts, once. A page holds at most `limit` items, 10 by
default, and ends sooner at its size budget. `remaining` counts the matches
after it; call `tools.search(next)`, with `next` as the whole input, for the
following page, until `next` is null. An item with `inputTruncated` has a longer
input type than search shows.

Read the whole signature, with the output type, and the whole description before
relying on a result's shape:

```js
return await tools.search.describe({ paths: ["<path from search>"] });
```

A path that names no tool is returned in `missing` with the closest paths.
Hosted exposes tools generated from its OpenAPI spec under `tools.executor`.
Self-host serves the same API as Executor Cloud, so follow the hosted examples
there; the local examples are for Executor on the user's own machine.
Discover and call `context.get({})` to read the organization approved
for this MCP connection. Its result has `organization`, `slug` and `role`.
Use `organization` explicitly in management calls. Never guess `me` or `default`,
and do not search local files for an organization or credentials.

```js
return await tools.executor.apps.deploy({
  path: { organization: "<approved-organization-id>" },
  body: {
    name: "Hello",
    files: [
      { path: "index.ts", content: "<contents of index.ts>" },
      { path: "package.json", content: "<package.json pinning the framework.release version>" },
    ],
  },
});
```

For an app you will edit, use the create, commit and deploy workflow. Local and hosted management
apps generate `appManagement.create`, `appManagement.source`,
`appManagement.commit`, `appManagement.deploy`, and
`appManagement.copy` from the serving OpenAPI contracts. Discover
their exact signatures first. They use ordinary app IDs, with route parameters
under `path` and request payloads under `body`.

Create always takes complete files: `index.ts`, such as the `hello` app above,
and a `package.json` that pins the exact `apps` version `framework.release`
returns:

```js
const executor = tools.executor;
const path = { organization: "<approved-organization-id>" };
const { version } = await executor.framework.release({ path });
const files = [
  { path: "index.ts", content: "<contents of index.ts>" },
  {
    path: "package.json",
    content: JSON.stringify({
      name: "hello",
      private: true,
      type: "module",
      dependencies: { apps: version },
    }),
  },
];
const app = await executor.appManagement.create({ path, body: { name: "Hello", files } });
return await executor.appManagement.deploy({ path: { ...path, app: app.id }, body: { files } });
```

Local has no organization: omit `path` for `framework.release` and create, and
pass `path: { app: app.id }` to deploy.

A new app runs only once deployed; its tools and `appUi.location` answer only
after the first deploy. Deploy the same `{ files }` straight after create,
as above, or read `appManagement.source` and deploy the commit create saved
with `body: { commit: source.revision.commit }`.

To change the app, read its working source and save the complete file list with
`expected: source.revision.commit` and a commit message. Deploy the
`revision.commit` that `appManagement.commit` returns with `body: { commit }`,
not the `expected` commit you read before editing, or deploy a complete file
list with `body: { files }`. Supply exactly one. `appManagement.deploy` takes
the app ID in `path` and does not accept `name`, `expected` or
`expectedVersion`. Commits and Git pushes do not change the running version. A copy is another normal app with fresh Git history and no accounts or app data.
Running apps copy their deployed source and deploy the copy. Unfinished apps copy
their working files and remain undeployed.

Publishing reads a scoped `name` and optional `description` from `package.json`.
The scope is the organization's current one, `<slug>.executor.community`, such as
`@acme.executor.community/notes`. After the organization is renamed, change the
scope to the new slug before publishing again; the listing keeps its label.
The public listing points to the selected Git commit. Normal npm `dependencies`
are supported; `version` is optional author metadata and does not select an
Executor release. Apps cannot depend on other Executor apps; include the source
an app needs directly.

Copy a public app with `appManagement.copy`, using `from: { package, commit }`
and a new `name`. Owned apps use the same operation with `from: { app }`. This creates an independent app and Git repository with empty
account selections. Republishing or unpublishing the original does not change
installed copies. A changed listing must be reviewed again before installation.
Local and self-host consume the public registry; publish on the cloud host after
pushing the source there. Agents edit their owned copy through normal app tools.

Hosted deploy currently creates a new named app and returns the app directly.
It rejects an existing name. Use source commits and deploy by app ID for edits.
After deploying, start a new execute to discover and call its tools.
Other hosted operations include `organization.inventory`, `organization.catalog`,
`apps.install`, `apps.importCustom`, `apps.get`, `appUi.location`, `appAccounts` operations, and
`apps.remove`. Always read their discovered signatures before calling them.

For hosted account setup, request a connection for the requirement. The host
derives its owner and subject from the caller, and completing it links the new
account to that requirement. Use `appAccounts.userConnect` for a user
requirement, which links it for you, and `appAccounts.appConnect` for an app
requirement, which links it for everyone and needs edit access to the app:

```js
return await tools.executor.appAccounts.userConnect({
  path: { organization: "<approved-organization-id>", app: "<app-id>", requirement: "vercel" },
  body: {}, // required, even when empty
});
```

To use an account you already have, `appAccounts.userGet` (or
`appAccounts.appGet`) lists the accounts you could link, and
`appAccounts.userLink` (or `appAccounts.appLink`) links one.

Give the returned `url` to the user. It opens Executor's signed-in browser form;
credentials and OAuth are completed there. Check progress with
`accounts.connection`, passing `path.organization` and `path.connection`; a
failed sign-in leaves its error in `state.failure`.

Access depends on the app as well as the caller's role. Any member can deploy
a new app; it starts private, with the deployer as its creator. The creator and
organization owners and administrators manage it: they rename it, activate a
version, change its audience, remove it, and connect or link its app
requirements with their own accounts. Using an app (calling
its tools, opening its UI, `userConnect` and `userLink`) follows its audience: a
private app only by its creator, even for administrators; a `groups` app by
members of those groups; an `everyone` app by every member. Managing an app does
not grant its use. Every saved account is personal: only its owner uses or
manages it, and an app link is how one account serves every caller. An MCP connection limited to selected apps
can only find and run those apps' tools; deploying and other management calls
need a connection to all apps. The server rechecks the caller's grant, current
membership and these rules on every API call.
The management app's caller credential is never saved as an account.

**The remaining management examples use the local product's API**, not
self-host's.
Both management apps derive operations from their product OpenAPI contracts.
Operation names use `<group>_<operation>`; inputs use `path`, `query`, and `body`.
Read discovered signatures because the two products have different routes.
Use the returned app ID for API arguments and its name-derived slug for the agent namespace.
Send the actual source string in `files[].content`.

```js
const executor = tools.executor;
return await executor.apps.deploy({
  body: {
    owner: "local",
    name: "Hello",
    files: [
      { path: "index.ts", content: "<contents of index.ts>" },
      { path: "package.json", content: "<package.json pinning the framework.release version>" },
    ],
  },
});
```

The response contains `app` and `version`. Local creates every app under the
`local` owner, whatever owner you send. Creating an app with the same name again
fails with `AppNameTaken`. To deploy an existing app, use
`body: { owner: app.owner, app: app.id, files }` or `body: { owner: app.owner, app: app.id, commit }`.
Deploying activates the new build after it succeeds and does not save working
source. Use relative file paths such as `index.ts` and `lib/client.ts`.

Discovery is prepared at the start of each `execute`. In a **new** execution,
call the deployed app using its returned `app.slug`:

```js
return await tools["<app-slug>"].hello({});
```

App source and `execute` code run in different environments. App source can
import packages and use fetch. An `execute` program can call exposed tools and
transform data, but has no direct imports, fetch, filesystem or process APIs.
Do not place `defineApp` declarations directly in execute code; deploy them as
source strings through `apps.deploy`.

### Carry source as data

When source comes from `framework.describe` or `appManagement.source`, transform
its `files` in the same execution and pass them to create or commit. For a small
edit, replace only the affected file content and retain the other files. Check
that the expected text exists before applying a text replacement. Do not print
the entire app and retype it to change one style or operation.

The `code-mode` skill's 65,536-character program limit counts source written
into the program, not source it reads with `appManagement.source`. When new
files do not fit in one program, add them over several executions: each reads
the working source, adds some files and commits the complete list.

If you have a shell and the CLI, use the local CLI path above instead of
serializing files into tool calls. Otherwise, for locally authored files,
generate the `{ path, content }` array with a local
script and JSON serialization. Insert that serialized value as JavaScript data
in the `execute` payload; keep it out of shell interpolation. JSON handles
quotes, backticks, newlines and literal `${...}` without changing the source.
Do not wrap arbitrary source in a manually constructed template literal.
The local script can prepare the payload, but remote `execute` cannot read a
local path. Submit the actual contents through the available tool interface.

## Signed package versions and custom domains

On Cloud, `executor apps publish-version --app <id> --commit <sha>` publishes a
commit as an immutable package version signed with the organization's permanent
DID. `package.json` needs a scoped `name` and a semantic `version`; publish a
new version for every change, since the same version with different files is
refused. Add `--visibility private` to keep the package inside the organization.
The output's `did` and `integrity` pin that exact release.

Packages publish under `@<slug>.executor.community/<name>` without setup. To
publish as `@<domain>/<name>`, such as `@example.com/notes`, claim the domain:

1. Run `executor apps publisher`. It prints `did`, the handles, and
   `verificationPath` (`/.well-known/atproto-did`).
2. Run `curl -s https://<domain>/.well-known/atproto-did`. If it already prints
   another DID, such as a Bluesky account's `did:plc:...`, the domain is that
   account's handle: do not replace it unless the user confirms; use a
   subdomain such as `apps.<domain>` instead.
3. Deploy a static file at `/.well-known/atproto-did` on the domain whose whole
   body is the `did`, served over HTTPS with HTTP 200 as `text/plain`, not an
   HTML fallback page. Check it with the `curl` above.
4. Run `executor apps publisher claim --domain <domain>`. A refusal prints the
   DID to serve in its recovery.
5. Set `package.json` `name` to `@<domain>/<name>`, commit it, and run
   `executor apps publish-version --app <id> --commit <sha>` on that commit.

Keep serving the file: names under the domain resolve only while the domain
serves the DID. Versions stay pinned to the DID and integrity even if it stops.
`executor apps publisher unclaim` removes the domain. Claiming and removing a
domain need an organization admin.

## Updating a hosted app

Use the shared commit and deploy workflow to edit an existing app. `appManagement.source`
reads working Git source; `apps.source` reads immutable deployed source. Saving
one does not change the other. Read both when you need to compare pending edits
with the running app.

```js
const executor = tools.executor;
const path = { organization: "<approved-organization-id>", app: "<app-id>" };
const source = await executor.appManagement.source({ path });
const entry = source.files.find((file) => file.path === "index.ts");
if (!entry || entry.content.split("<exact old text>").length !== 2) {
  throw new Error("Expected one match in index.ts; review the edit.");
}
const files = source.files.map((file) =>
  file.path === entry.path
    ? { ...file, content: file.content.replace("<exact old text>", "<replacement text>") }
    : file,
);
const saved = await executor.appManagement.commit({
  path,
  body: { expected: source.revision.commit, files, message: "Update app" },
});
if (saved.removed.count > 0) {
  throw new Error(
    `The save removed ${saved.removed.count} files: ${saved.removed.paths.join(", ")}`,
  );
}
return await executor.appManagement.deploy({
  path,
  body: { commit: saved.revision.commit },
});
```

Commit sends the complete file list; omitted files are deleted. The result's
`removed` has their `count` and at most 100 of their `paths`; check it before
deploying, as above. A deleted file is still in `source.files`: add it back and
commit against `saved.revision.commit`. A stale
`expected` returns `SourceError` with `reason: "conflict"`. Read working source
again and reconcile the edits before retrying. Deploying returns `{ app,
version }`, preserves the app ID and data, and never updates the Git branch.
It has no expected-active-version argument. Check the app's linked accounts
after changing account requirements; an account whose provider no requirement
uses no longer applies.

Every call follows the active version, so nothing needs updating to pick up
new code. The next `execute` lists and calls the new tools. Activating a
version re-registers each webhook source's subscriptions on it in the
background, usually within seconds, without blocking tool calls; the app's
Webhooks tab shows their status. A manual (`setup`) subscription keeps its
callback URL, secret and setup fields while the activated version keeps the same
`signingSecret` and accepts the same `state` fields; changing either needs a new setup. It also deletes the saved settings of schedules
the new version no longer declares.

`apps.versions` lists retained versions. `apps.source` accepts an optional
`query.version` to read a specific version. `apps.activate` requires
`body: { version, expectedVersion }`, where `expectedVersion` is the
app's current active version. A stale value returns `AppVersionChanged`.
Activation only changes which code runs; it does not reverse app data or changes
made in external services. Source reads and deploys follow the
hosted product’s access rules. Discover tools again in a new execute after changing code.

`apps.rename` changes the app's name and the slug derived from it; the app ID,
accounts, links and data stay. A new slug changes the agent namespace
`tools.<slug>`, the Git clone URL and, on hosted, the page address
`appUi.location` returns, so old addresses stop working. Local page addresses
use the app ID and do not change. No operation changes the slug alone.

## Dependencies and current boundaries

Every app declares the exact `apps` version in `package.json` `dependencies`:
`{ "dependencies": { "apps": "<version>" } }`. `framework.release` returns the
version this host runs (`executor apps framework` in the CLI); a deploy without
it fails and names the same version. That package supplies the server and browser
framework, and the exact version keeps rebuilds on it across host upgrades. Apps
Executor generates, such as imported MCP apps, already declare it. Keep it when
editing, and change it only to upgrade the app. The host retains the compiled framework with each app version. Missing
or unsupported packages fail the build without replacing the active app.
Installation disables lifecycle scripts. Do not depend on the Executor SDK in
app code. Native dependencies that need scripts are unsupported.

Hosted builds currently run with limited memory, which grows with the total size
of the code compiled: the app's own `.ts` files and the packages they import. A
build that needs too much fails with `BuildMemoryExceeded`; no new version is
activated. Executor has already retried it with less memory, so do not deploy the
same source again. Keep large data in `.json` files that server code imports: the
build does not compile those. This limit is planned to increase. Report the
failure to the user instead of changing the app. Executor errors include `recovery.action` for the user and
`recovery.instructions` for agents; follow those instructions.

App code never runs in the host process; it runs in its own Worker, below, and
cannot start processes or read the host's files. It receives the fields of
selected accounts. When the provider declares `hosts`, each string field not
marked `plain()` or `raw()` arrives as a handle that Executor's network replaces
only on requests to those hosts; other fields arrive as their values
([accounts.md](accounts.md#limit-where-credentials-go)). Accounts connected
through an OAuth client the Executor instance provides are the exception: their
credentials are always handles, even when marked `plain()` or `raw()`, and work
only in `account.headers()` on requests to the instance's hosts that the
provider also declares ([accounts.md](accounts.md#place-credentials-exactly)).
Forward `context.signal` to fetch or other
interruptible operations. Cancellation and execution limits are cooperative;
completed writes are not rolled back. App-owned storage persists across calls.
Durable background work uses workflows ([workflows.md](workflows.md)).

### Fetch from app code

App code runs on workerd, Cloudflare's Workers runtime, on every host. Its fetch
accepts the standard `RequestInit` with three exceptions, which TypeScript's
types and a local type check do not catch:

- `redirect` must be `"follow"` or `"manual"`. To reject redirects, send
  `"manual"` and treat a 3xx response as the error.
- `cache` must be `"no-store"` or `"no-cache"`, or omitted.
- `integrity` must be empty or omitted.

`ctx.fetch` rejects an unsupported value with `FetchOptionUnsupported`, which
names the option and the values it accepts. A request without a `User-Agent`
is sent with `User-Agent: Executor`, because some APIs, such as GitHub's, answer
403 without one. A `User-Agent` app code sets is sent unchanged.

App code can reach public hosts with no allowlist, so a 403 or 404 from one is
that service's answer. Executor refuses only requests it must not send:

- To a private, loopback or internal address named in the URL, on Cloud and on
  self-host. Local allows them; a self-host operator allows them with
  `EXECUTOR_APPS_ALLOW_PRIVATE_FETCH=true`, or allows exact origins with
  `EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS`.
- Carrying a credential handle to a host its provider does not allow.

`ctx.fetch` then rejects with `NetworkRefused`, whose `refusal.reason` and
message name the host and the rule. The global `fetch` instead receives status
421 with the refusal in an `x-executor-refused` header, as URI-encoded JSON, and
in the body as JSON. A public name that resolves to a private address passes
this check, and the network still refuses it: self-host fails the fetch with a
network error, and Cloud answers with Cloudflare's own 403 whose body reads
`error code: …`.

Working: custom tools, API-key and OAuth providers, saved account selection,
retained builds, configured copies, live discovery and tool calls. The local
catalog imports OpenAPI and remote MCP apps. Custom Add also generates GraphQL
apps. OAuth clients can be supplied or resolved through
DCR/CIMD; the host stores and refreshes grants. Private local/self-host app UI,
app data, webhook lifecycle and scheduled mutations are implemented. App-to-app
calls and `executor dev` remain deferred.
