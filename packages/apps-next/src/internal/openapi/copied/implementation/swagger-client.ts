/** Swagger is most of the OpenAPI module's code. Discovery from a cached catalog never needs it,
 * so a cold app Worker evaluates it only when it resolves a document or builds a request.
 */

export type SwaggerClient = typeof import("swagger-client").default;
export const loadSwaggerClient = () =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- dynamic import
  import("swagger-client/es/execute/index.js").then(
    (module) => ({ buildRequest: module.buildRequest }) as unknown as SwaggerClient,
  );
