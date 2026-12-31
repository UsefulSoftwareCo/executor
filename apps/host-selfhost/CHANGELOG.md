# @executor-js/host-selfhost

## 0.0.56

### Patch Changes

- Security fix for self-hosted servers. Please update.

## 0.0.55

### Patch Changes

- Security fixes. Please update.

## 0.0.54

### Patch Changes

- Self-host requires a current organization membership on every request. Removing a member ends their access right away.

- Credentials stay with the origin they were configured for when a service redirects. Redirects within an origin and signed downloads work as before. If an MCP or GraphQL server's URL redirects to another origin, update it to the address in the error.

- Self-host invite links admit one person each, and work only while the admin who made them is still an admin.

- Self-host no longer supports impersonation, and ends existing impersonation sessions when it starts.

- Self-host organizations can have more than 100 members.

## 0.0.53

### Patch Changes

- Updated dependencies [[`29413d8`](https://github.com/UsefulSoftwareCo/executor/commit/29413d8dafaeabfd9b9f10e5fddd1f5b735ffa30), [`31b24b8`](https://github.com/UsefulSoftwareCo/executor/commit/31b24b8564899b137106baf28f66fb3f15c33633), [`2e5aa16`](https://github.com/UsefulSoftwareCo/executor/commit/2e5aa16bedb4ba74448b3f9338754764b40519a0), [`4a08d8d`](https://github.com/UsefulSoftwareCo/executor/commit/4a08d8db6f74612e07f17494e222ff038d8af944), [`c03c9ad`](https://github.com/UsefulSoftwareCo/executor/commit/c03c9adc1fcd4a3f2b0a839878f7310f5fc835b4)]:
  - @executor-js/react@1.4.74
  - @executor-js/sdk@1.6.11
  - @executor-js/plugin-toolkits@1.5.46
  - @executor-js/app@1.4.4
  - @executor-js/mcp-apps-shell@1.4.22
  - @executor-js/plugin-graphql@1.6.11
  - @executor-js/plugin-mcp@1.6.11
  - @executor-js/plugin-openapi@1.6.11
  - @executor-js/analytics@0.1.18
  - @executor-js/api@1.4.74
  - @executor-js/execution@1.6.11
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.53
  - @executor-js/plugin-provider-service-split@0.0.25
  - @executor-js/runtime-quickjs@1.6.11

## 0.0.52

### Patch Changes

- [#2044](https://github.com/UsefulSoftwareCo/executor/pull/2044) [`004024b`](https://github.com/UsefulSoftwareCo/executor/commit/004024b453e9ba07317d2893f050a0d6dae6a67b) Thanks [@RhysSullivan](https://github.com/RhysSullivan)! - Add `EXECUTOR_DISABLE_AUTH_RATE_LIMIT` to the self-host. Better Auth 1.6.17 and later enforce sign-in rate limits strictly in production, and with no trusted proxy header every caller shares one bucket of three sign-ins per ten seconds. The Docker release gate signs in from many test files at once and tripped it. The flag is off by default; the e2e harness sets it for the image it tests.

- Updated dependencies []:
  - @executor-js/sdk@1.6.10
  - @executor-js/runtime-quickjs@1.6.10
  - @executor-js/execution@1.6.10
  - @executor-js/plugin-graphql@1.6.10
  - @executor-js/plugin-mcp@1.6.10
  - @executor-js/plugin-openapi@1.6.10
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.17
  - @executor-js/api@1.4.73
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.21
  - @executor-js/plugin-encrypted-secrets@0.0.52
  - @executor-js/plugin-provider-service-split@0.0.24
  - @executor-js/plugin-toolkits@1.5.45
  - @executor-js/react@1.4.73

## 0.0.51

### Patch Changes

- [#2026](https://github.com/UsefulSoftwareCo/executor/pull/2026) [`a6cdcf1`](https://github.com/UsefulSoftwareCo/executor/commit/a6cdcf1ccfae22e7d3378908c095e5c847c70f90) Thanks [@RhysSullivan](https://github.com/RhysSullivan)! - Cloud now authorizes every protected request against the local membership mirror through the shared `MemberDirectory` seam: the per-request org membership check, the admin gates on the account and admin planes, the org switcher's organization list, and the free-organization limit all read the mirror instead of calling WorkOS. WorkOS is now a write target and an event source only. The seam gains `membershipsOf(accountId)` and `membershipById(organizationId, membershipId)` on both hosts.

  The mirror is trusted only while it is **ready**: the backfill has written every organization and the Events reconciler has drained the stream within the last ten minutes (both recorded on the `workos_sync` row). Until then the membership check falls back to WorkOS, exactly as before, so a member the backfill has not written yet is not locked out and a member revoked while the reconciler was down is not let in. The deploy runs `scripts/ensure-workos-mirror-ready.ts` after the migrations: it runs the backfill if needed, drains the events stream itself if the reconciler has not recently (so the gate never waits on a cron this same deploy ships), and fails the deploy if the mirror is still not ready. An organization the mirror does not hold at all (one that predates the mirror and nobody has signed in to since) is resolved from WorkOS on demand for a caller WorkOS confirms as its member, so CLI and MCP tokens naming such an organization are not refused. Deleting an organization now cancels billing before deleting the WorkOS organization, and a retry after a partial deletion is admitted from the mirror even while the mirror is not ready.

  **Ops step (cloud):** add the `WORKOS_API_KEY` secret to the `production` GitHub environment so the deploy gate can run the backfill.

- Updated dependencies [[`d873caf`](https://github.com/UsefulSoftwareCo/executor/commit/d873caf6fb3aa7408270b42aaad77f53cf9ec090), [`89b0f8d`](https://github.com/UsefulSoftwareCo/executor/commit/89b0f8d74cfb7d6a839bf08a267d892fb0cc676e), [`40b2f2e`](https://github.com/UsefulSoftwareCo/executor/commit/40b2f2e38d642843eb7c984c020117e0db52acfc), [`55a8b5e`](https://github.com/UsefulSoftwareCo/executor/commit/55a8b5eaea88c20fa5c5f1852262db613b8ddb9f), [`65d939e`](https://github.com/UsefulSoftwareCo/executor/commit/65d939ebab6f77a00a3435fe3575399cd1cd3b7f), [`0e9d800`](https://github.com/UsefulSoftwareCo/executor/commit/0e9d8004e2f1b35ce948b382bb97c58ebf177911), [`3c263d7`](https://github.com/UsefulSoftwareCo/executor/commit/3c263d7580d1d9302a1dc5d63f2fab253fd409c2), [`61f71c5`](https://github.com/UsefulSoftwareCo/executor/commit/61f71c56fe799b6e0faa2b2f82a91f631bc6a979), [`a6cdcf1`](https://github.com/UsefulSoftwareCo/executor/commit/a6cdcf1ccfae22e7d3378908c095e5c847c70f90), [`be77521`](https://github.com/UsefulSoftwareCo/executor/commit/be775216cccddac6002b1f9442b3c8151e4f6063), [`f8cfa5f`](https://github.com/UsefulSoftwareCo/executor/commit/f8cfa5f5f475c6b9c14143663ed5861bec8f74af), [`d64639b`](https://github.com/UsefulSoftwareCo/executor/commit/d64639b1a50d2d292235aff8f727ca11fe9e43a6), [`e9055c1`](https://github.com/UsefulSoftwareCo/executor/commit/e9055c13bf73bc1860c8eded542fe566b51c3784), [`1f67d83`](https://github.com/UsefulSoftwareCo/executor/commit/1f67d83609b13a73d3dc8d630f48c8f54a02e6ca), [`905e097`](https://github.com/UsefulSoftwareCo/executor/commit/905e0972614aed5a3bb279b51dc060f87f892d75), [`cc0fd8f`](https://github.com/UsefulSoftwareCo/executor/commit/cc0fd8f6099f3d05c73a285ef14932c01ac212fa), [`85cf428`](https://github.com/UsefulSoftwareCo/executor/commit/85cf428905bbd73257fb3c3be5c89e762bf79377), [`38a7725`](https://github.com/UsefulSoftwareCo/executor/commit/38a7725876bcc9c8adeea9c7efbd190c121d3b86), [`3fd28a5`](https://github.com/UsefulSoftwareCo/executor/commit/3fd28a51fabb0fc96d0bf83408021e7cbca70bfe), [`3fd28a5`](https://github.com/UsefulSoftwareCo/executor/commit/3fd28a51fabb0fc96d0bf83408021e7cbca70bfe), [`929b233`](https://github.com/UsefulSoftwareCo/executor/commit/929b2338f225b3f80190ac7a6fe1f2473650c58c)]:
  - @executor-js/api@1.4.72
  - @executor-js/execution@1.6.9
  - @executor-js/sdk@1.6.9
  - @executor-js/plugin-mcp@1.6.9
  - @executor-js/react@1.4.72
  - @executor-js/plugin-openapi@1.6.9
  - @executor-js/plugin-graphql@1.6.9
  - @executor-js/plugin-toolkits@1.5.44
  - @executor-js/analytics@0.1.16
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.20
  - @executor-js/app@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.51
  - @executor-js/plugin-provider-service-split@0.0.23
  - @executor-js/runtime-quickjs@1.6.9

## 0.0.50

### Patch Changes

- Updated dependencies [[`31a8042`](https://github.com/UsefulSoftwareCo/executor/commit/31a8042450475fd86ea580f4dbd5dcc3c290c008), [`6d1f670`](https://github.com/UsefulSoftwareCo/executor/commit/6d1f670ce400ba2a516744a921996f2d1c7dcb68), [`b5271a6`](https://github.com/UsefulSoftwareCo/executor/commit/b5271a6f0cb6d0c42a6b9fbcdffe70fc2aad8bc6), [`caa0391`](https://github.com/UsefulSoftwareCo/executor/commit/caa03919a8f2a5c82ed13bc4ea9060e964af3a79)]:
  - @executor-js/sdk@1.6.8
  - @executor-js/plugin-openapi@1.6.8
  - @executor-js/api@1.4.71
  - @executor-js/plugin-graphql@1.6.8
  - @executor-js/plugin-mcp@1.6.8
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.15
  - @executor-js/execution@1.6.8
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.19
  - @executor-js/plugin-encrypted-secrets@0.0.50
  - @executor-js/plugin-provider-service-split@0.0.22
  - @executor-js/plugin-toolkits@1.5.43
  - @executor-js/react@1.4.71
  - @executor-js/runtime-quickjs@1.6.8

## 0.0.49

### Patch Changes

- Updated dependencies [[`75b3674`](https://github.com/UsefulSoftwareCo/executor/commit/75b3674136b44a2e43fb23eb7a058e7e51528527), [`98d6c6a`](https://github.com/UsefulSoftwareCo/executor/commit/98d6c6ad3272fca371fc2d8b14b2e332100d8322)]:
  - @executor-js/plugin-mcp@1.6.7
  - @executor-js/sdk@1.6.7
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.14
  - @executor-js/api@1.4.70
  - @executor-js/execution@1.6.7
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.18
  - @executor-js/plugin-encrypted-secrets@0.0.49
  - @executor-js/plugin-graphql@1.6.7
  - @executor-js/plugin-openapi@1.6.7
  - @executor-js/plugin-provider-service-split@0.0.21
  - @executor-js/plugin-toolkits@1.5.42
  - @executor-js/react@1.4.70
  - @executor-js/runtime-quickjs@1.6.7

## 0.0.48

### Patch Changes

- Updated dependencies [[`c695970`](https://github.com/UsefulSoftwareCo/executor/commit/c6959702f6459504463fe0e13fa1a576190460ed), [`21119da`](https://github.com/UsefulSoftwareCo/executor/commit/21119da662d2d225b033b3532e1f17d97311a39d), [`9a1fbd5`](https://github.com/UsefulSoftwareCo/executor/commit/9a1fbd5f0de25f622f303c76f998443c1bb72063)]:
  - @executor-js/plugin-mcp@1.6.6
  - @executor-js/execution@1.6.6
  - @executor-js/react@1.4.69
  - @executor-js/analytics@0.1.13
  - @executor-js/api@1.4.69
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.17
  - @executor-js/app@1.4.4
  - @executor-js/plugin-graphql@1.6.6
  - @executor-js/plugin-openapi@1.6.6
  - @executor-js/plugin-toolkits@1.5.41
  - @executor-js/plugin-provider-service-split@0.0.20
  - @executor-js/sdk@1.6.6
  - @executor-js/runtime-quickjs@1.6.6
  - @executor-js/plugin-encrypted-secrets@0.0.48

## 0.0.47

### Patch Changes

- Updated dependencies [[`00c2ab7`](https://github.com/UsefulSoftwareCo/executor/commit/00c2ab789eef94efd9c05d389870566bba7111c2), [`4d4ad7c`](https://github.com/UsefulSoftwareCo/executor/commit/4d4ad7c1d5690bc13ad37d9cdadf3775e464a3f5)]:
  - @executor-js/plugin-mcp@1.6.5
  - @executor-js/sdk@1.6.5
  - @executor-js/runtime-quickjs@1.6.5
  - @executor-js/execution@1.6.5
  - @executor-js/plugin-graphql@1.6.5
  - @executor-js/plugin-openapi@1.6.5
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.12
  - @executor-js/api@1.4.68
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.16
  - @executor-js/plugin-encrypted-secrets@0.0.47
  - @executor-js/plugin-provider-service-split@0.0.19
  - @executor-js/plugin-toolkits@1.5.40
  - @executor-js/react@1.4.68

## 0.0.46

### Patch Changes

- Updated dependencies [[`ffcfbc0`](https://github.com/UsefulSoftwareCo/executor/commit/ffcfbc0de27d0ae55215839fb70395b0b7d9a65c), [`10e16a5`](https://github.com/UsefulSoftwareCo/executor/commit/10e16a5baa2648657b70038e7d11429c58e4d242), [`9dcfaa5`](https://github.com/UsefulSoftwareCo/executor/commit/9dcfaa5ee8ad2ebc17407caf94d8d4dcf55e3562), [`515d6aa`](https://github.com/UsefulSoftwareCo/executor/commit/515d6aa391a04a3579a7b10f974ec316a563cf7a), [`06bf742`](https://github.com/UsefulSoftwareCo/executor/commit/06bf74254f3432e8d75fd8b493ef7a435ea4bc84)]:
  - @executor-js/plugin-mcp@1.6.4
  - @executor-js/sdk@1.6.4
  - @executor-js/react@1.4.67
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.11
  - @executor-js/api@1.4.67
  - @executor-js/execution@1.6.4
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.15
  - @executor-js/plugin-encrypted-secrets@0.0.46
  - @executor-js/plugin-graphql@1.6.4
  - @executor-js/plugin-openapi@1.6.4
  - @executor-js/plugin-provider-service-split@0.0.18
  - @executor-js/plugin-toolkits@1.5.39
  - @executor-js/runtime-quickjs@1.6.4

## 0.0.45

### Patch Changes

- Updated dependencies [[`66fb1a4`](https://github.com/UsefulSoftwareCo/executor/commit/66fb1a4154226d28691ca83bdf6f3daa417ef0ce), [`4b0fbf6`](https://github.com/UsefulSoftwareCo/executor/commit/4b0fbf68550516af9235c9267f91a962da993946), [`ba62f1a`](https://github.com/UsefulSoftwareCo/executor/commit/ba62f1a5d14b7002ba0a4686a9e1ae43bd77f54f), [`8324e1e`](https://github.com/UsefulSoftwareCo/executor/commit/8324e1eb8b03965050147309f049bdb52be6fcad), [`6305b6d`](https://github.com/UsefulSoftwareCo/executor/commit/6305b6d11505358fa73ec2b3e768ec4256c36435), [`c1f51b7`](https://github.com/UsefulSoftwareCo/executor/commit/c1f51b7f96328b795669bb3d241667660dc2b060), [`d7e4b73`](https://github.com/UsefulSoftwareCo/executor/commit/d7e4b73a86b8e413af70e0fcb26f38a35a3f4546), [`85b1955`](https://github.com/UsefulSoftwareCo/executor/commit/85b1955b4d24c332e637e15a025d64455e28a626), [`02b52cd`](https://github.com/UsefulSoftwareCo/executor/commit/02b52cd01b09d3601ffe88d1f9c0b777f26e76ae)]:
  - @executor-js/react@1.4.66
  - @executor-js/plugin-mcp@1.6.3
  - @executor-js/sdk@1.6.3
  - @executor-js/plugin-openapi@1.6.3
  - @executor-js/fumadb@1.5.8
  - @executor-js/app@1.4.4
  - @executor-js/mcp-apps-shell@1.4.14
  - @executor-js/plugin-graphql@1.6.3
  - @executor-js/plugin-toolkits@1.5.38
  - @executor-js/analytics@0.1.10
  - @executor-js/api@1.4.66
  - @executor-js/execution@1.6.3
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.45
  - @executor-js/plugin-provider-service-split@0.0.17
  - @executor-js/runtime-quickjs@1.6.3

## 0.0.44

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.6.2
  - @executor-js/runtime-quickjs@1.6.2
  - @executor-js/execution@1.6.2
  - @executor-js/plugin-graphql@1.6.2
  - @executor-js/plugin-mcp@1.6.2
  - @executor-js/plugin-openapi@1.6.2
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.9
  - @executor-js/api@1.4.65
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.13
  - @executor-js/plugin-encrypted-secrets@0.0.44
  - @executor-js/plugin-provider-service-split@0.0.16
  - @executor-js/plugin-toolkits@1.5.37
  - @executor-js/react@1.4.65

## 0.0.43

### Patch Changes

- Updated dependencies [[`9dff4e8`](https://github.com/UsefulSoftwareCo/executor/commit/9dff4e8e6598e7d3108634a71269245ba9b480bb), [`7c12aee`](https://github.com/UsefulSoftwareCo/executor/commit/7c12aeea390225291ce4c97865b392237ee7934d), [`ddbf0fe`](https://github.com/UsefulSoftwareCo/executor/commit/ddbf0feba38c8502d78fa20c3081391b8ba3d112), [`91062c2`](https://github.com/UsefulSoftwareCo/executor/commit/91062c2b1d7b8edbc8470ca5eaa544045652afaa), [`9c35f26`](https://github.com/UsefulSoftwareCo/executor/commit/9c35f269dd5de3548111fe5c83cf1e877f23c80d), [`62748e8`](https://github.com/UsefulSoftwareCo/executor/commit/62748e86122b747226c76c2e112c5c4d2b4f7095), [`0007474`](https://github.com/UsefulSoftwareCo/executor/commit/0007474602d8da3642648f216bfdb0f09eb0914f), [`d4afe0c`](https://github.com/UsefulSoftwareCo/executor/commit/d4afe0c79f146dd169a00988a2d5d0469297be19), [`55180cb`](https://github.com/UsefulSoftwareCo/executor/commit/55180cb1487f9a3a28ddc0ee0bedfab8464c1f72)]:
  - @executor-js/react@1.4.64
  - @executor-js/plugin-openapi@1.6.1
  - @executor-js/plugin-mcp@1.6.1
  - @executor-js/execution@1.6.1
  - @executor-js/sdk@1.6.1
  - @executor-js/api@1.4.64
  - @executor-js/app@1.4.4
  - @executor-js/mcp-apps-shell@1.4.12
  - @executor-js/plugin-graphql@1.6.1
  - @executor-js/plugin-toolkits@1.5.36
  - @executor-js/plugin-provider-service-split@0.0.15
  - @executor-js/analytics@0.1.8
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.43
  - @executor-js/runtime-quickjs@1.6.1

## 0.0.42

### Patch Changes

- Updated dependencies [[`c11bef2`](https://github.com/UsefulSoftwareCo/executor/commit/c11bef2cd049db7bbf51b15e18761b14acccb534), [`46cea2c`](https://github.com/UsefulSoftwareCo/executor/commit/46cea2cbb1f414ae58ac876819a51b11967909a6), [`a2d1417`](https://github.com/UsefulSoftwareCo/executor/commit/a2d141758e478274813c8c24d354e1fd0f66af49), [`2bdbedf`](https://github.com/UsefulSoftwareCo/executor/commit/2bdbedf257f54d7c209e8c856c618174c10d6bb3), [`0b0b74f`](https://github.com/UsefulSoftwareCo/executor/commit/0b0b74f673b8098c5248159be36c648097f3c87b), [`256e25e`](https://github.com/UsefulSoftwareCo/executor/commit/256e25e7b291b0c023bc7547d092004b66781bba)]:
  - @executor-js/plugin-mcp@1.6.0
  - @executor-js/plugin-openapi@1.6.0
  - @executor-js/sdk@1.6.0
  - @executor-js/react@1.4.63
  - @executor-js/plugin-provider-service-split@0.0.14
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.7
  - @executor-js/api@1.4.63
  - @executor-js/execution@1.6.0
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.11
  - @executor-js/plugin-encrypted-secrets@0.0.42
  - @executor-js/plugin-graphql@1.6.0
  - @executor-js/plugin-toolkits@1.5.35
  - @executor-js/runtime-quickjs@1.6.0

## 0.0.41

### Patch Changes

- Updated dependencies [[`d3f0617`](https://github.com/UsefulSoftwareCo/executor/commit/d3f0617deec06c57e0d6e1479fe668f79daf977d), [`32206c7`](https://github.com/UsefulSoftwareCo/executor/commit/32206c7f78654f638bfd27c25c71c30c3d6354be), [`9ecc7cb`](https://github.com/UsefulSoftwareCo/executor/commit/9ecc7cb8b30375ffa960e3fefe4d211e0254e691)]:
  - @executor-js/sdk@1.5.42
  - @executor-js/plugin-openapi@1.5.42
  - @executor-js/plugin-mcp@1.5.42
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.6
  - @executor-js/api@1.4.62
  - @executor-js/execution@1.5.42
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.10
  - @executor-js/plugin-encrypted-secrets@0.0.41
  - @executor-js/plugin-graphql@1.5.42
  - @executor-js/plugin-provider-service-split@0.0.13
  - @executor-js/plugin-toolkits@1.5.34
  - @executor-js/react@1.4.62
  - @executor-js/runtime-quickjs@1.5.42

## 0.0.40

### Patch Changes

- Updated dependencies [[`d572658`](https://github.com/UsefulSoftwareCo/executor/commit/d572658d74097917412256f10a3ea2e3974f44dd), [`a9b33d2`](https://github.com/UsefulSoftwareCo/executor/commit/a9b33d25c32fbb4a292b7e8963e22392f862a16f)]:
  - @executor-js/sdk@1.5.41
  - @executor-js/plugin-mcp@1.5.41
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.5
  - @executor-js/api@1.4.61
  - @executor-js/execution@1.5.41
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.9
  - @executor-js/plugin-encrypted-secrets@0.0.40
  - @executor-js/plugin-graphql@1.5.41
  - @executor-js/plugin-openapi@1.5.41
  - @executor-js/plugin-provider-service-split@0.0.12
  - @executor-js/plugin-toolkits@1.5.33
  - @executor-js/react@1.4.61
  - @executor-js/runtime-quickjs@1.5.41

## 0.0.39

### Patch Changes

- Updated dependencies [[`8ba64f6`](https://github.com/UsefulSoftwareCo/executor/commit/8ba64f675f6d6ab5302d4f68390c0b055d006f4a)]:
  - @executor-js/sdk@1.5.40
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.4
  - @executor-js/api@1.4.60
  - @executor-js/execution@1.5.40
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.8
  - @executor-js/plugin-encrypted-secrets@0.0.39
  - @executor-js/plugin-graphql@1.5.40
  - @executor-js/plugin-mcp@1.5.40
  - @executor-js/plugin-openapi@1.5.40
  - @executor-js/plugin-provider-service-split@0.0.11
  - @executor-js/plugin-toolkits@1.5.32
  - @executor-js/react@1.4.60
  - @executor-js/runtime-quickjs@1.5.40

## 0.0.38

### Patch Changes

- Updated dependencies [[`6c316c7`](https://github.com/UsefulSoftwareCo/executor/commit/6c316c77a9efc98784976236852b58c6156e016e)]:
  - @executor-js/sdk@1.5.39
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.3
  - @executor-js/api@1.4.59
  - @executor-js/execution@1.5.39
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.7
  - @executor-js/plugin-encrypted-secrets@0.0.38
  - @executor-js/plugin-graphql@1.5.39
  - @executor-js/plugin-mcp@1.5.39
  - @executor-js/plugin-openapi@1.5.39
  - @executor-js/plugin-provider-service-split@0.0.10
  - @executor-js/plugin-toolkits@1.5.31
  - @executor-js/react@1.4.59
  - @executor-js/runtime-quickjs@1.5.39

## 0.0.37

### Patch Changes

- [#1525](https://github.com/UsefulSoftwareCo/executor/pull/1525) [`c757e13`](https://github.com/UsefulSoftwareCo/executor/commit/c757e13fa5de3a0e49865f2198ee84788452c175) Thanks [@RhysSullivan](https://github.com/RhysSullivan)! - Export self-host traces to an OpenTelemetry collector when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, so a slow request can be read as a waterfall rather than a wall-clock number. Off by default; logs are a separate opt-in via `EXECUTOR_OTEL_EXPORT_LOGS`.

- Updated dependencies [[`df01d91`](https://github.com/UsefulSoftwareCo/executor/commit/df01d9197e7b4fca9bd0adaca0705a80435e188c), [`6a924dd`](https://github.com/UsefulSoftwareCo/executor/commit/6a924dd98de916d6ff8cea2329bf672f149b64f4), [`1de85fc`](https://github.com/UsefulSoftwareCo/executor/commit/1de85fc0201c0c23c0e71e003c49228d406af6c8)]:
  - @executor-js/plugin-openapi@1.5.38
  - @executor-js/sdk@1.5.38
  - @executor-js/react@1.4.58
  - @executor-js/plugin-provider-service-split@0.0.9
  - @executor-js/app@1.4.4
  - @executor-js/analytics@0.1.2
  - @executor-js/api@1.4.58
  - @executor-js/execution@1.5.38
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.6
  - @executor-js/plugin-encrypted-secrets@0.0.37
  - @executor-js/plugin-graphql@1.5.38
  - @executor-js/plugin-mcp@1.5.38
  - @executor-js/plugin-toolkits@1.5.30
  - @executor-js/runtime-quickjs@1.5.38

## 0.0.36

### Patch Changes

- [#1498](https://github.com/UsefulSoftwareCo/executor/pull/1498) [`657b913`](https://github.com/UsefulSoftwareCo/executor/commit/657b9135b8b841495b362936bf60bdca998c16eb) Thanks [@RhysSullivan](https://github.com/RhysSullivan)! - Add anonymous product analytics to the local daemon (CLI + desktop) and self-host: execution counts split by MCP/API plane, toolkit usage, integration add/remove, and artifact usage (created/viewed/updated/deleted, attributed to agent tools vs the console UI), filed under a persisted per-install anonymous id. Opt out with DO_NOT_TRACK or EXECUTOR_DISABLE_ANALYTICS.

- Updated dependencies [[`657b913`](https://github.com/UsefulSoftwareCo/executor/commit/657b9135b8b841495b362936bf60bdca998c16eb)]:
  - @executor-js/analytics@0.1.1
  - @executor-js/sdk@1.5.37
  - @executor-js/api@1.4.57
  - @executor-js/app@1.4.4
  - @executor-js/execution@1.5.37
  - @executor-js/host-mcp@1.4.4
  - @executor-js/mcp-apps-shell@1.4.5
  - @executor-js/plugin-encrypted-secrets@0.0.36
  - @executor-js/plugin-graphql@1.5.37
  - @executor-js/plugin-mcp@1.5.37
  - @executor-js/plugin-openapi@1.5.37
  - @executor-js/plugin-provider-service-split@0.0.8
  - @executor-js/plugin-toolkits@1.5.29
  - @executor-js/react@1.4.57
  - @executor-js/runtime-quickjs@1.5.37

## 0.0.35

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.36
  - @executor-js/runtime-quickjs@1.5.36
  - @executor-js/execution@1.5.36
  - @executor-js/plugin-graphql@1.5.36
  - @executor-js/plugin-mcp@1.5.36
  - @executor-js/plugin-openapi@1.5.36
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.56
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.35
  - @executor-js/plugin-provider-service-split@0.0.7
  - @executor-js/plugin-toolkits@1.5.28
  - @executor-js/react@1.4.56

## 0.0.34

### Patch Changes

- Updated dependencies [[`1b9b1f1`](https://github.com/UsefulSoftwareCo/executor/commit/1b9b1f10313834a625a411169ebf83f6181589df), [`af95edb`](https://github.com/UsefulSoftwareCo/executor/commit/af95edbb0bbde544bb1f4c6e18e9d64a2bcab0f8), [`99c808f`](https://github.com/UsefulSoftwareCo/executor/commit/99c808f09d3cf2263945efa4f6592cc4e78c9e08)]:
  - @executor-js/sdk@1.5.35
  - @executor-js/plugin-mcp@1.5.35
  - @executor-js/runtime-quickjs@1.5.35
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.55
  - @executor-js/execution@1.5.35
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-apps@0.1.6
  - @executor-js/plugin-encrypted-secrets@0.0.34
  - @executor-js/plugin-graphql@1.5.35
  - @executor-js/plugin-openapi@1.5.35
  - @executor-js/plugin-provider-service-split@0.0.6
  - @executor-js/plugin-toolkits@1.5.27
  - @executor-js/react@1.4.55

## 0.0.33

### Patch Changes

- Updated dependencies [[`e2712db`](https://github.com/UsefulSoftwareCo/executor/commit/e2712dbff98145c5c340832ffbdcb21113b9dd78), [`a86cc4e`](https://github.com/UsefulSoftwareCo/executor/commit/a86cc4e6d0252c90834f40ee09837d8a19cab7fe), [`7207347`](https://github.com/UsefulSoftwareCo/executor/commit/720734756a70b1b4f1564bdf82dc4118e5de2b76), [`0c4e9b4`](https://github.com/UsefulSoftwareCo/executor/commit/0c4e9b49fecb35ad71c92a464c3ea01131ff9d6f), [`171de20`](https://github.com/UsefulSoftwareCo/executor/commit/171de204725d10405c693549febc3a1cce2c24d8)]:
  - @executor-js/sdk@1.5.34
  - @executor-js/execution@1.5.34
  - @executor-js/plugin-openapi@1.5.34
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.54
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-apps@0.1.5
  - @executor-js/plugin-encrypted-secrets@0.0.33
  - @executor-js/plugin-graphql@1.5.34
  - @executor-js/plugin-mcp@1.5.34
  - @executor-js/plugin-provider-service-split@0.0.5
  - @executor-js/plugin-toolkits@1.5.26
  - @executor-js/react@1.4.54
  - @executor-js/runtime-quickjs@1.5.34

## 0.0.32

### Patch Changes

- Updated dependencies [[`5e0dd15`](https://github.com/UsefulSoftwareCo/executor/commit/5e0dd15291daaedf10f6eb8e03c5afdca8787764)]:
  - @executor-js/plugin-provider-service-split@0.0.4
  - @executor-js/sdk@1.5.33
  - @executor-js/runtime-quickjs@1.5.33
  - @executor-js/execution@1.5.33
  - @executor-js/plugin-graphql@1.5.33
  - @executor-js/plugin-mcp@1.5.33
  - @executor-js/plugin-openapi@1.5.33
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.53
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-apps@0.1.4
  - @executor-js/plugin-encrypted-secrets@0.0.32
  - @executor-js/plugin-toolkits@1.5.25
  - @executor-js/react@1.4.53

## 0.0.31

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.32
  - @executor-js/runtime-quickjs@1.5.32
  - @executor-js/execution@1.5.32
  - @executor-js/plugin-graphql@1.5.32
  - @executor-js/plugin-mcp@1.5.32
  - @executor-js/plugin-openapi@1.5.32
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.52
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-apps@0.1.3
  - @executor-js/plugin-encrypted-secrets@0.0.31
  - @executor-js/plugin-provider-service-split@0.0.3
  - @executor-js/plugin-toolkits@1.5.24
  - @executor-js/react@1.4.52

## 0.0.30

### Patch Changes

- Updated dependencies [[`9e38928`](https://github.com/UsefulSoftwareCo/executor/commit/9e38928f0fda9032b64b26990270c5d2b6690d13)]:
  - @executor-js/plugin-openapi@1.5.31
  - @executor-js/plugin-provider-service-split@0.0.2
  - @executor-js/sdk@1.5.31
  - @executor-js/runtime-quickjs@1.5.31
  - @executor-js/execution@1.5.31
  - @executor-js/plugin-graphql@1.5.31
  - @executor-js/plugin-mcp@1.5.31
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.51
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-apps@0.1.2
  - @executor-js/plugin-encrypted-secrets@0.0.30
  - @executor-js/plugin-toolkits@1.5.23
  - @executor-js/react@1.4.51

## 0.0.29

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.30
  - @executor-js/runtime-quickjs@1.5.30
  - @executor-js/execution@1.5.30
  - @executor-js/plugin-graphql@1.5.30
  - @executor-js/plugin-mcp@1.5.30
  - @executor-js/plugin-openapi@1.5.30
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.50
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-apps@0.1.1
  - @executor-js/plugin-encrypted-secrets@0.0.29
  - @executor-js/plugin-provider-service-split@0.0.1
  - @executor-js/plugin-toolkits@1.5.22
  - @executor-js/react@1.4.50

## 0.0.28

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.29
  - @executor-js/runtime-quickjs@1.5.29
  - @executor-js/execution@1.5.29
  - @executor-js/plugin-graphql@1.5.29
  - @executor-js/plugin-mcp@1.5.29
  - @executor-js/plugin-openapi@1.5.29
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.49
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.28
  - @executor-js/plugin-google@1.5.28
  - @executor-js/plugin-microsoft@1.5.28
  - @executor-js/plugin-toolkits@1.5.21
  - @executor-js/react@1.4.49

## 0.0.27

### Patch Changes

- Updated dependencies [[`1c48182`](https://github.com/UsefulSoftwareCo/executor/commit/1c4818254e71dc4ee27ff95f489e2c5cf330a450)]:
  - @executor-js/plugin-mcp@1.5.28
  - @executor-js/sdk@1.5.28
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.48
  - @executor-js/execution@1.5.28
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.27
  - @executor-js/plugin-google@1.5.27
  - @executor-js/plugin-graphql@1.5.28
  - @executor-js/plugin-microsoft@1.5.27
  - @executor-js/plugin-openapi@1.5.28
  - @executor-js/plugin-toolkits@1.5.20
  - @executor-js/react@1.4.48
  - @executor-js/runtime-quickjs@1.5.28

## 0.0.26

### Patch Changes

- Updated dependencies [[`c7ab1e2`](https://github.com/RhysSullivan/executor/commit/c7ab1e2d56884e0453af85f6399fd25a39f04785)]:
  - @executor-js/api@1.4.47
  - @executor-js/plugin-google@1.5.26
  - @executor-js/plugin-graphql@1.5.27
  - @executor-js/plugin-mcp@1.5.27
  - @executor-js/plugin-microsoft@1.5.26
  - @executor-js/plugin-openapi@1.5.27
  - @executor-js/plugin-toolkits@1.5.19
  - @executor-js/react@1.4.47
  - @executor-js/app@1.4.4
  - @executor-js/sdk@1.5.27
  - @executor-js/runtime-quickjs@1.5.27
  - @executor-js/execution@1.5.27
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.26

## 0.0.25

### Patch Changes

- [#1221](https://github.com/RhysSullivan/executor/pull/1221) [`3606317`](https://github.com/RhysSullivan/executor/commit/360631733e0d0595094a06b9a9fbe06b2714d16c) Thanks [@RhysSullivan](https://github.com/RhysSullivan)! - Send correct `Cache-Control` headers for the self-hosted web app. The SPA shell (`index.html`) and its client-route fallbacks are now served with `no-cache`, so a new deploy is picked up on the next visit instead of the browser rendering a stale UI from cache until a hard refresh. Content-hashed `/assets/*` are served `immutable` and cached long-term.

- Updated dependencies []:
  - @executor-js/sdk@1.5.26
  - @executor-js/runtime-quickjs@1.5.26
  - @executor-js/execution@1.5.26
  - @executor-js/plugin-graphql@1.5.26
  - @executor-js/plugin-mcp@1.5.26
  - @executor-js/plugin-openapi@1.5.26
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.46
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.25
  - @executor-js/plugin-google@1.5.25
  - @executor-js/plugin-microsoft@1.5.25
  - @executor-js/plugin-toolkits@1.5.18
  - @executor-js/react@1.4.46

## 0.0.24

### Patch Changes

- Updated dependencies [[`dc9bf71`](https://github.com/RhysSullivan/executor/commit/dc9bf717b81a3b719a137b25d01a8fd28e6cd699)]:
  - @executor-js/plugin-openapi@1.5.25
  - @executor-js/plugin-google@1.5.24
  - @executor-js/plugin-microsoft@1.5.24
  - @executor-js/sdk@1.5.25
  - @executor-js/runtime-quickjs@1.5.25
  - @executor-js/execution@1.5.25
  - @executor-js/plugin-graphql@1.5.25
  - @executor-js/plugin-mcp@1.5.25
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.45
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.24
  - @executor-js/plugin-toolkits@1.5.17
  - @executor-js/react@1.4.45

## 0.0.23

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.24
  - @executor-js/runtime-quickjs@1.5.24
  - @executor-js/execution@1.5.24
  - @executor-js/plugin-graphql@1.5.24
  - @executor-js/plugin-mcp@1.5.24
  - @executor-js/plugin-openapi@1.5.24
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.44
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.23
  - @executor-js/plugin-google@1.5.23
  - @executor-js/plugin-microsoft@1.5.23
  - @executor-js/plugin-toolkits@1.5.16
  - @executor-js/react@1.4.44

## 0.0.22

### Patch Changes

- Updated dependencies [[`29936d5`](https://github.com/RhysSullivan/executor/commit/29936d5981256f8f953797d9ce8ce073ac6a0b6a), [`29936d5`](https://github.com/RhysSullivan/executor/commit/29936d5981256f8f953797d9ce8ce073ac6a0b6a), [`29936d5`](https://github.com/RhysSullivan/executor/commit/29936d5981256f8f953797d9ce8ce073ac6a0b6a)]:
  - @executor-js/api@1.4.43
  - @executor-js/plugin-graphql@1.5.23
  - @executor-js/react@1.4.43
  - @executor-js/plugin-google@1.5.22
  - @executor-js/plugin-mcp@1.5.23
  - @executor-js/plugin-microsoft@1.5.22
  - @executor-js/plugin-openapi@1.5.23
  - @executor-js/plugin-toolkits@1.5.15
  - @executor-js/app@1.4.4
  - @executor-js/sdk@1.5.23
  - @executor-js/runtime-quickjs@1.5.23
  - @executor-js/execution@1.5.23
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.22

## 0.0.21

### Patch Changes

- Updated dependencies [[`1a1f9aa`](https://github.com/RhysSullivan/executor/commit/1a1f9aaae4e4d0f73311fd643919cdfaa637c124)]:
  - @executor-js/plugin-google@1.5.21
  - @executor-js/plugin-openapi@1.5.22
  - @executor-js/plugin-microsoft@1.5.21
  - @executor-js/sdk@1.5.22
  - @executor-js/runtime-quickjs@1.5.22
  - @executor-js/execution@1.5.22
  - @executor-js/plugin-graphql@1.5.22
  - @executor-js/plugin-mcp@1.5.22
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.42
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.21
  - @executor-js/plugin-toolkits@1.5.14
  - @executor-js/react@1.4.42

## 0.0.20

### Patch Changes

- Updated dependencies [[`4b361b9`](https://github.com/RhysSullivan/executor/commit/4b361b9f7220f679f582137f5375b29c3b72f919)]:
  - @executor-js/plugin-openapi@1.5.21
  - @executor-js/plugin-google@1.5.20
  - @executor-js/plugin-microsoft@1.5.20
  - @executor-js/sdk@1.5.21
  - @executor-js/runtime-quickjs@1.5.21
  - @executor-js/execution@1.5.21
  - @executor-js/plugin-graphql@1.5.21
  - @executor-js/plugin-mcp@1.5.21
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.41
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.20
  - @executor-js/plugin-toolkits@1.5.13
  - @executor-js/react@1.4.41

## 0.0.19

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.20
  - @executor-js/runtime-quickjs@1.5.20
  - @executor-js/execution@1.5.20
  - @executor-js/plugin-graphql@1.5.20
  - @executor-js/plugin-mcp@1.5.20
  - @executor-js/plugin-openapi@1.5.20
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.40
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.19
  - @executor-js/plugin-google@1.5.19
  - @executor-js/plugin-microsoft@1.5.19
  - @executor-js/react@1.4.40

## 0.0.18

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.19
  - @executor-js/runtime-quickjs@1.5.19
  - @executor-js/execution@1.5.19
  - @executor-js/plugin-graphql@1.5.19
  - @executor-js/plugin-mcp@1.5.19
  - @executor-js/plugin-openapi@1.5.19
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.39
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.18
  - @executor-js/plugin-google@1.5.18
  - @executor-js/plugin-microsoft@1.5.18
  - @executor-js/react@1.4.39

## 0.0.17

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.18
  - @executor-js/runtime-quickjs@1.5.18
  - @executor-js/execution@1.5.18
  - @executor-js/plugin-graphql@1.5.18
  - @executor-js/plugin-mcp@1.5.18
  - @executor-js/plugin-openapi@1.5.18
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.38
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.17
  - @executor-js/plugin-google@1.5.17
  - @executor-js/plugin-microsoft@1.5.17
  - @executor-js/react@1.4.38

## 0.0.16

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.17
  - @executor-js/runtime-quickjs@1.5.17
  - @executor-js/execution@1.5.17
  - @executor-js/plugin-graphql@1.5.17
  - @executor-js/plugin-mcp@1.5.17
  - @executor-js/plugin-openapi@1.5.17
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.37
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.16
  - @executor-js/plugin-google@1.5.16
  - @executor-js/plugin-microsoft@1.5.16
  - @executor-js/react@1.4.37

## 0.0.15

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.16
  - @executor-js/runtime-quickjs@1.5.16
  - @executor-js/execution@1.5.16
  - @executor-js/plugin-graphql@1.5.16
  - @executor-js/plugin-mcp@1.5.16
  - @executor-js/plugin-openapi@1.5.16
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.36
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.15
  - @executor-js/plugin-google@1.5.15
  - @executor-js/plugin-microsoft@1.5.15
  - @executor-js/react@1.4.36

## 0.0.14

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.15
  - @executor-js/plugin-openapi@1.5.15
  - @executor-js/plugin-mcp@1.5.15
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.35
  - @executor-js/execution@1.5.15
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.14
  - @executor-js/plugin-graphql@1.5.15
  - @executor-js/react@1.4.35
  - @executor-js/runtime-quickjs@1.5.15

## 0.0.13

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.14
  - @executor-js/runtime-quickjs@1.5.14
  - @executor-js/execution@1.5.14
  - @executor-js/plugin-graphql@1.5.14
  - @executor-js/plugin-mcp@1.5.14
  - @executor-js/plugin-openapi@1.5.14
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.34
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.13
  - @executor-js/react@1.4.34

## 0.0.12

### Patch Changes

- Updated dependencies [[`8244fee`](https://github.com/RhysSullivan/executor/commit/8244fee567cb2408650fc1fcd1a9e72cedc2f683)]:
  - @executor-js/execution@1.5.13
  - @executor-js/api@1.4.33
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-graphql@1.5.13
  - @executor-js/plugin-mcp@1.5.13
  - @executor-js/plugin-openapi@1.5.13
  - @executor-js/react@1.4.33
  - @executor-js/app@1.4.4
  - @executor-js/sdk@1.5.13
  - @executor-js/runtime-quickjs@1.5.13
  - @executor-js/plugin-encrypted-secrets@0.0.12

## 0.0.11

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.12
  - @executor-js/runtime-quickjs@1.5.12
  - @executor-js/execution@1.5.12
  - @executor-js/plugin-graphql@1.5.12
  - @executor-js/plugin-mcp@1.5.12
  - @executor-js/plugin-openapi@1.5.12
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.32
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.11
  - @executor-js/react@1.4.32

## 0.0.10

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.11
  - @executor-js/runtime-quickjs@1.5.11
  - @executor-js/execution@1.5.11
  - @executor-js/plugin-graphql@1.5.11
  - @executor-js/plugin-mcp@1.5.11
  - @executor-js/plugin-openapi@1.5.11
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.31
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.10
  - @executor-js/react@1.4.31

## 0.0.9

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.10
  - @executor-js/runtime-quickjs@1.5.10
  - @executor-js/execution@1.5.10
  - @executor-js/plugin-graphql@1.5.10
  - @executor-js/plugin-mcp@1.5.10
  - @executor-js/plugin-openapi@1.5.10
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.30
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.9
  - @executor-js/react@1.4.30

## 0.0.8

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.9
  - @executor-js/runtime-quickjs@1.5.9
  - @executor-js/execution@1.5.9
  - @executor-js/plugin-graphql@1.5.9
  - @executor-js/plugin-mcp@1.5.9
  - @executor-js/plugin-openapi@1.5.9
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.29
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.8
  - @executor-js/react@1.4.29

## 0.0.7

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.8
  - @executor-js/runtime-quickjs@1.5.8
  - @executor-js/execution@1.5.8
  - @executor-js/plugin-graphql@1.5.8
  - @executor-js/plugin-mcp@1.5.8
  - @executor-js/plugin-openapi@1.5.8
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.28
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.7
  - @executor-js/react@1.4.28

## 0.0.6

### Patch Changes

- Updated dependencies [[`7cee242`](https://github.com/RhysSullivan/executor/commit/7cee242f07687b0d8711201c620d8c61594adc15), [`7cee242`](https://github.com/RhysSullivan/executor/commit/7cee242f07687b0d8711201c620d8c61594adc15)]:
  - @executor-js/sdk@1.5.7
  - @executor-js/plugin-openapi@1.5.7
  - @executor-js/plugin-graphql@1.5.7
  - @executor-js/fumadb@1.5.7
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.27
  - @executor-js/execution@1.5.7
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.6
  - @executor-js/plugin-mcp@1.5.7
  - @executor-js/react@1.4.27
  - @executor-js/runtime-quickjs@1.5.7

## 0.0.5

### Patch Changes

- Updated dependencies [[`f485e4a`](https://github.com/RhysSullivan/executor/commit/f485e4a23cf3756b9e628cf2d9242fbc0b3da178)]:
  - @executor-js/react@1.4.26
  - @executor-js/app@1.4.4
  - @executor-js/plugin-graphql@1.5.4
  - @executor-js/plugin-mcp@1.5.4
  - @executor-js/plugin-openapi@1.5.4
  - @executor-js/sdk@1.5.4
  - @executor-js/runtime-quickjs@1.5.4
  - @executor-js/execution@1.5.4
  - @executor-js/api@1.4.26
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.3
  - @executor-js/runtime-quickjs@1.5.3
  - @executor-js/execution@1.5.3
  - @executor-js/plugin-graphql@1.5.3
  - @executor-js/plugin-mcp@1.5.3
  - @executor-js/plugin-openapi@1.5.3
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.25
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.4
  - @executor-js/react@1.4.25

## 0.0.3

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.2
  - @executor-js/runtime-quickjs@1.5.2
  - @executor-js/execution@1.5.2
  - @executor-js/plugin-graphql@1.5.2
  - @executor-js/plugin-mcp@1.5.2
  - @executor-js/plugin-openapi@1.5.2
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.24
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.3
  - @executor-js/react@1.4.24

## 0.0.2

### Patch Changes

- Updated dependencies []:
  - @executor-js/sdk@1.5.1
  - @executor-js/runtime-quickjs@1.5.1
  - @executor-js/execution@1.5.1
  - @executor-js/plugin-graphql@1.5.1
  - @executor-js/plugin-mcp@1.5.1
  - @executor-js/plugin-openapi@1.5.1
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.23
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.2
  - @executor-js/react@1.4.23

## 0.0.1

### Patch Changes

- Updated dependencies [[`7d7fbbd`](https://github.com/RhysSullivan/executor/commit/7d7fbbda9c0912e70334dcc809ec755ba3328f68), [`1ba0193`](https://github.com/RhysSullivan/executor/commit/1ba01932919e6aee25a76c4c093841df8539adad), [`9c9bcb6`](https://github.com/RhysSullivan/executor/commit/9c9bcb663e48ebb21a71f8058812319c1ec2a242)]:
  - @executor-js/sdk@1.5.0
  - @executor-js/plugin-openapi@1.5.0
  - @executor-js/execution@1.5.0
  - @executor-js/plugin-graphql@1.5.0
  - @executor-js/plugin-mcp@1.5.0
  - @executor-js/runtime-quickjs@1.5.0
  - @executor-js/app@1.4.4
  - @executor-js/api@1.4.22
  - @executor-js/host-mcp@1.4.4
  - @executor-js/plugin-encrypted-secrets@0.0.1
  - @executor-js/react@1.4.22
