// Pages browser control refuses before it acts. An agent may not go to an
// Isomux office page that the member did not offer: every office response
// carries this header, and the bridge learns office origins from it. Chrome
// does not let extensions act on Chrome Web Store pages.
import { httpOrigin } from "../shared/browser-extension-protocol";

export { httpOrigin };
export const OFFICE_MARKER_HEADER = "x-isomux-office";
// An app host sends a visitor without its sign-in through this office path,
// which redirects back to the app (app-auth.ts).
export const APP_MINT_PATH = "/auth/app";

/** True when url is an http(s) page of a known office other than the offer's. */
export function officePageRefused(
  url: string,
  offerOrigin: string | undefined,
  offices: ReadonlySet<string>,
): boolean {
  const origin = httpOrigin(url);
  return (
    origin !== undefined &&
    offices.has(origin) &&
    origin !== (offerOrigin && httpOrigin(offerOrigin))
  );
}

/** True when url is an http(s) page that Chrome keeps extensions off: a
 * Chrome Web Store host (extension_urls::IsWebstoreDomain in Chromium). */
export function chromeStorePage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.replace(/\.$/, "");
  return CHROME_STORE_HOSTS.some(
    (store) => host === store || host.endsWith(`.${store}`),
  );
}
const CHROME_STORE_HOSTS = ["chrome.google.com", "chromewebstore.google.com"];

/** True when url is the app sign-in hop (APP_MINT_PATH) of a known office:
 * its pathname is exactly that path. */
export function officeAppSignIn(
  url: string,
  offices: ReadonlySet<string>,
): boolean {
  const origin = httpOrigin(url);
  return (
    origin !== undefined &&
    offices.has(origin) &&
    new URL(url).pathname === APP_MINT_PATH
  );
}

/** The office origins this process knows: the seed, read at each check, and
 * the origins learned from marked responses, oldest dropped past the cap. */
export class OfficeOrigins {
  // A Set keeps insertion order, so its first entry is the oldest.
  private learned = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(
    private readonly seed: () => string[],
    private readonly cap = 1000,
  ) {}

  has(origin: string): boolean {
    const normalized = httpOrigin(origin);
    return normalized !== undefined && this.all().has(normalized);
  }

  /** Learns the origin of url. True when the origin is new. */
  learn(url: string): boolean {
    const origin = httpOrigin(url);
    if (origin === undefined || this.all().has(origin)) return false;
    this.learned.add(origin);
    if (this.learned.size > this.cap)
      this.learned.delete(this.learned.values().next().value!);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** The seed and the learned origins, normalized. */
  all(): ReadonlySet<string> {
    const origins = new Set(this.learned);
    for (const value of this.seed()) {
      const origin = httpOrigin(value);
      if (origin !== undefined) origins.add(origin);
    }
    return origins;
  }

  /** Calls listener after each new origin; returns the unsubscribe. */
  onLearn(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
