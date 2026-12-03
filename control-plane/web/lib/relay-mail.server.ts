// The mail relay's sender (task 3be8a01f part 6): one Resend call per mail,
// with the relay's own key and From (MAIL_RELAY_RESEND_KEY, MAIL_RELAY_FROM),
// so a relay sender that gets burned never touches cloud sign-in's domain.
//
// The mail holds a sign-in link, which is a credential: on a failure only the
// HTTP status is logged, never the request body.

import type { RelayMail, RelaySender } from "../../mail-relay";

const RESEND_URL = "https://api.resend.com/emails";
/** Inside the office's own 15 s deadline for the whole relay call. */
export const RELAY_SEND_TIMEOUT_MS = 10_000;

/** The sender for this deployment, or null when it has no relay key or
 * From. */
export function resendRelaySender(
  env: Record<string, string | undefined> = process.env,
  post: typeof fetch = globalThis.fetch,
): RelaySender | null {
  const apiKey = env.MAIL_RELAY_RESEND_KEY?.trim();
  const from = env.MAIL_RELAY_FROM?.trim();
  if (!apiKey || !from) return null;
  return async (mail: RelayMail) => {
    const response = await post(RESEND_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        // The name has only letters, marks, digits, space and - ' & _ , ( )
        // (sanitizeRelayName), so quoting it is enough.
        from: `"${mail.fromName}" <${from}>`,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
      }),
      signal: AbortSignal.timeout(RELAY_SEND_TIMEOUT_MS),
    });
    if (!response.ok)
      console.error(`[mail-relay] Resend answered ${response.status}`);
    return response.ok;
  };
}
