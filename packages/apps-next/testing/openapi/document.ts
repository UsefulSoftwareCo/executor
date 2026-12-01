const json = { "application/json": { schema: { type: "object" } } };

export const shopDocument = (api: string) => ({
  openapi: "3.1.0",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: `${api}/v1` }],
  paths: {
    "/customers": {
      get: {
        operationId: "GetCustomers",
        summary: "List customers",
        parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
        responses: { "200": { description: "Customers", content: json } },
      },
    },
    "/refunds": {
      post: {
        operationId: "PostRefunds",
        summary: "Refund a charge",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["charge"],
                properties: { charge: { type: "string" }, amount: { type: "integer" } },
              },
            },
          },
        },
        responses: { "200": { description: "The refund", content: json } },
      },
    },
    "/moved": {
      get: {
        operationId: "GetMoved",
        summary: "Moved within the API",
        responses: { "200": { description: "Customers", content: json } },
      },
    },
    "/away": {
      get: {
        operationId: "GetAway",
        summary: "Moved to another origin",
        responses: { "200": { description: "Anything", content: json } },
      },
    },
    "/declared": {
      get: {
        operationId: "GetDeclared",
        summary: "Moved to another host the provider declares",
        responses: { "200": { description: "Anything", content: json } },
      },
    },
    "/denied": {
      get: {
        operationId: "GetDenied",
        summary: "Always forbidden",
        responses: { "200": { description: "Never", content: json } },
      },
    },
  },
});
