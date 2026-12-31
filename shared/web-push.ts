// Web Push helpers that the server and the browser share.
//
// A push device's id is derived from its subscription endpoint, so the
// browser can tell which listed device is itself without the server ever
// sending an endpoint back.

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Returns null for text that is not base64url (padding allowed).
export function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(text)) return null;
  const b64 = text.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  try {
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

// Whether a device's name holds the part that an agent gave in a
// push-device-off step (task e45ae707), in any case. No part: every device.
export function pushDeviceMatches(label: string, part?: string): boolean {
  return (
    part === undefined ||
    label.trim().toLowerCase().includes(part.trim().toLowerCase())
  );
}

// The first 16 hex characters of SHA-256(endpoint).
export async function pushDeviceId(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(endpoint),
  );
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
