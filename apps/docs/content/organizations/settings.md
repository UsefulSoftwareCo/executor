---
title: Organization settings
description: "Rename an organization, change its URL slug or icon, archive or unarchive it, switch between organizations, create another on Cloud, or permanently delete one."
---

**Organization settings** (`/org/<slug>/settings`, opened from **Settings** in the sidebar) lets owners and admins update an organization's **Organization name**, **Organization icon**, and **Organization URL** (slug), lets owners **Archive organization** (and unarchive it again), and lets Cloud owners permanently **Delete organization**. You can switch organizations from the sidebar switcher without affecting active MCP connections.

Available on **Self-host** and **Cloud**. Creating additional organizations and deleting an organization are available on **Cloud** only. Local Executor has no organizations.

**Prerequisites:** Updating the organization name, icon, or URL requires the **owner** or **admin** role. Archiving or unarchiving requires the **owner** role in a signed-in browser session. Deleting an organization on **Cloud** requires the **owner** role in a signed-in browser session (API keys cannot delete an organization).

**You'll know it worked when:** After clicking **Save** on a setting card, the updated name or icon appears in the sidebar switcher, or your browser navigates to the new `/org/<new-slug>/settings` URL.

## Update name, icon, or URL slug

These steps are the same on **Cloud** and **Self-host**. Regular **members** see the fields disabled with the notice that only organization owners and admins can change organization settings.

### Organization name

1. Open **Settings** (`/org/<slug>/settings`).
2. Edit the **Organization name** field (non-blank, up to 120 characters).
3. Click **Save**.

### Organization icon

1. In the **Organization icon** card, click **Upload organization icon** and choose a **PNG**, **JPEG**, or **WebP** file up to **2 MiB**.
2. Click **Save** to publish the icon, or click **Remove icon** and **Save** to revert to the default initial avatar.

### Organization URL (slug)

1. In the **Organization URL** card, enter a new slug using lowercase letters, numbers, and hyphens, up to **45 characters** (for example `acme-ops`).
2. Click **Save**.

Changing the slug updates dashboard URLs (`/org/<slug>/...`) immediately and leaves no automatic redirect behind. Update your bookmarks — the old slug stops pointing to this organization and can later be used by another organization. On Cloud, changing the slug also moves your organization's public app publishing scope (`<slug>.executor.community`) to the new slug.

## Switch or create organizations

### Switch organizations

Click the organization switcher in the sidebar footer to open the **Switch organization** menu and pick another organization you belong to. Executor opens `/org/<slug>/apps` and remembers your last active organization in that browser. Archived organizations do not appear in the menu, the command bar's organization entries, or the last-organization restore. Choose **All organizations** in the menu (or visit `/org`) to see every organization you belong to.

Switching organizations in the dashboard is a display preference only. It never retargets existing MCP connections or personal access tokens — each MCP grant stays bound to the organization you approved when you connected.

### Create an organization (Cloud)

1. Open the sidebar organization switcher and click **Create organization** (or visit `/create`).
2. Enter **Name** (up to 100 characters) and **Handle** (slug, up to 45 characters — prefilled from the name until you edit it).
3. Select **Create organization** to create the organization as its owner.

Self-host first-run setup creates a single organization named by the installer with initial slug `executor`, then opens organization setup (**Connect your assistant** and **Connect your accounts**), where each step offers **Skip for now**. Organization creation and deletion endpoints are disabled on Self-host.

On Cloud, creating your first team opens **Connect your assistant**, followed by **Connect your accounts**.

## All organizations

**All organizations** (`/org`) lists every organization you belong to in two groups: **Active** and **Archived**. Each row has an **Open** link, so you can reach an archived organization to unarchive it. A group with nothing in it shows a short empty message. The organization chooser also links to it (**See all organizations**) when some of your organizations are archived.

## Archive or unarchive an organization

Archiving suspends agent access to an organization without deleting anything. It is available on **Self-host** and **Cloud**, and only an organization **owner** can do it. Other members see the **Archive organization** button disabled with a note that only an owner can archive or unarchive.

1. Open **Settings** (`/org/<slug>/settings`) and stay on the **General** tab.
2. In the **Archive organization** card, click **Archive organization**.
3. Review the dialog, then click **Archive organization** to confirm.

To undo it, open the same page, where the card now reads **Unarchive organization**, and click **Unarchive organization**. An owner can unarchive at any time.

**You'll know it worked when:** An archived banner appears at the top of every dashboard page for that organization, and the organization is gone from the switcher.

While an organization is archived:

- **Agent connections are refused.** New OAuth/MCP sign-ins, CLI logins, and new API keys for it are rejected, and so are requests on existing OAuth/MCP grants, API keys, and saved MCP connections. The refusal message tells the agent that the organization is archived and to ask an owner to unarchive it.
- **Browser sessions keep working.** Members can still open the dashboard, so an owner can unarchive.
- **It is hidden from the organization switcher, the command bar, and last-organization restore.** It still appears under **Archived** on the **All organizations** page.
- **Nothing is removed.** Apps, accounts, members, and settings are untouched, and the suspended connections work again after unarchiving without reconnecting.

## Delete an organization (Cloud)

On Cloud, only an organization **Owner** can preview deletion. To start deletion directly, the owner must also be signed in through a browser.

1. Open **Settings** (`/org/<slug>/settings`) and scroll to the **Delete organization** card. Review the app and account counts shown there.
2. Click **Delete organization**.
3. In the confirmation dialog, type the organization's exact slug into **Confirm organization URL**.
4. Click **Delete organization** to confirm.

Deletion is permanent. Once Executor accepts it, members immediately lose access. Executor then removes the organization and its apps, versions, accounts, credentials, MCP connections, and uploaded icon, unregisters its webhooks, and cancels any active paid billing subscription as part of background cleanup. Queued or running workflows can block the deletion.

## Example

The slug pattern enforced on both creation and rename is lowercase alphanumeric segments separated by single hyphens, at most 45 characters:

```text
Valid:   acme, acme-ops, team-2
Invalid: Acme, acme_ops, -acme, acme--ops
```

When you rename `acme` to `acme-ops`, open `/org/acme-ops/apps` to confirm it loads the same organization. `/org/acme/apps` stops pointing to this organization (and `acme` can be claimed by another organization), while existing MCP grants bound to that organization's ID continue working without reconnecting.

## Limits

- **Slug rules:** Lowercase letters (`a–z`), digits (`0–9`), and single hyphens between segments (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), maximum **45 characters**. No automatic redirect is created for old slugs.
- **Name length:** Up to **120 characters** when renaming in Settings; up to **100 characters** in the Cloud **Create organization** dialog.
- **Icon format and size:** `image/png`, `image/jpeg`, or `image/webp` only, maximum **2 MiB** (`2 * 1024 * 1024` bytes).
- **Archiving:** Owners only, from a signed-in browser. It does not end browser sessions, remove members, or delete data, and it is not a substitute for deletion on **Cloud**.
- **Desktop pinned windows:** A desktop window authorized for a single pinned organization cannot switch to or create another organization; use the browser to create another.
- **Self-host restrictions:** Self-hosted servers have one organization (initial slug `executor`) and disable organization creation and deletion.
- For management and billing handoff, see [Organization ownership cannot be transferred](/docs/organizations/members#organization-ownership-cannot-be-transferred).

## Related

- [Organizations and access](/docs/concepts/organizations-and-access)
- [Members and roles](/docs/organizations/members)
- [Groups and sharing](/docs/organizations/groups)
- [Plans and billing](/docs/cloud/billing)
- [Account settings](/docs/account)
