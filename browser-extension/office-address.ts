import { officeSocketURL } from "../shared/browser-extension-protocol";

// The office origin for what the member typed in the popup's address field, or
// undefined when the extension cannot pair with it. An address typed without a
// scheme gets the first one officeSocketURL takes: http only on a loopback
// host, where an office serves plain HTTP, else https.
export function officeAddress(typed: string): string | undefined {
  const text = typed.trim();
  const addresses = text.includes("://")
    ? [text]
    : [`http://${text}`, `https://${text}`];
  for (const address of addresses) {
    try {
      officeSocketURL(address);
      return new URL(address).origin;
    } catch {}
  }
  return undefined;
}
