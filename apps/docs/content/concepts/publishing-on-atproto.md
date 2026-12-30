---
title: Why Explore is built on ATProto
description: "The idea behind publishing Executor apps as signed records on the AT Protocol: names you own, code anyone can verify, and a path from an app directory to an open package manager."
---

[Explore](https://executor.sh/explore) looks like an app directory, but it is not a database that Executor owns. Every app on it is a set of **signed records on the AT Protocol (ATProto)**, the open protocol behind Bluesky. Explore is one view over those records. Anyone can read them, check them, and build another view.

We chose this because we think apps for agents should work like the web, not like an app store. This page explains the idea, what it gives you today, where it is going, and how it works underneath.

You do not need any of this to publish or install an app. Click **Publish** in Executor Cloud, or run `executor apps publish`, and everything below happens for you. See [Publish and install published apps](/apps/publish) for the how-to.

## The idea

**Your apps should outlive any one company, including us.** An app you publish should not exist only because one registry keeps a row for it. The records that describe it are signed by you and can be served from anywhere, so the directory is replaceable and your work is not.

**You own your name.** Package names are domain names. Every organization gets `@<slug>.executor.community`, the way every Bluesky user gets a `bsky.social` handle. If you own `example.com`, you can publish as `@example.com/notes`. Nobody has to hand you that scope, and nobody else can publish under a domain you control.

**Identity is permanent; names are just labels.** Behind every handle is a permanent ID (a **DID**). Rename your organization, move domains, or let one lapse, and what you already published still traces back to the same identity. If someone else picks up an old name, they do not inherit your releases or your users' trust.

**Trust the signature, not the server.** Every release is signed and every file is addressed by its hash. Code you install from a mirror, a cache, or another registry is still provably the code its publisher released. A server can refuse to serve something, but it cannot quietly change it.

**Nothing silently disappears.** Releases are never edited or deleted. Withdrawing one is a signed label added on top: yanked, deprecated, or a security advisory. People who pinned a release keep it, and everyone can see what changed and when.

**Use an open standard instead of inventing one.** ATProto already solved portable identity, signed data, and domain handles, and it runs one of the largest open social networks on the internet. Using it means existing ATProto tools can read Executor packages today, and Executor does not have to ask anyone to trust a format it made up.

## Where this is going: a package manager for agent apps

Today Explore is a directory: you browse an app and install your own copy. The same records are designed to grow into a real package manager, without renaming or re-signing anything already published. Some of it already works in the registry's API; the rest is the direction we are building in.

**Already in the registry today:**

- **Immutable, versioned releases.** Each publish is a new signed version. The same version number with different files is refused.
- **Version ranges.** Resolution understands exact versions, `^1.2.0`, `~1.2.0`, `>=1.2.0` and `latest`, and skips prereleases and yanked versions.
- **Lockfile-style pins.** Pin a release by its publisher's DID and its hash, and you get exactly those bytes. If the handle now points at a different identity, resolution refuses with `identity-changed` instead of installing someone else's code.
- **Dependencies in the manifest.** A version records the `dependencies` from its `package.json`, ready for apps that build on other apps.

**Coming later:**

- **Installs that use versions.** Install `@example.com/notes@^1.2.0`, keep a lockfile, and update when you choose. Today installs pin a listing's commit and make an independent copy.
- **Verification on your machine.** The CLI and Local Executor checking signatures and hashes themselves. Today Executor Cloud checks them when it serves a listing.
- **Updates that keep your changes.** Pull a new upstream version into your copy and keep your own edits as patches on top.
- **Publish from anywhere.** Publish from your own ATProto server or a self-hosted registry, and have Explore list it. Explore becomes one index over many publishers, and anyone can run another.
- **Publish from CI.** Release from GitHub Actions with OIDC, with no long-lived token.
- **Mirrors and a permanent archive.** Keep a copy of every release and a public log of the first hash seen for each version, so a release can never be swapped later.
- **Signed advisories that clients act on.** Warn or block when a release you depend on gets a security advisory.

## What you get today

- **A permanent publisher identity.** Each organization gets a DID the first time it publishes.
- **Domain names as scopes.** `@<slug>.executor.community/<name>`, or `@<your-domain>/<name>` once you verify a domain.
- **Signed releases.** Every version is signed by its publisher, and Executor Cloud countersigns that a signed-in owner or admin of the organization published it from a specific commit. A changed record, or one copied into another publisher's repository, fails verification.
- **Tamper-evident code.** An app's files are packed into one deterministic bundle and addressed by its hash. The same source always produces the same hash, and a downloaded bundle is checked against it.
- **An open record.** The records, DID documents and bundles are served over standard ATProto endpoints. You do not need an Executor account to read and verify them.

## How it works

### The pieces

| Piece | What it is |
| --- | --- |
| **Publisher DID** | The organization's permanent identity, for example `did:web:api.executor.sh:publishers:<random id>`. The id is random, so it reveals nothing about the organization and survives renames. Its DID document lists the publisher's public signing key and its handles. |
| **Handle** | The readable name, such as `acme.executor.community` or a verified domain like `example.com`. A handle counts only when both directions agree: the handle names the DID, and the DID document names the handle back. |
| **Package record** | One per app name (`sh.executor.package.record`): name, publisher, description and license. Written once. |
| **Version record** | One per release (`sh.executor.package.version`): the version number, the parts of `package.json` that matter, the source commit, and a reference to the bundle by hash. Written once and never changed. |
| **Attestation** | Executor Cloud's own signed statement (`sh.executor.package.attestation`) that a signed-in owner or admin of the organization published this version from this commit. |
| **Label** | A signed flag on a version (`sh.executor.package.label`): `yanked`, `deprecated` or a security `advisory`. Labels are only ever added; a later label can withdraw an earlier one. |
| **Bundle** | The app's source files, packed in a fixed order into one file and stored by its content hash. |

In ATProto terms, each publisher has a repository of records, Executor Cloud hosts those repositories today, and Explore is an **App View**: an index built from them.

### When you publish

An organization owner or admin with edit access to the app publishes it, from the dashboard or with the CLI.

1. Executor reads the files at the commit you selected and packs them into a bundle. The bundle's hash is its address.
2. It picks a version: the `version` in `package.json` if that version has not been published yet, otherwise the next patch version.
3. It writes a version record that points to the bundle by hash, and signs it with your organization's key. On your first publish it also creates your publisher DID and the package record.
4. Executor Cloud signs an attestation that an owner or admin of your organization published that version from that commit.
5. Explore lists the newest version that is not yanked.

Publishing the same files again adds no new version. **Unpublish** adds a signed `yanked` label to each version instead of deleting it, so the listing leaves Explore while the history stays verifiable. Copies people already installed keep their source either way.

Your organization's signing key is never stored. Executor Cloud derives it from its own secret when it signs, and checks it against the public key in your DID document.

### When someone installs

1. The package name's handle is resolved to a DID. If the handle and the DID document do not point at each other, resolution fails.
2. The DID document gives the publisher's public keys and the server that holds its records.
3. The package, version and label records are read, and every signature is checked.
4. The newest version that is not yanked is chosen.
5. The bundle is downloaded and its hash is checked against the version record before any file is used.

The result is a normal, independent copy of the app in your workspace. See [Apps and versions](/concepts/apps-and-versions).

## Look at it yourself

Every published app can be read without signing in. For example, with a placeholder package name and DID:

```bash
# Resolve a package and a version range to its DID, version, hash and bundle URL
curl "https://api.executor.sh/api/registry/resolve?name=@acme.executor.community/notes&version=%5E1.0.0"

# Resolve a handle to its DID with the standard ATProto method
curl "https://api.executor.sh/xrpc/com.atproto.identity.resolveHandle?handle=acme.executor.community"

# List a publisher's signed version records
curl "https://api.executor.sh/xrpc/com.atproto.repo.listRecords?repo=<publisher DID>&collection=sh.executor.package.version"
```

A publisher's DID document is served at `https://api.executor.sh/publishers/<random id>/did.json`, and Executor Cloud's own at `https://api.executor.sh/.well-known/did.json`.

## Use your own domain

Organization owners and admins can publish under a domain they control:

1. In Executor Cloud, open **Settings** in the sidebar and find the **Publishing identity** card on [Organization settings](/organizations/settings). It shows your publisher DID and your current package scopes.
2. Serve that DID as plain text at `https://<your-domain>/.well-known/atproto-did`. If that address already serves another DID, such as your Bluesky handle, use a subdomain like `apps.<your-domain>`.
3. Enter the domain and click **Verify domain**.

From then on, packages can publish as `@<your-domain>/<name>` as long as the domain keeps serving your DID. Versions already published stay tied to the DID, not the domain, so they keep verifying if the domain changes hands. **Copy prompt for your agent** gives a coding agent the DID and these steps.

## What Executor uses from ATProto

Executor uses ATProto's identity and data model, and keeps the rest lean:

- **Used:** DIDs (`did:web`, and `did:plc` for resolving other publishers), handles with checks in both directions, lexicon record schemas, `at://` URIs, content-addressed records and blobs, and the standard read endpoints (`com.atproto.repo.getRecord`, `listRecords`, `describeRepo`, `com.atproto.sync.getBlob`, `com.atproto.identity.resolveHandle`).
- **Kept lean:** each record is signed on its own instead of through a full repository commit tree, so there is no firehose to subscribe to yet. Signing keys are Ed25519. Handles resolve over HTTPS, not DNS.
