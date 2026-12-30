declare module "js-yaml" {
  export const CORE_SCHEMA: unknown;
  export const load: (text: string, options?: { readonly schema?: unknown }) => unknown;
}

declare module "swagger-client" {
  const SwaggerClient: {
    buildRequest(options: {
      spec: unknown;
      operationId?: string;
      pathName?: string;
      method?: string;
      parameters?: Readonly<Record<string, unknown>>;
      requestBody?: unknown;
      requestContentType?: string;
      responseContentType?: string;
      securities?: { authorized: Readonly<Record<string, unknown>> };
    }): unknown;
    resolve(options: {
      spec: unknown;
      skipNormalization: boolean;
      useCircularStructures: boolean;
      requestInterceptor: () => never;
    }): Promise<{ spec: unknown; errors: readonly unknown[] }>;
  };
  export default SwaggerClient;
}

declare module "swagger-client/es/execute/index.js" {
  export const buildRequest: (options: unknown) => unknown;
}

declare module "@scalar/types/utils" {
  export type UnknownObject = Record<string, unknown>;
}
