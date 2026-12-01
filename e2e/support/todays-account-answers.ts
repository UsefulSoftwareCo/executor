export const pinned: Record<"local" | "self-host", unknown> = {
  local: {
    "app list": {
      status: 200,
      body: [
        {
          requirement: "team",
          account: {
            id: "<team>",
            provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
            method: "key",
            label: "pin-team",
            description: null,
            owner: "local",
            createdAt: "<date>",
          },
          createdAt: "<date>",
          health: {
            account: "<team>",
            info: null,
            infoCheckedAt: null,
            apps: [
              {
                app: "<app>",
                checkable: false,
                check: null,
              },
            ],
          },
        },
      ],
    },
    "user list": {
      status: 200,
      body: [
        {
          requirement: "mail",
          account: {
            id: "<mail>",
            provider: "prv_8df367cec92c9578c465715e3d0826935b68cf233518995fe4cac8da0ce1f224",
            method: "key",
            label: "pin-mail",
            description: null,
            owner: "local",
            createdAt: "<date>",
          },
          createdAt: "<date>",
          health: {
            account: "<mail>",
            info: null,
            infoCheckedAt: null,
            apps: [
              {
                app: "<app>",
                checkable: false,
                check: null,
              },
            ],
          },
        },
      ],
    },
    "app get": {
      status: 200,
      body: {
        requirement: "team",
        scope: "app",
        provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
        cardinality: "one",
        accounts: [
          {
            account: {
              id: "<team>",
              provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
              method: "key",
              label: "pin-team",
              description: null,
              owner: "local",
              createdAt: "<date>",
            },
            linked: true,
          },
          {
            account: {
              id: "<spare>",
              provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
              method: "key",
              label: "pin-spare",
              description: null,
              owner: "local",
              createdAt: "<date>",
            },
            linked: false,
          },
        ],
      },
    },
    "link the spare": {
      status: 200,
      body: {
        requirement: "team",
        account: {
          id: "<spare>",
          provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
          method: "key",
          label: "pin-spare",
          description: null,
          owner: "local",
          createdAt: "<date>",
        },
        createdAt: "<date>",
        health: {
          account: "<spare>",
          info: null,
          infoCheckedAt: null,
          apps: [
            {
              app: "<app>",
              checkable: false,
              check: null,
            },
          ],
        },
      },
    },
    "link it again": {
      status: 200,
      body: {
        requirement: "team",
        account: {
          id: "<spare>",
          provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
          method: "key",
          label: "pin-spare",
          description: null,
          owner: "local",
          createdAt: "<date>",
        },
        createdAt: "<date>",
        health: {
          account: "<spare>",
          info: null,
          infoCheckedAt: null,
          apps: [
            {
              app: "<app>",
              checkable: false,
              check: null,
            },
          ],
        },
      },
    },
    "app list after the link": {
      status: 200,
      body: [
        {
          requirement: "team",
          account: {
            id: "<spare>",
            provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
            method: "key",
            label: "pin-spare",
            description: null,
            owner: "local",
            createdAt: "<date>",
          },
          createdAt: "<date>",
          health: {
            account: "<spare>",
            info: null,
            infoCheckedAt: null,
            apps: [
              {
                app: "<app>",
                checkable: false,
                check: null,
              },
            ],
          },
        },
      ],
    },
    "link to no such requirement": {
      status: 422,
      body: {
        _tag: "RequirementMismatch",
        app: "<app>",
        requirement: "nothing",
        scope: "app",
        reason: "requirement",
        message:
          "The app's active version doesn't declare this requirement as one of its own, linked for every call.",
        recovery: {
          action:
            "Link the account to one of the app's own requirements, or to a user requirement under Your accounts.",
          instructions:
            "Read the app's account requirements and their scopes with appAccounts.appList or appAccounts.userList, and the accounts a requirement takes with appAccounts.appGet or appAccounts.userGet. Link only accounts of the provider the requirement names, in the requirement's own scope. Do not change the app's requirements to fit an account.",
        },
      },
    },
    "link to the user requirement": {
      status: 422,
      body: {
        _tag: "RequirementMismatch",
        app: "<app>",
        requirement: "mail",
        scope: "app",
        reason: "requirement",
        message:
          "The app's active version doesn't declare this requirement as one of its own, linked for every call.",
        recovery: {
          action:
            "Link the account to one of the app's own requirements, or to a user requirement under Your accounts.",
          instructions:
            "Read the app's account requirements and their scopes with appAccounts.appList or appAccounts.userList, and the accounts a requirement takes with appAccounts.appGet or appAccounts.userGet. Link only accounts of the provider the requirement names, in the requirement's own scope. Do not change the app's requirements to fit an account.",
        },
      },
    },
    "unlink the spare": {
      status: 200,
      body: {
        requirement: "team",
        account: "<spare>",
      },
    },
    "unlink it again": {
      status: 404,
      body: {
        _tag: "AccountNotFound",
        account: "<spare>",
        message: "The requested account could not be found.",
        recovery: {
          action: "Close this form and select an available account, or start a new connection.",
          instructions:
            "Inspect the current app\u2019s account selection and check whether the intended account still exists and is accessible. Guide selection of an available account or creation of a new connection. Do not silently substitute a different account.",
        },
      },
    },
    "app list after the unlink": {
      status: 200,
      body: [],
    },
    "unlink the user account": {
      status: 200,
      body: {
        requirement: "mail",
        account: "<mail>",
      },
    },
    "user list after the unlink": {
      status: 200,
      body: [],
    },
  },
  "self-host": {
    "app list": {
      status: 200,
      body: [
        {
          requirement: "team",
          account: {
            id: "<team>",
            provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
            method: "key",
            label: "pin-team",
            description: null,
            owner: "organization:<organization>",
            createdAt: "<date>",
          },
          createdAt: "<date>",
          signIn: {
            state: "saved",
            reconnectAt: null,
          },
          health: {
            account: "<team>",
            info: null,
            infoCheckedAt: null,
            apps: [
              {
                app: "<app>",
                checkable: false,
                check: null,
              },
            ],
          },
        },
      ],
    },
    "user list": {
      status: 200,
      body: [
        {
          requirement: "mail",
          account: {
            id: "<mail>",
            provider: "prv_8df367cec92c9578c465715e3d0826935b68cf233518995fe4cac8da0ce1f224",
            method: "key",
            label: "pin-mail",
            description: null,
            owner: "organization:<organization>",
            createdAt: "<date>",
          },
          createdAt: "<date>",
          signIn: {
            state: "saved",
            reconnectAt: null,
          },
          health: {
            account: "<mail>",
            info: null,
            infoCheckedAt: null,
            apps: [
              {
                app: "<app>",
                checkable: false,
                check: null,
              },
            ],
          },
        },
      ],
    },
    "app get": {
      status: 200,
      body: {
        requirement: "team",
        scope: "app",
        provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
        cardinality: "one",
        accounts: [
          {
            account: {
              id: "<team>",
              provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
              method: "key",
              label: "pin-team",
              description: null,
              owner: "organization:<organization>",
              createdAt: "<date>",
            },
            linked: true,
          },
          {
            account: {
              id: "<spare>",
              provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
              method: "key",
              label: "pin-spare",
              description: null,
              owner: "organization:<organization>",
              createdAt: "<date>",
            },
            linked: false,
          },
        ],
      },
    },
    "link the spare": {
      status: 200,
      body: {
        requirement: "team",
        account: {
          id: "<spare>",
          provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
          method: "key",
          label: "pin-spare",
          description: null,
          owner: "organization:<organization>",
          createdAt: "<date>",
        },
        createdAt: "<date>",
        signIn: {
          state: "saved",
          reconnectAt: null,
        },
        health: {
          account: "<spare>",
          info: null,
          infoCheckedAt: null,
          apps: [
            {
              app: "<app>",
              checkable: false,
              check: null,
            },
          ],
        },
      },
    },
    "link it again": {
      status: 200,
      body: {
        requirement: "team",
        account: {
          id: "<spare>",
          provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
          method: "key",
          label: "pin-spare",
          description: null,
          owner: "organization:<organization>",
          createdAt: "<date>",
        },
        createdAt: "<date>",
        signIn: {
          state: "saved",
          reconnectAt: null,
        },
        health: {
          account: "<spare>",
          info: null,
          infoCheckedAt: null,
          apps: [
            {
              app: "<app>",
              checkable: false,
              check: null,
            },
          ],
        },
      },
    },
    "app list after the link": {
      status: 200,
      body: [
        {
          requirement: "team",
          account: {
            id: "<spare>",
            provider: "prv_82ce55252d0d41601e2b5f37635579720bfa687feb66d3ca1a4c71a2fa84f694",
            method: "key",
            label: "pin-spare",
            description: null,
            owner: "organization:<organization>",
            createdAt: "<date>",
          },
          createdAt: "<date>",
          signIn: {
            state: "saved",
            reconnectAt: null,
          },
          health: {
            account: "<spare>",
            info: null,
            infoCheckedAt: null,
            apps: [
              {
                app: "<app>",
                checkable: false,
                check: null,
              },
            ],
          },
        },
      ],
    },
    "link to no such requirement": {
      status: 422,
      body: {
        _tag: "RequirementMismatch",
        app: "<app>",
        requirement: "nothing",
        scope: "app",
        reason: "requirement",
        message:
          "The app's active version doesn't declare this requirement as one of its own, linked for everyone.",
        recovery: {
          action:
            "Link the account to one of the app's own requirements, or link it for yourself if the requirement is a user one.",
          instructions:
            "Read the app's account requirements and their scopes with appAccounts.appList or appAccounts.userList, and the accounts a requirement takes with appAccounts.appGet or appAccounts.userGet. Link only accounts of the provider the requirement names, in the requirement's own scope. Do not change the app's requirements to fit an account.",
        },
      },
    },
    "link to the user requirement": {
      status: 422,
      body: {
        _tag: "RequirementMismatch",
        app: "<app>",
        requirement: "mail",
        scope: "app",
        reason: "requirement",
        message:
          "The app's active version doesn't declare this requirement as one of its own, linked for everyone.",
        recovery: {
          action:
            "Link the account to one of the app's own requirements, or link it for yourself if the requirement is a user one.",
          instructions:
            "Read the app's account requirements and their scopes with appAccounts.appList or appAccounts.userList, and the accounts a requirement takes with appAccounts.appGet or appAccounts.userGet. Link only accounts of the provider the requirement names, in the requirement's own scope. Do not change the app's requirements to fit an account.",
        },
      },
    },
    "unlink the spare": {
      status: 200,
      body: {
        requirement: "team",
        account: "<spare>",
      },
    },
    "unlink it again": {
      status: 404,
      body: {
        _tag: "AccountNotFound",
        account: "<spare>",
        message: "The requested account could not be found.",
        recovery: {
          action: "Close this form and select an available account, or start a new connection.",
          instructions:
            "Inspect the current app\u2019s account selection and check whether the intended account still exists and is accessible. Guide selection of an available account or creation of a new connection. Do not silently substitute a different account.",
        },
      },
    },
    "app list after the unlink": {
      status: 200,
      body: [],
    },
    "unlink the user account": {
      status: 200,
      body: {
        requirement: "mail",
        account: "<mail>",
      },
    },
    "user list after the unlink": {
      status: 200,
      body: [],
    },
  },
};
