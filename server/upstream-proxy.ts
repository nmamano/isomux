// The proxy the server's environment names for outgoing HTTPS (HTTPS_PROXY,
// NO_PROXY), for a connection that does not read it itself: the secret
// proxy's own sockets, and Bun's WebSocket. Bun's fetch reads it.

export interface UpstreamProxy {
  url: string;
  noProxy: string;
}

export function companyProxy(
  env: Record<string, string | undefined>,
): UpstreamProxy | null {
  const url = env.HTTPS_PROXY || env.https_proxy;
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
  } catch {
    return null;
  }
  return { url, noProxy: env.NO_PROXY || env.no_proxy || "" };
}

export function noProxyMatches(noProxy: string, host: string, port: number) {
  for (const raw of noProxy.split(/[,\s]+/)) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    const [name, entryPort] = entry.startsWith("[")
      ? [entry.slice(1, entry.indexOf("]")), entry.split("]:")[1]]
      : entry.split(":");
    if (entryPort && Number(entryPort) !== port) continue;
    const bare = name.replace(/^\*?\./, "");
    if (host === bare || host.endsWith(`.${bare}`)) return true;
  }
  return false;
}
