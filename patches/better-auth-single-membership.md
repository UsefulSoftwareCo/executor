# Better Auth: one membership per person

`better-auth@1.7.20.patch` changes `createMember` in
`dist/plugins/organization/adapter.mjs`. It updates the person's `user` row
first, which holds that row until the transaction ends, then answers the
membership the person already has instead of creating another. Two invitations
accepted at the same moment give one membership, with or without a unique index.
`joinOrganization` in `apps/hosted/server` does the same where Executor adds a
member itself.

`@better-auth%2Foauth-provider@1.7.20.patch` adds `beforeRefresh`, which runs
for a known, unexpired refresh token before a new token is issued or a recent
answer is repeated. Executor uses it to refresh a connection only for a current
member.

`apps/hosted/self-host/test/single-membership.test.ts` and
`apps/hosted/server/test/approved-codes.test.ts` cover both. Drop each hunk when
Better Auth offers the same.
