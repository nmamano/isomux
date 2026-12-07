// A random id for the page. crypto.randomUUID exists only in a secure context:
// an office on plain http (a LAN or tailnet name) has getRandomValues alone.
export function randomId(
  c:
    | Partial<Pick<Crypto, "randomUUID" | "getRandomValues">>
    | undefined = typeof crypto === "undefined" ? undefined : crypto,
): string {
  if (c?.randomUUID) return c.randomUUID();
  if (c?.getRandomValues) {
    const bytes = c.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
