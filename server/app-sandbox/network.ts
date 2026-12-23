// The network of a sandboxed app: the internet and the server's resolver, and
// nothing else of the server or of a private network. The packet filter is the
// wall. The blackhole routes are a second one: alone they do not hold, since an
// app may bind a socket to the device and skip the route (SO_BINDTODEVICE).

// The one local service the app reaches: slirp4netns's address for the
// server's resolver.
export const SANDBOX_DNS = "10.0.2.3";
// slirp4netns's address for the server itself, refused.
export const SANDBOX_GATEWAY = "10.0.2.2";

// slirp4netns's own network: the app has 10.0.2.100 in it.
const SANDBOX_NET = "10.0.2.";

// Private, shared, link-local and special ranges, and Azure's metadata
// address, which is a public one.
const REFUSED = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/3",
];
const AZURE_METADATA = "168.63.129.16/32";

// The text of an address goes to nft and ip on a pipe, so nothing else may.
const ADDRESS = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;
function checked(addresses: readonly string[]): string[] {
  for (const address of addresses) {
    const parts = ADDRESS.exec(address)?.slice(1).map(Number);
    if (!parts || parts.slice(0, 4).some((n) => n > 255) || parts[4] > 32)
      throw new Error("not an IPv4 address with its prefix");
  }
  return [...new Set(addresses)];
}

// Every address or range the server itself answers on, as "address/prefix",
// from /proc/net/fib_trie: each "host LOCAL" entry with its own prefix, without
// loopback, which is the sandbox's own. Throws when the text has none at all,
// which is no answer from the kernel.
export function parseLocalAddresses(fibTrie: string): string[] {
  const found = new Set<string>();
  let address: string | null = null;
  for (const line of fibTrie.split("\n")) {
    const leaf = /^\s*\|-- (\S+)/.exec(line);
    if (leaf) {
      address = leaf[1];
      continue;
    }
    const local = /^\s*\/(\d+) host LOCAL\b/.exec(line);
    if (local && address !== null) found.add(`${address}/${local[1]}`);
  }
  if (found.size === 0)
    throw new Error("the kernel named no address of this server");
  return checked([...found]).filter((a) => !a.startsWith("127."));
}

// The nft text for the whole filter; `own` goes in a named set.
export function renderFilter(own: readonly string[]): string {
  const set = checked([...own, AZURE_METADATA]);
  return `table inet isomux {
  set own {
    type ipv4_addr
    flags interval
    auto-merge
    elements = { ${set.join(", ")} }
  }
  chain out {
    type filter hook output priority 0; policy drop;
    oif "lo" accept
    ip daddr ${SANDBOX_DNS} udp dport 53 accept
    ip daddr ${SANDBOX_DNS} tcp dport 53 accept
    ct state established,related accept
    ip daddr @own reject
    ip daddr { ${REFUSED.join(", ")} } reject
    meta nfproto ipv4 accept
  }
}
`;
}

// The nft text that adds addresses to that set in a running sandbox. An
// address inside a range the set already has is no error (auto-merge).
export function renderFilterAdd(added: readonly string[]): string {
  return `add element inet isomux own { ${checked(added).join(", ")} }\n`;
}

// The `ip -batch` text for the blackhole routes. Without the server's own
// addresses inside the sandbox's network, whose route would cut off the
// resolver; the filter refuses those.
export function renderRoutes(own: readonly string[]): string {
  const ranges = [...REFUSED, AZURE_METADATA, ...checked(own)].filter(
    // The kernel takes no route for these: multicast and "this network".
    (range) => !range.startsWith("224.") && !range.startsWith("0."),
  );
  return [...new Set(ranges)]
    .filter((range) => !range.startsWith(SANDBOX_NET))
    .map((range) => `route replace blackhole ${range}\n`)
    .join("");
}
