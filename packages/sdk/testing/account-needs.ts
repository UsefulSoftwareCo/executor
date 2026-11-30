import { accountNeeds, hasDeclaredAccounts } from "../src/contracts/apps.ts";

const definition = { name: "Ledger", auth: {} } as never;
const todays = {
  accounts: {
    github: { scope: "user", provider: "prv_a", definition, cardinality: "many" },
    team: { scope: "app", provider: "prv_b", definition, cardinality: "one", health: true },
  },
} as never;
const before = JSON.stringify(todays);
const today = accountNeeds({ requirements: todays });
const declaredApp = {
  requirements: { accounts: {} },
  accounts: {
    declared: [{ name: "mailbox", scope: "user", provider: "prv_c", definition, profile: true }],
    url: "https://executor.test/apps/app_1",
  },
} as never;
console.log(
  JSON.stringify({
    today,
    todayUnchanged: JSON.stringify(todays) === before,
    todayDeclares: hasDeclaredAccounts({}),
    newFormat: accountNeeds(declaredApp),
    newFormatRequirements: (declaredApp as { requirements: { accounts: object } }).requirements
      .accounts,
    newFormatDeclares: hasDeclaredAccounts(declaredApp),
  }),
);
