import { Redacted } from "effect";
import type { AuthEmail } from "../contracts/email.ts";
import { escapeHtml } from "./email-messages.ts";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
const minute = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});
const until = (time: number) => `${minute.format(time)} UTC`;

interface Message {
  readonly to: string;
  readonly subject: string;
  readonly before: ReadonlyArray<string>;
  readonly link?: string;
  readonly after?: ReadonlyArray<string>;
}

const paragraph = (text: string) =>
  `<p style="margin:0 0 16px;color:#444444;font-size:16px;line-height:26px;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(text)}</p>`;

const organizationEmail = ({ to, subject, before, link, after = [] }: Message): AuthEmail => {
  const heading = escapeHtml(subject);
  const url = link === undefined ? "" : escapeHtml(link);
  return {
    to,
    subject,
    text: Redacted.make([...before, ...(link === undefined ? [] : [link]), ...after].join("\n\n")),
    html: Redacted.make(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading}</title></head>
<body style="margin:0;padding:0;background:#f6f6f6;color:#171717;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;"><tr><td align="center" style="padding:40px 16px;">
    <!--[if mso]><table role="presentation" width="520" align="center"><tr><td><![endif]-->
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" style="width:100%;max-width:520px;table-layout:fixed;border-collapse:separate;border-spacing:0;">
      <tr><td style="padding:0 0 24px;">
        <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>
          <td width="32" valign="middle"><img src="https://executor.sh/favicon-192.png" alt="" width="32" height="32" style="display:block;width:32px;height:32px;border:0;border-radius:6px;"></td>
          <td valign="middle" style="padding-left:10px;font-size:20px;line-height:28px;font-weight:700;letter-spacing:-0.5px;">Executor</td>
        </tr></table>
      </td></tr>
      <tr><td bgcolor="#ffffff" style="padding:32px 28px 16px;border:1px solid #e5e5e5;border-radius:12px;background:#ffffff;">
        <h1 style="margin:0 0 20px;font-size:22px;line-height:30px;letter-spacing:-0.4px;font-weight:700;overflow-wrap:anywhere;word-break:break-word;">${heading}</h1>
        ${before.map(paragraph).join("\n        ")}${
          link === undefined
            ? ""
            : `
        <p style="margin:0 0 20px;font-size:16px;line-height:26px;"><a href="${url}" style="color:#171717;text-decoration:underline;overflow-wrap:anywhere;word-break:break-all;">${url}</a></p>`
        }
        ${after.map(paragraph).join("\n        ")}
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body>
</html>`),
  };
};

export interface HeldOrganizationEmail {
  readonly to: string;
  readonly organization: string;
  readonly removedAt: number;
  readonly eraseAt: number;
  readonly profile: string;
}

export const organizationDeletedEmail = ({
  to,
  organization,
  removedAt,
  eraseAt,
  profile,
  person,
}: HeldOrganizationEmail & { readonly person: string }) =>
  organizationEmail({
    to,
    subject: `${organization} was deleted`,
    before: [
      `${person} deleted ${organization} on ${day.format(removedAt)}. Nobody can use it now, and any paid plan is cancelled.`,
      `Changed your mind? An owner can restore it until ${until(eraseAt)}:`,
    ],
    link: profile,
    after: [
      "After that it's erased for good.",
      "If you didn't expect this, restore it and check who has access.",
      "Need an invoice? Reply to this email.",
    ],
  });

export const organizationErasedSoonEmail = ({
  to,
  organization,
  removedAt,
  eraseAt,
  profile,
}: HeldOrganizationEmail) =>
  organizationEmail({
    to,
    subject: `${organization} will be erased on ${day.format(eraseAt)}`,
    before: [
      `${organization} was deleted on ${day.format(removedAt)}. This is the last reminder: to keep it, restore it before ${until(eraseAt)}.`,
    ],
    link: profile,
    after: ["If you meant to delete it, there's nothing to do."],
  });

export const organizationErasedEmail = ({
  to,
  organization,
  erasedAt,
}: {
  readonly to: string;
  readonly organization: string;
  readonly erasedAt: number;
}) =>
  organizationEmail({
    to,
    subject: `${organization} has been erased`,
    before: [
      `${organization} was erased on ${day.format(erasedAt)} and can't be restored. Copies in backups and caches can remain for a while longer.`,
    ],
  });
