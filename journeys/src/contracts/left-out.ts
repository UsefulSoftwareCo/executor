const background =
  "a new organization's managed Executor app and its account arrive in the background after the organization is created, at no fixed moment, and nothing in the product says when provisioning has finished";

export const leftOutItems = {
  "managed-app": {
    label: "the organization's managed Executor app",
    because: background,
  },
  "managed-account": {
    label: "the organization's managed Executor account",
    because: background,
  },
  "managed-link": {
    label: "the link between the managed Executor app and its account",
    because: background,
  },
} as const;

export type LeftOutItem = keyof typeof leftOutItems;
