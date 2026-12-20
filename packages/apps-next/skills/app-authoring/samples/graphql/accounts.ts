import { Accounts, Provider } from "apps";

export const accounts = Accounts.declare({
  user: {
    linear: Provider.apiKey({ name: "Linear", label: "API key", hosts: ["api.linear.app"] }),
  },
});
