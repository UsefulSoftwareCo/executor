# Accounts and settings on a host with many members

Local Executor has one operator, who owns every app and every account, so each of these checks
answers yes there. A host with organisations and members (self-host, Cloud) must supply them, and
without them accounts and settings stay off: `withAppsHost` builds them only when given its
`accounts` options, and the broker cannot be built without a `LinkAuthority`.

The seams, all in `packages/apps-host`:

| Seam                           | Where                             | Asked when                                                                                  |
| ------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------- |
| `LinkAuthority`                | `src/contracts/link-authority.ts` | an account is linked to an app's declared account, from a connection or an existing account |
| `PagesAccess`                  | `src/contracts/pages-access.ts`   | every call to the app's accounts and settings endpoints                                     |
| `subject`                      | `makeNewFormatAccounts`           | who is linking, when the call does not say                                                  |
| `startConnection`, `mayManage` | `withAppsHost` `accounts` options | a member starts linking from the app's own page (`/_executor/accounts/link`)                |

## What each must decide and refuse

**Who may link for whom** (`LinkAuthority`, `PagesAccess` `accounts.connect`/`accounts.link`,
`mayManage`)

- A `user` account: only the member themselves, and only for an app they may use. Refuse linking
  for another member, even by someone who manages the app.
- An `app` account (one for everyone using the app): only someone who may manage the app.
- The account being linked must be one the person may use: their own, or one shared with them.
  Refuse an account id they merely know.
- The connection being completed must be the one started for this app, declared account and
  scope (`connection`); refuse it if the app's declaration changed since (`AccountConnectionTargetChanged`).

**Who may see which links** (`PagesAccess` `accounts.read`, `PagesPerson`)

- Anyone who may use the app sees the app's own links and their own.
- Only someone who may manage the app sees other members' links (`seesEveryMember`).
- The accounts offered for linking are only those the person may use (`usableAccounts`).
- Which apps used an account (`accounts.uses`): the account's owner, or someone it is shared
  with who may manage it. The recorded caller is what the app claimed, not verified.

**Unlinking is self-only for member accounts** (`PagesAccess` `accounts.unlink`)

- A member unlinks their own `user` account. Someone who manages the app may also unlink any
  member's, as cleanup; nobody else may.
- An `app` account: only someone who may manage the app.

**Who may change settings and shared accounts** (`PagesAccess` `settings.*`, `accounts.check`)

- Reading, writing and checking settings: only someone who may manage the app. Secret values are
  never returned, only whether they are set.
- Checking an account's health: someone who manages the app, or the account's owner.

**Also to decide**

- An app can ask for any linked member's token (`accounts.user.x.of(userId)`, `.all`), not only the
  caller's. Decide whether a multi-member host allows that for every app or only some.
- When a member leaves the organisation, their links to its apps should be unlinked, running the
  unlink hooks. Not built yet.

## Tests that would prove it

Each on the multi-member host, with at least two members (A, B) and an app manager (M):

1. A cannot link a `user` account for B; M cannot either.
2. A (not a manager) cannot link an `app` account; M can.
3. A cannot link B's account by its id, nor an account shared with nobody.
4. A completing a connection started for another app, declared account or scope is refused.
5. A sees the app's links and A's own, not B's; M sees all of them.
6. The accounts offered to A for linking are A's and those shared with A only.
7. A cannot unlink B's link; M can; A can unlink A's own.
8. A cannot read, write or check settings; M can; no response contains a secret value.
9. A cannot check B's account's health; B and M can.
10. `accounts.uses` for B's account is refused to A, allowed to B.
11. A signed out following `/_executor/accounts/link` on the app's address is sent to sign in and
    returned to it; a return address off the app's origin is refused.
12. Each refusal is a 403 with a message, and none of them changes a link, a setting or an account.
