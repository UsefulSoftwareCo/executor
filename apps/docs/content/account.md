---
title: Account settings
description: "Update your Executor profile, sign out from the sidebar, use Feedback and Cloud Get support channels, change your Cloud email, manage passkeys or sessions, or delete your Cloud account."
---

On **Cloud** or **Self-host**, open your account menu in the sidebar footer (showing your name and email) to select **Account settings → Profile** (`/account/profile`) or **Sign out**. Edit **Name** and select **Save** — the updated name appears in the sidebar and **Saved** appears next to the button. Use **Security** for sign-in methods and active sessions, and **Tokens** for personal access tokens. The sidebar footer also links to **Feedback** on all targets and opens **Get support** on **Cloud**. Local Executor has no hosted user accounts.

Changing your email, deleting your account, unsubscribing from optional emails, and the **Get support** dialog are **Cloud** only. Changing a password, turning on an authenticator app and linking an OIDC identity provider from Security are **Self-host** only.

## Switch between work and personal sign-ins

In a Cloud or Self-host dashboard, open your name in the sidebar and select **Add account**. Sign in with your other email, then select either email under **Switch to**. Both people can belong to the same team. If you cancel sign-in, select your saved email on the sign-in page to return.

You can keep up to five accounts signed in per server in this browser. Switching changes the active account across dashboard tabs. Check the email and team before approving a new desktop, phone, CLI or MCP connection. Use the email menu on the approval page to switch accounts without starting the connection over. Existing connections stay with the account that approved them.

App tabs you already opened keep their original identity. After switching, use **Open app** in the dashboard to open the app as the new account. The browser keeps separate storage for each account, so local preferences may start fresh.

On [desktop](/docs/desktop), use **Add account** in the sidebar. On iPhone, open **Accounts**, then choose **Add account** or select an existing sign-in. Each sign-in shows the team and email together.

## Sign out

On **Cloud** and **Self-host**, open your account menu in the sidebar footer and select **Sign out** to end your current browser session. On hosted entry screens, select **Sign out** below the card. On organization setup screens, open the account menu and select **Sign out**. Signing out ends the current browser session. Personal access tokens and MCP OAuth grants follow their own expiry and revocation rules.

**Sign out** leaves the other saved accounts available on the sign-in page. **Sign out of all accounts** ends all saved sign-ins for this server in this browser.

To revoke other browser sessions, open **Account settings → Security** (`/account/security`) and select **Sign out** on an individual session or **Sign out other sessions**.

## Feedback and support

- **Sidebar footer (Local, Self-host, and Cloud):** The sidebar footer provides links to **Docs**, **Feedback** (GitHub Issues at [github.com/UsefulSoftwareCo/executor/issues](https://github.com/UsefulSoftwareCo/executor/issues)), and **Star on GitHub** ([github.com/UsefulSoftwareCo/executor](https://github.com/UsefulSoftwareCo/executor)). Agents can also submit feedback through the built-in Executor app's `feedback.submit` tool (see [The built-in Executor app](/docs/apps/executor-app#sending-feedback-with-feedbacksubmit)).
- On **Cloud**, select **Get support** in the sidebar footer for **Discord** ([discord.gg/eF29HBHwM6](https://discord.gg/eF29HBHwM6)), [**GitHub Issues**](https://github.com/UsefulSoftwareCo/executor/issues), **Email**, and **Slack Connect**. The **Get support** dialog in Cloud lists the email address and Slack Connect details.
- On Cloud, return to your [organization dashboard](/docs/where-to-run#cloud) to find **What's new**.

## Profile

Sign in to Executor in a browser and open **Account settings → Profile** (`/account/profile`).

### Display name and organizations (Cloud and Self-host)

1. Edit **Name** (up to 120 characters, non-blank). This name is shown to members of your organizations.
2. Select **Save**. **Saved** appears next to the button and your name updates in the sidebar.

Below your profile fields, the **Organizations** card lists every organization you belong to with an **Open** button linking to `/org/<slug>/apps`.

### Change email (Cloud only)

**Prerequisites:** You must have access to both your current and new email inboxes. Accounts linked to an organization SSO connection cannot change their email here (`SSO_MANAGED_EMAIL`) and must ask their organization. Both 6-digit codes expire after 5 minutes (up to 3 attempts).

On **Self-host**, the **Email** field is read-only. On **Cloud**:

1. In the **Email** card, select **Change email**.
2. Enter your **New email** and select **Continue**. Executor sends a 6-digit code to your current email.
3. Enter the 6-digit **Approval code** (select **Resend code** if needed) and select **Continue**. Executor sends a second 6-digit code to your new email.
4. Enter the 6-digit **Confirmation code** and select **Change email**.

If the confirmation code does not arrive, another Executor account may already use that email address.

## Security

Sign in to Executor in a browser and open **Account settings → Security** (`/account/security`).

### Cloud: Passkeys and active sessions

- **Passkeys:** On a supported browser, device, or password manager, select **Add passkey** and follow its prompt. Registered passkeys show whether they are **Synced** or **Device-bound** and the date added; select **Remove** to delete one. To use a passkey on a compatible device, choose **Sign in with a passkey** on the sign-in screen. Registering a passkey does not disable email-code sign-in.
- **Active sessions:** Lists your current Executor browser sign-ins, showing client information, IP address (when recorded), **Last active**, and **Signed in**. Your current browser is labeled **This browser**. Select **Sign out** on any other session, or **Sign out other sessions** to revoke all other sessions at once.

### Self-host: Password, authenticator app, passkeys, SSO, and active sessions

- **Password:** Requires an existing credential password (an SSO-only user may have joined without setting one). Enter **Current password** and a **New password** (8–128 characters), then select **Change password**.
- **Authenticator app:** Optional. Enter your password and select **Set up**, scan the QR code with an authenticator app or password manager, enter the 6-digit code and select **Turn on**. Save the ten backup codes: each signs you in once if you lose your phone, and they are shown only once. From then on, signing in with your password also asks for a code. **New backup codes** replaces the old ones and **Turn off** stops asking; both need your password. The card is hidden if you have no password. It does not end sessions that are already signed in, so select **Sign out other sessions** if you want that.
- **Passkeys:** Optional. Select **Add passkey** and follow your browser's prompt, then choose **Use a passkey** on the sign-in page. A passkey signs you in without your password or an authenticator code, because your device checks your fingerprint, face or PIN. The card appears when the server is opened over HTTPS at a domain name, or at `localhost`.
- **Single sign-on:** Appears when your Self-host administrator configures OIDC. If you haven't linked your identity, select **Connect SSO** and use a verified email at an allowed domain. After linking, the card shows **Connected.** and you can sign in with SSO or your password.
- **Active sessions:** Lists your current Executor browser sign-ins and lets you revoke individual sessions or select **Sign out other sessions**.

Manage MCP OAuth grants under **Connections → Connected agents** and personal access tokens under **Account settings → Tokens** (`/account/tokens`). Signing out a browser session leaves personal access tokens active.

## Delete your account (Cloud only)

Deleting your account is permanent and available from **Account settings → Profile** (`/account/profile`) on **Cloud** only.

Before you confirm, the **Delete account** card previews what happens to each organization you belong to:

| Your membership in the organization | Outcome |
| --- | --- |
| You are the only member | **Deleted, with everything in it** — the organization and all its apps, accounts, and credentials are deleted. |
| Other members exist, and another owner exists (or you are a member/admin) | **You leave; your personal accounts there are deleted** — the organization stays, your membership ends, and your personal accounts in it are deleted. |
| Other members exist, and you are the only owner | **You are its only owner. Delete it first** — account deletion is blocked until you delete that organization from its **Settings** page. |

**Prerequisites:** Resolve any organization listed as blocked. If Executor reports a queued or running workflow or a webhook subscription still using something deletion would remove, wait for the work to finish or stop the subscription and retry.

1. Scroll to **Delete account** on `/account/profile` and select **Delete account**.
2. In **Delete your account?**, type your exact email address into **Confirm your email**.
3. Select **Delete account**.

Account deletion removes your sign-in methods, sessions, passkeys, API keys, MCP connections, and personal accounts and their saved credentials. Executor signs you out, redirects to `/`, and starts background deletion of organizations where you were the only member.

## Unsubscribe from optional emails (Cloud only)

Optional Cloud emails support one-click unsubscribe in email clients. You can also follow these steps while signed out.

1. Open the unsubscribe link from your latest optional Executor email.
2. On **Unsubscribe from optional emails?**, select **Unsubscribe**.
3. Executor confirms **You’re unsubscribed**.

Unsubscribing stops optional emails only. You can still request sign-in codes and receive essential account emails.

## Example

When a Cloud user belongs to two organizations — a personal workspace where they are the sole member (`members === 1`) and a team workspace where they are a regular member — opening `/account/profile` previews both outcomes before deletion:

```text
Personal workspace  -> Deleted, with everything in it
Team workspace      -> You leave; your personal accounts there are deleted
```

If that user is instead the only owner of a team workspace with two members, the **Delete account** button stays disabled with a **Settings** link to `/org/<slug>/organization`, and direct removal requests fail with `UserRemovalBlocked`.

## Limits

- **Display name:** Non-blank, maximum 120 characters.
- **Email change (Cloud):** Requires 6-digit codes from both the current and new email addresses (each expires in 5 minutes, up to 3 attempts). Not available on Self-host, and blocked for accounts linked to an organization SSO connection (`SSO_MANAGED_EMAIL`).
- **Self-host password:** 8–128 characters; requires an existing password.
- **Sessions vs. tokens:** Selecting **Sign out** or **Sign out other sessions** does not revoke personal access tokens.
- **Account deletion (Cloud only):** A sole owner of an organization with other members gets `UserRemovalBlocked`. Queued or running workflows and active webhook subscriptions can also block deletion while they use resources that would be removed.

## Related

- [API keys](/docs/api-keys)
- [Organizations and access](/docs/concepts/organizations-and-access)
- [Organization settings](/docs/organizations/settings)
- [Members and roles](/docs/organizations/members)
- [Plans and billing](/docs/cloud/billing)
