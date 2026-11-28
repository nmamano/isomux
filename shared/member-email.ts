// A member's sign-in email address (task 3be8a01f): the one rule for what the
// wall, the owner's form and the server accept. Shared so the UI can check an
// address before it sends it.

// One plain address: trimmed, NFC, lower case, at most 254 characters, no
// CR, LF or other white space, exactly one "@", no display name or list. A
// non-ASCII local part is refused; a non-ASCII domain is returned in
// punycode. null when the input is not such an address.
export function normalizeEmail(raw: string): string | null {
  const s = raw.trim().normalize("NFC");
  if (!s || /\s/.test(s)) return null;
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@") || at === s.length - 1) return null;
  const local = s.slice(0, at).toLowerCase();
  // Printable ASCII without the characters that start a display name, a
  // quoted part, a comment or a list.
  if (!/^[\x21-\x7e]+$/.test(local) || /[<>()[\]\\,;:"]/.test(local))
    return null;
  const domain = toAsciiDomain(s.slice(at + 1).toLowerCase());
  if (!domain) return null;
  const email = `${local}@${domain}`;
  return email.length <= MAX_EMAIL_LENGTH ? email : null;
}

const MAX_EMAIL_LENGTH = 254;

// The domain in ASCII (punycode for non-ASCII labels), or null. Plain
// letters, digits, hyphens and dots only, every label 1-63 characters.
function toAsciiDomain(domain: string): string | null {
  // The URL parser would drop a port, a path or a query, and read a percent
  // escape: refuse them before it sees the text.
  if (/[/:?#[\]\\%@]/.test(domain)) return null;
  let ascii: string;
  try {
    ascii = new URL(`http://${domain}/`).hostname;
  } catch {
    return null;
  }
  if (ascii !== ascii.toLowerCase()) return null;
  const labels = ascii.split(".");
  if (
    labels.some(
      (l) => l.length === 0 || l.length > 63 || !/^[a-z0-9-]+$/.test(l),
    )
  )
    return null;
  return ascii;
}
