// The consent page of an app that asks for access to the Isomux Cloud MCP
// (task 9889a8f9), remembered across a sign-in. A signed-out visitor goes to
// /signin; Google and the email link would return to the product's home,
// and the email link can open in another tab. So the browser keeps the
// consent page's path for a short time, and each sign-in returns there
// instead. Only a path of the consent page is kept or followed, never
// another site.

const RETURN_KEY = "isomux.consent-return";
/** As long as an emailed sign-in link lives. */
const RETURN_TTL_MS = 15 * 60_000;

/** Whether `path` is the consent page with its request. */
export function isConsentReturnPath(path: string): boolean {
  return (
    path.startsWith("/oauth/authorize?") &&
    !path.includes("\\") &&
    !path.includes("//")
  );
}

/** Keep the consent page's path before the visitor signs in. */
export function recordConsentReturn(path: string): void {
  if (!isConsentReturnPath(path)) return;
  try {
    localStorage.setItem(RETURN_KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {
    // Storage blocked: the sign-in returns home, and the app asks again.
  }
}

/** Where a sign-in should return: the kept consent page while it is fresh,
 * else `home`. */
export function signInReturn(home: string): string {
  try {
    const raw = localStorage.getItem(RETURN_KEY);
    if (!raw) return home;
    const kept = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (
      typeof kept.path === "string" &&
      typeof kept.at === "number" &&
      Date.now() - kept.at < RETURN_TTL_MS &&
      isConsentReturnPath(kept.path)
    )
      return kept.path;
  } catch {
    // Unreadable: go home.
  }
  return home;
}

/** Forget the kept path, once the consent page shows signed in. */
export function clearConsentReturn(): void {
  try {
    localStorage.removeItem(RETURN_KEY);
  } catch {
    // Nothing kept.
  }
}
