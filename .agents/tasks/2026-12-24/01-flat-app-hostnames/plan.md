# Flat app hostnames for self-host

**Date:** 2026-12-24
**Task:** 01-flat-app-hostnames

## Objective

A self-host operator picks the app page hostname format with one variable. `flat` serves
`<app>--<org>.<base>`, so one wildcard DNS record and Cloudflare's free certificate cover
every organization. `nested` (`<app>.<org>.<base>`) stays the default.

## Configuration

| Variable                            | Values                                         | Default             |
| ----------------------------------- | ---------------------------------------------- | ------------------- |
| `EXECUTOR_APP_UI_BASE_URL` (exists) | bare HTTPS origin, e.g. `https://yourapps.dev` | unset: no app pages |
| `EXECUTOR_APP_UI_HOST_FORMAT` (new) | `nested`, `flat`                               | `nested`            |

Any other value stops startup with a message naming the variable and both values. It has no
effect without an app base. On localhost, where the base is derived, it applies too.

## Decisions

- **Named formats, not a template** (`{app}--{org}`): a template can be ambiguous or
  unparseable, and Executor must turn every hostname back into one app and organization.
- **`--`, split at the last one:** organization slugs cannot contain `--`, so it is unambiguous.
  Upstream used `--` before (`ca4ac58f4`) but kept the first two pieces of the split.
- **Self-host only.** Cloud prepares a certificate per organization around nested names.
  `appAddresses` gets an optional third argument defaulting to `nested`; Cloud callers are untouched.
- **One format at a time.** The other format's hostnames answer 404. No redirects.
- **No migration.** Addresses are computed from current slugs.

## Steps

- [x] `apps/hosted/server/src/contracts/app-ui.ts`: add `AppUiHostFormat`, `Schema.Literals(["nested", "flat"])`.
- [x] `apps/hosted/server/src/implementation/app-addresses.ts`: put each format's join and parse in
      one small codec; `origin` and `fromHost` use it. Leave `ownsHost` as is.
- [x] `apps/hosted/self-host/src/contracts/config.ts`: read the variable, failing with `SelfHostSettingInvalid`.
- [x] Add one self-host helper that returns `appAddresses(...)` from both settings. Use it in
      `routes.ts` and `apps-host.ts`, so the two callers cannot disagree.
- [x] `compose.yaml`: pass the variable through (the native host already forwards its environment).
- [x] Tests: `apps/hosted/server/test/app-addresses.{test,verifies}.ts` with `breaks/`, cases below.
- [x] Docs: `run/self-host/deploy.mdx`, `run/self-host.mdx`,
      and the self-host README, whose `--` address is wrong today for the default format.
- [x] Regenerate, never hand-edit: `bun run tests`, `bun run surface`. The environment reference covers released
      settings only: add the `self-host-meanings.ts` line when the next release is pinned.
- [x] Add a `notes/fork-delta.md` entry.
- [ ] Offer the change upstream with `Public-PR:`.
- [x] Commit body: `Release-note: Feature: ...`.

## Test cases

- Both formats: `fromHost(origin(app, org))` returns the same app and org, for generated slugs.
- `flat`: `my-crm--acme-inc` gives `my-crm` and `acme-inc`; an app slug containing `--` round-trips.
- `flat`: a label of 63 characters works; 64 fails with `AppUiAddressInvalid` `too_long`.
- `flat` refuses two labels and a label without `--`; `nested` refuses one label.
- The dashboard host is never read as an app, including when it sits under the app base.
- Unset means `nested`; an unknown value fails with the clear message.

## Acceptance criteria

- [x] `bun run test apps/hosted/server/test/app-addresses.test.ts` and `bun run tests:break <id>` pass.
- [x] `bun run surface:check` and `bun run check` pass; nested behaviour and Cloud surfaces are unchanged.
- [x] (checked over HTTP, not in a browser) A self-host server with `flat` on localhost: `appUi.location` returns `app--org.localhost`, and
      that page completes sign-in and reads data. Browser QA needs the user's approval first.
- [ ] The journey for opening a hosted app page stays blocked (`apps.app-ui/open-page`): the browser
      driver cannot follow Open app to another origin. Report that; do not claim journey proof.

## Risks

- **Name length:** app + org can total at most 61 characters in `flat`. Longer pairs get the
  existing "shorten the name" error instead of a page.
- **Switching an existing install:** old app bookmarks break and people sign in to each app again.
  New-format apps save their URL at deploy (`EXECUTOR_APP_URL`), so redeploy those. Check during
  implementation whether installed desktop apps look their address up again.
- **Shared domain:** with a base like `https://w3api.dev`, app code is same-site with other services
  there. Docs recommend an apps-only domain.

## Rollout (operator)

1. Add the apps-only domain to Cloudflare; add a proxied CNAME `*` to `<tunnel-id>.cfargotunnel.com`.
2. Add tunnel ingress `*.yourapps.dev` to `http://127.0.0.1:4400`; keep the original Host header.
3. Set `EXECUTOR_APP_UI_BASE_URL=https://yourapps.dev` and `EXECUTOR_APP_UI_HOST_FORMAT=flat`; restart.
4. Open one app page and sign in. To roll back, restore the previous values and restart.
