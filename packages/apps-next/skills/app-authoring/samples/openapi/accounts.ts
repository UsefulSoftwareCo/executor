// #region openapi-accounts
import { Accounts, Provider } from "apps";

export const accounts = Accounts.declare({
  app: {
    stripe: Provider.apiKey({ name: "Stripe", label: "Secret key", hosts: ["api.stripe.com"] }),
  },
});
// #endregion openapi-accounts
