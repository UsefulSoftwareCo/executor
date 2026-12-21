// Only an operator-approved, interactive viewer may load the challenge.
export const recaptchaOrigin = (startUrl: string | undefined, configured: string | undefined) => {
  const site = startUrl && URL.parse(startUrl);
  return site &&
    site.protocol === "https:" &&
    configured?.split(",").some((item) => item.trim() === site.origin)
    ? site.origin
    : undefined;
};

const google = "https://www.google.com";
export const recaptchaSites = [google, "https://www.gstatic.com"];
export const recaptchaFrames = "frame-src " + google + "/recaptcha/";

export const recaptchaRequest = (address: string, navigation: boolean) => {
  const url = URL.parse(address);
  if (!url || url.username || url.password || !url.pathname.startsWith("/recaptcha/")) return false;
  return navigation ? url.origin === google : recaptchaSites.includes(url.origin);
};
