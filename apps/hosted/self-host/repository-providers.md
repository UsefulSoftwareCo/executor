# Self-host Git providers

One repository holds a code lineage. Git controls working source. Deploying a version
remains a separate action. The operator sets owner defaults and moves repositories
at startup while the single self-host server holds its data volume lock. Both the
Node/Bun host and the container use the same routing table.

## Connect a provider

Leave all settings unset for local Git. To enable external storage, put the following
JSON in `EXECUTOR_REPOSITORY_PROVIDERS` on the server. Replace all example values.
Keep just the profiles you use. Supply the corresponding secrets through your
deployment's secret manager. The included Compose file forwards GITHUB and ARTIFACTS.
For other uppercase profile names add their secret variables in a Compose override.

```json
{
  "profiles": {
    "GITHUB": {
      "kind": "github",
      "appId": 123,
      "installation": 456,
      "organization": "example-org",
      "account": 789
    },
    "ARTIFACTS": {
      "kind": "artifacts",
      "account": "0123456789abcdef0123456789abcdef",
      "namespace": "executor"
    }
  },
  "defaults": { "organization:example": "GITHUB" },
  "moves": []
}
```

- GitHub requires an installed GitHub App. Use its numeric App ID, installation
  ID and organization account ID. An existing installation can be used if the
  organization approves its use. Confirm effective installation permissions.
  Grant Contents write and Metadata read for Git. Automatic private repo creation
  also needs Administration write in this adapter. Confirm new repositories are
  included in the installation selection. For a selected-repo installation without
  creation access, pre-create an empty private repo, grant access and use
  `existing` in an explicit move. Keep the default local in that case.
- Set `EXECUTOR_REPOSITORY_SECRET_GITHUB` to base64 of the PKCS#8 DER private key.
  For example, pipe `openssl pkcs8 -topk8 -nocrypt -in app.pem -outform DER | openssl base64 -A`
  directly into your secret manager. A shared App key can sign for all its installations.
  Prefer a dedicated registration when the server should not have that authority.
  Keep separate keys for other consumers. Existing App callbacks and webhooks need no change.
- For Cloudflare use an existing Artifacts namespace. Set
  `EXECUTOR_REPOSITORY_SECRET_ARTIFACTS` to an account API token with Artifacts
  Read and Edit. The adapter verifies repo identity and requests a short-lived
  Git token. Check [provider limits](https://developers.cloudflare.com/artifacts/platform/limits/)
  before moving large histories.
- Use the exact owner key from Executor, including its prefix. Defaults apply to
  uninitialized repositories at first source initialization, including pending apps.
  Existing initialized apps stay where they are. Absent defaults use local Git.
  Additional owners can use separate profiles. Settings are operator-managed.
- Restrict direct collaborators. They can read code outside Executor's access model.
  Disable automatic Actions and provider deployments. Require compatible branch
  rules for main and protect retained branches under `__executor/`. An external
  Git writer can change refs without passing through Executor. Never install on a
  repository with unrelated work. Do not grant workflow writes to make a push pass.

## Move an initialized app

1. Stop other writers, including GitHub clients, bots and CI. Schedule a maintenance
   window. Stop the instance and back up the entire volume, remote refs and keys.
   Verify the backup by restoring separately. Retain the old provider until validation.
2. Get the code ID and full working commit from `appManagement.source` (revision).
   Record the active deployment, working files, history and public assets separately.
   Use the actual working commit even if it is newer than the running deployment.
   For an offline database copy, this query shows current routing.

```sql
select a.id, a.owner, a.code, a.active_deployment,
       coalesce(r.profile, 'local') as provider, coalesce(r.generation, 0) as generation,
       coalesce(r.name, a.code) as repository
from executor_apps a left join lateral (
  select profile, generation, name from self_host_repositories
  where code = a.code and complete order by generation desc limit 1
) r on true;
```

3. After the first upgrade creates the routing table, place this entry in `moves`.
   Keep the source and destination profiles configured. Replace the sample IDs.

```json
{
  "owner": "organization:example",
  "code": "code_12345678-1234-1234-1234-123456789abc",
  "from": "local",
  "to": "configured",
  "generation": 0,
  "head": "0123456789abcdef0123456789abcdef01234567",
  "apply": false
}
```

4. Start once for a source-only preview. It checks owner, current generation, main,
   reachable history and branch/tag count. It does not create, contact or validate
   a new destination. `configured` resolves the owner's explicit default.
   Use a named profile for a fixed destination. For a pre-created remote add
   `"existing": {"name":"empty-private-repo","id":"123456789"}` using the provider's
   immutable ID as a string. Never specify an existing local directory.
5. Review the preview. Stop the server, keep external writers paused and set
   `apply` to true. Start the server. Git copies main first, then other branches,
   retained sources and tags. A fresh fetch, object check and exact ref comparison
   precede the database switch. The server never deletes the previous repo.
   Each code ID switches separately. Specify at most one move per code per startup.
6. Verify working SHA, files, history, clone and active version. Remove completed
   instructions. Replaying a completed move is safe. For each later move use the
   current generation, current working SHA and a new destination. For example,
   after local → GITHUB at generation 0 use GITHUB → ARTIFACTS at generation 1,
   then ARTIFACTS → local at generation 2. The reverse sequence works too.
   Returning to local creates a fresh bare directory under repositories. Consult
   the binding for its name. Never point back to a stale local copy.

## Failure and recovery

A failed migration stops startup. Remove the unsuccessful move to resume service
on the last verified binding. Already completed moves remain in effect. For a
partial copy, resolve provider access and retry the same instruction with unchanged
source refs. Only matching refs are skipped. Conflicting or extra target branches
and tags block cutover. If the source changed after interruption, preserve both
copies and reconcile before continuing. A pending row pins the original target
and head. No automatic overwrite, deletion or rollback occurs.

If provisioning stopped before a binding was recorded, check the provider for
`<code>-<generation>` before retrying. The server never assumes that a name
collision is safe to adopt. For migrations explicitly identify the verified empty
repository with its ID. Missing credentials or provider outages fail source
operations. Restore access rather than downgrading to a binary unaware of bindings.

Only branches and tags and their reachable Git objects move. Reflogs, provider
settings, issues, PRs, LFS objects, submodule repositories and custom ref namespaces
require separate handling. Use ordinary Executor source repositories. Remote SDK
operations use temporary bare fetches, so allow disk space, API quota and network
time for the full reachable history. This favors small app repositories. Keep
independent backups of both the active Git repository and the data volume.
