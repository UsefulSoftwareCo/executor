export const newFormatRestApp = (marker: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "rest-routes",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "skills/items/SKILL.md",
    content: `---\nname: items\ndescription: How to use the items tools.\n---\n\nItems ${marker}.\n`,
  },
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import itemsSkill from "./skills/items/SKILL.md" with { type: "text" }

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Change = Tool.make("change", {
  parameters: Schema.Struct({ to: Schema.String }),
  success: Schema.String,
})
const Tools = Toolkit.make(Ping, Change)
const ToolsLive = Tools.toLayer({
  ping: () => Effect.succeed(${JSON.stringify(`pong ${marker}`)}),
  change: ({ to }) => Effect.succeed(\`changed to \${to}\`),
})
const ItemsSkill = McpServer.skill({
  uri: "skill://items/SKILL.md",
  files: { "SKILL.md": itemsSkill },
})

export const app = Layer.mergeAll(McpServer.toolkit(Tools), ItemsSkill).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "rest-routes",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

export const restAnswersBeforeTheMove = {
  owner: {
    call: {
      status: 200,
      body: "pong v0",
    },
    needsApproval: {
      status: 409,
      body: {
        _tag: "ToolApprovalRequired",
        app: "<app>",
        version: "<deployment>",
        tool: "change",
        mayHaveWritten: true,
        message:
          "“change” needs approval, and this request cannot present an approval prompt. This call may have changed data.",
        reference: "string",
      },
    },
    notDeployed: {
      status: 409,
      body: {
        _tag: "AppNotDeployed",
        app: "<saved>",
        message: "The app has no active version to load.",
        recovery: {
          action: "Open Source and deploy the app before using its tools or accounts.",
          instructions:
            "Check the current app’s source and active version. Resolve any build errors and deploy the intended source through the supported app flow. Verify tool discovery after deploying.",
        },
        reference: "string",
      },
    },
    skills: {
      status: 200,
      body: {
        revision: "39fabf95c19adddbd2465bd7b931d00975262df86d1d2b15377a455e763bd6e6",
        app: {
          id: "<app>",
          name: "Rest routes <suffix>",
          slug: "<slug>",
        },
        version: "<deployment>",
        deployment: "<deployment>",
        skills: [
          {
            name: "items",
            description: "How to use the items tools.",
          },
        ],
      },
    },
    skill: {
      status: 200,
      body: {
        name: "items",
        description: "How to use the items tools.",
        revision: "39fabf95c19adddbd2465bd7b931d00975262df86d1d2b15377a455e763bd6e6",
        app: {
          id: "<app>",
          name: "Rest routes <suffix>",
          slug: "<slug>",
        },
        version: "<deployment>",
        deployment: "<deployment>",
        file: "SKILL.md",
        content: "---\nname: items\ndescription: How to use the items tools.\n---\n\nItems v0.\n",
        files: ["SKILL.md"],
      },
    },
    notDeployedSkills: {
      status: 409,
      body: {
        _tag: "AppNotDeployed",
        app: "<saved>",
        message: "The app has no active version to load.",
        recovery: {
          action: "Open Source and deploy the app before using its tools or accounts.",
          instructions:
            "Check the current app’s source and active version. Resolve any build errors and deploy the intended source through the supported app flow. Verify tool discovery after deploying.",
        },
      },
    },
  },
  refused: {
    call: {
      status: 403,
      body: {
        _tag: "OrganizationForbidden",
        message: "Your current membership or role does not allow this action in this organization.",
        recovery: {
          action:
            "Check that you’re using the right account and organization. Copy the fix prompt into your agent to investigate the missing access.",
          instructions:
            "Check the signed-in identity, organization, and permission required for the failed operation. Identify a wrong context or a missing access grant and the supported way to resolve it. Do not bypass authorization or assume changing integration code can grant access.",
        },
        reference: "string",
      },
    },
    skills: {
      status: 403,
      body: {
        _tag: "OrganizationForbidden",
        message: "Your current membership or role does not allow this action in this organization.",
        recovery: {
          action:
            "Check that you’re using the right account and organization. Copy the fix prompt into your agent to investigate the missing access.",
          instructions:
            "Check the signed-in identity, organization, and permission required for the failed operation. Identify a wrong context or a missing access grant and the supported way to resolve it. Do not bypass authorization or assume changing integration code can grant access.",
        },
      },
    },
    skill: {
      status: 403,
      body: {
        _tag: "OrganizationForbidden",
        message: "Your current membership or role does not allow this action in this organization.",
        recovery: {
          action:
            "Check that you’re using the right account and organization. Copy the fix prompt into your agent to investigate the missing access.",
          instructions:
            "Check the signed-in identity, organization, and permission required for the failed operation. Identify a wrong context or a missing access grant and the supported way to resolve it. Do not bypass authorization or assume changing integration code can grant access.",
        },
      },
    },
  },
};
