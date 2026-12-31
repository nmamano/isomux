// Where a notification leads (section 7 of internal-docs/mobile-apps.md). The
// path comes in a message, so it must not lead out of its office: any other
// origin, and what is no address, gives the office's start.
export function officeHref(path: unknown, office: string): string {
  const start = new URL("/", office);
  try {
    const target = new URL(typeof path === "string" ? path : "/", start);
    // A blob: address of the office has its origin too.
    if (target.origin === start.origin && target.protocol === start.protocol)
      return target.href;
  } catch {
    // Not an address.
  }
  return start.href;
}
