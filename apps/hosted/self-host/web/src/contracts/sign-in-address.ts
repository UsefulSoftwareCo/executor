export const signInAddress = (configured: string, here: string): string | null => {
  const opened = new URL(here);
  const address = new URL(configured);
  if (address.origin === opened.origin) return null;
  address.pathname = opened.pathname;
  address.search = opened.search;
  return address.href;
};
