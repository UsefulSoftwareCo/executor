import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-undeclared-lists",
  kind: "invariant",
  tests: {
    "an-app-that-declares-neither-is-not-asked": {
      title:
        "listing prompts, resources or resource templates sends nothing to an app whose MCP server declares neither, before and after its tools are listed again, also when the app could not start at its deploy",
      invariant: "apps-host-undeclared-lists-not-asked",
    },
    "a-declared-list-is-asked-as-the-caller": {
      title:
        "an app that declares prompts, resources or a packaged skill is asked for that list as each member, and two members see their own prompts",
      invariant: "apps-host-declared-lists-asked-as-the-caller",
    },
    "an-unknown-declaration-is-asked": {
      title:
        "an app whose stored description has no declaration, is null or is not readable, or whose listing failed, is asked for every list",
      invariant: "apps-host-unknown-declaration-asked",
    },
    "a-per-member-app-keeps-its-declaration": {
      title:
        "an app that lists its tools only to a member keeps what its MCP server declared, so it is asked for its prompts and not for resources it has none of",
      invariant: "apps-host-per-member-app-keeps-its-declaration",
    },
    "a-new-prompt-shows-with-the-new-tools": {
      title:
        "prompts an app starts to declare show after a deploy, after a settings change, and at the latest one list request after its tool list is due again",
      invariant: "apps-host-new-declaration-shows-with-the-tools",
    },
    "a-forced-relist-stores-the-declaration": {
      title:
        "a call to a tool that is not in the stored list stores what the MCP server declares now with the new tools, whether that is more or less",
      invariant: "apps-host-forced-relist-stores-declaration",
    },
    "a-listing-keeps-the-rest-of-the-description": {
      title:
        "an app's accounts, settings, events and public paths stay in its stored description after a background listing, a forced one and a settings change",
      invariant: "apps-host-listing-keeps-description",
    },
    "an-older-listing-does-not-undo-a-settings-change": {
      title:
        "prompts and tools that a settings change adds stay listed and searchable when a listing that began before the change ends after it",
      invariant: "apps-host-settings-change-outlasts-older-listing",
    },
    "a-late-listing-is-still-stored": {
      title:
        "a listing is stored when another one of the same app began while it ran, whether that one failed or a tool call is waiting for this one",
      invariant: "apps-host-late-listing-stored",
    },
    "skipped-apps-are-relisted-four-at-a-time": {
      title:
        "one list request that leaves out 12 apps whose tool lists are due lists at most four of them at a time, and lists them all",
      invariant: "apps-host-skipped-apps-relisted-in-fours",
    },
    "a-list-only-members-get-is-asked-for": {
      title:
        "an app that declares prompts only to members is asked for them once a member's tools were listed, also after it is listed again without a member",
      invariant: "apps-host-member-only-lists-asked",
    },
    "an-app-out-of-reach-is-not-asked": {
      title:
        "an app closed to the member, and an app that was removed, are neither asked nor listed, whatever they declare",
      invariant: "apps-host-lists-ask-only-reachable-apps",
    },
  },
} as const satisfies TestFile;
