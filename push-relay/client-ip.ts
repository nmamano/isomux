// Which client a request counts for.
import { isIP } from "node:net";

/** The eight groups of an IPv6 address without a zone. */
function groups(ip: string): number[] {
  // The URL parser gives the short form, with an IPv4 tail as two groups.
  const short = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const [head, tail] = short
    .split("::")
    .map((side) =>
      side === "" ? [] : side.split(":").map((group) => parseInt(group, 16)),
    );
  if (!tail) return head;
  const zeros = new Array<number>(8 - head.length - tail.length).fill(0);
  return [...head, ...zeros, ...tail];
}

/**
 * The rate limit key of an IP address: IPv4 as it is, also when it is written
 * as IPv6 (::ffff:192.0.2.1), and IPv6 by its /64 network. Null when the text
 * is no IP address.
 */
export function clientKey(ip: string): string | null {
  const version = isIP(ip);
  if (version === 0) return null;
  if (version === 4) return ip;
  const all = groups(ip.split("%")[0]);
  const mapped = all.slice(0, 5).every((g) => g === 0) && all[5] === 0xffff;
  if (mapped)
    return [all[6] >> 8, all[6] & 255, all[7] >> 8, all[7] & 255].join(".");
  return all
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":");
}
