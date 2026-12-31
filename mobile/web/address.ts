// The address a person types or pastes on the first screen.

import { parseOfficeUrl } from "../../shared/floors.ts";

export type AddressRefusal = "invalid" | "needsHttps";

export type OfficeAddress =
  | {
      ok: true;
      // The office: scheme, host and port.
      origin: string;
      // What opens: the origin, with the path, query and fragment of a pasted
      // link. A sign-in link is a credential, so this is never stored.
      url: string;
    }
  | { ok: false; why: AddressRefusal };

// The link that "Open in the Isomux app" carries in https://isomux.com/open#<link>,
// "" when it has none. Null for every other address.
function carriedLink(url: URL): string | null {
  if (url.origin !== "https://isomux.com" || url.pathname !== "/open")
    return null;
  try {
    return decodeURIComponent(url.hash.slice(1));
  } catch {
    // Its "#" makes it no address.
    return url.hash;
  }
}

// Whether this is that address, with a link in it.
export function carriesLink(address: string): boolean {
  const url = parseOfficeUrl(address);
  return url !== null && !!carriedLink(url);
}

export function readOfficeAddress(
  input: string,
  // True only in the test build, whose scratch office has no https.
  { allowHttp }: { allowHttp: boolean },
): OfficeAddress {
  const given = parseOfficeUrl(input);
  const link = given && carriedLink(given);
  const url = link === null ? given : parseOfficeUrl(link);
  if (!url) return { ok: false, why: "invalid" };
  if (url.protocol !== "https:" && !allowHttp)
    return { ok: false, why: "needsHttps" };
  return { ok: true, origin: url.origin, url: url.href };
}
