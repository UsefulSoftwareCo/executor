import { Accounts, Provider } from "apps";

export const accounts = Accounts.declare({
  user: {
    shop: Provider.oauth2({
      name: "Shop",
      authorizationUrl: "https://shop.example.test/authorize",
      tokenUrl: "https://shop.example.test/token",
      hosts: ["api.shop.example.test"],
    }),
  },
});
