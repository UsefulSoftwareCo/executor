# Executor for iPhone

The Executor mobile app: alerts from Executor apps, approving paused tool calls from the phone,
and opening your Executor apps. Version 1 signs in to Executor Cloud only.

It is an Expo app. Agent-written apps stay web apps hosted by Executor and open in the app's
browser; the app never downloads code that changes its own features (App Store guideline 2.5.2).
Native surfaces such as notifications and approvals use fixed templates driven by data.

## Variants

`APP_VARIANT` selects the build. Each has its own bundle identifier, so all three can sit on one
phone. The URL scheme is the bundle identifier: Executor Cloud accepts native OAuth redirects
(`sh.executor.app:/auth/callback`) only on a reverse-domain scheme.

| Variant       | Name             | Bundle identifier         |
| ------------- | ---------------- | ------------------------- |
| `development` | Executor Dev     | `sh.executor.app.dev`     |
| `preview`     | Executor Preview | `sh.executor.app.preview` |
| `production`  | Executor         | `sh.executor.app`         |

## Sign-in

The app registers a public OAuth client for each install and signs in with the authorization code
flow and PKCE in a browser sheet, asking for `executor offline_access` on the `https://api.executor.sh/api`
resource. In **Accounts**, add another sign-in, switch, or sign out of an individual account.
Each user and organization pair has a separate grant in the keychain. Refresh tokens rotate.
The first launch after upgrading keeps the original sign-in. Signing out of the current account
returns to the account list so you can explicitly choose the next one.

App pages open only for the grant that launched them. Approval links include the expected user
and organization IDs for the dashboard to check before showing the review. Notification taps
must include `userId` and `organization` matching the active account and either `kind: "app"` with
an `app` ID or `kind: "approval"` with a `run` ID. Other payloads are ignored.

## Personal team builds

Until the company Apple team is active, set `EXECUTOR_IOS_PERSONAL_TEAM_BUNDLE_ID` to a bundle
identifier of your own (for example `com.example.executor`). The build then signs with a personal
team and leaves out the push, time-sensitive and critical alert entitlements, which a personal team
cannot sign. Do not register the real `sh.executor.app*` identifiers on a personal team.

## Critical alerts

Apple grants the Critical Alerts entitlement on request. Set `EXECUTOR_IOS_CRITICAL_ALERTS=1` only
after the App ID has it; with it on earlier, signing fails.

## Building

```sh
bun run --cwd apps/mobile config:dev   # print the resolved Expo config
bun run --cwd apps/mobile eas:ios:dev  # development build on EAS
```

iOS builds run on EAS or on a Mac with Xcode.
