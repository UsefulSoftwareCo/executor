export const ENTRY = "__executor_app.ts";

export const buildApp = async (): Promise<never> => {
  throw new Error("AppsHost never builds an app; AppsBuilder does.");
};
