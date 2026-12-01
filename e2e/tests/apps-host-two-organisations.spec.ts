import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer)("App capabilities across two organisations", (it) => {
  it.effect(
    "an app of one organisation that forges every identifier of another's is refused its accounts, tokens, settings, uses and events, a member of the other cannot read, link, unlink, set or end links in it and is told why, a link's return goes only to the person who started it, a failed link hook is run again only by someone who may change that link, and a departed member's credential goes only to the in-flight delivery of their own account's unlink event, within its window",
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* spawner.string(
          ChildProcess.make("node", ["packages/apps-host/testing/two-organisations.ts"]),
        );
        const result = JSON.parse(output.trim().split("\n").at(-1) ?? "null");
        expect(result).toEqual({
          forged: {
            tokenByMember: "NotLinked",
            tokenByAccountId: "NotLinked",
            tokenByAccountIdAsOwnMember: "NotLinked",
            tokenOfAppAccount: "NotLinked",
            tokenByOtherAppName: "NotDeclared",
            rejected: "NotLinked",
            rejectedAsOwnMember: "NotLinked",
            otherPath: "passed on",
            owners: {
              ok: true,
              value: [
                {
                  owner: { kind: "user", userId: "user_a" },
                  label: "org_a member",
                  accountId: "org_a ledger account",
                },
              ],
            },
            settingsHoldsB: false,
            settingsHoldsA: true,
            start: { deliver: false },
            resultStatus: 200,
            dueHoldsB: false,
            dueHoldsA: true,
            traversal: "Unavailable",
            planted: "NotLinked",
            anyAnswerHoldsBSecret: false,
          },
          own: {
            a: true,
            b: true,
            bShared: true,
            bSettings: true,
            bDue: true,
            bStart: { deliver: true },
          },
          usesOfB: [
            { app: "b", account: "user" },
            { app: "b", account: "shared" },
          ],
          bEventAfterForgedResult: "pending",
          pagesAcross: {
            readAccounts: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  "You may not see this app's accounts: only people who may use the app can.",
              },
            },
            linkAppAccount: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  'You may not link "shared": the app uses it for everyone, so only someone who manages the app can link it.',
              },
            },
            linkUserAccount: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  'You may not link "ledger": only people who may use the app can, and each links only their own.',
              },
            },
            unlinkMember: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  'You may not unlink "ledger" for that member: only they, or someone who manages the app, can.',
              },
            },
            readSettings: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  "You may not see or change this app's settings: only someone who manages the app can.",
              },
            },
            writeSetting: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  "You may not see or change this app's settings: only someone who manages the app can.",
              },
            },
            uses: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  "You may not see which apps used this account: only its owner, or someone it is shared with who may manage it, can.",
              },
            },
            endLinks: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  "You may not end this member's links: only someone who manages the organisation's members can, or, for one app, someone who manages that app.",
              },
            },
            endLinksNamingOwnOrganisation: {
              status: 403,
              body: {
                _tag: "Refused",
                message:
                  "You may not end this member's links: only someone who manages the organisation's members can, or, for one app, someone who manages that app.",
              },
            },
            noApp: {
              status: 403,
              body: {
                _tag: "Refused",
                message: "There is no deployed app here, or you may not see it.",
              },
            },
          },
          ownPagesStatus: 200,
          aLinksAfter: ["ledger linked", "shared linked"],
          hookSchedule: {
            oneRetryFirst: "pending now",
            oneRetrySecond: "failed now",
            standardFirst: "pending later",
            attemptedBefore: false,
            attemptedAfter: true,
          },
          hookRetry: { otherOrganisation: 403, eventOfAnotherApp: 404, own: 200, again: 409 },
          eventsAfterRetry: { a: "failed", b: "pending" },
          linkReturn: {
            otherOrganisation: { url: null },
            startedBySomeoneElse: { url: null },
            wrongToken: { url: null },
            starter: { url: "https://b.apps.test/done" },
            again: { url: null },
          },
          aSettingKept: true,
          departure: {
            started: { deliver: true },
            handedToItsHook: true,
            withoutTheDelivery: "NotLinked",
            withItsLinkEvent: "NotLinked",
            withAnotherAccountsUnlink: "NotLinked",
            withoutAccountId: "NotLinked",
            fromTheOtherOrganisation: "NotLinked",
            afterTheWindow: "NotLinked",
            recordedAfterTheWindow: true,
            endedAs: "failed",
            endedWithTheRecord: true,
            anyRefusedAnswerHoldsItsKey: false,
          },
        });
      }),
  );
});
