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

export function readOfficeAddress(
  input: string,
  // True only in the test build, whose scratch office has no https.
  { allowHttp }: { allowHttp: boolean },
): OfficeAddress {
  const url = parseOfficeUrl(input);
  if (!url) return { ok: false, why: "invalid" };
  if (url.protocol !== "https:" && !allowHttp)
    return { ok: false, why: "needsHttps" };
  return { ok: true, origin: url.origin, url: url.href };
}
