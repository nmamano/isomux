// Client ID Metadata Documents (CIMD, task 9889a8f9): an app's OAuth client
// id is an https URL, and the document at that URL names the app and its
// redirect URIs. The authorization server fetches it at /oauth/authorize.
//
// The fetch reaches a URL a stranger chose, so it is held to: https on the
// default port, no userinfo, no fragment; every address the host resolves to
// is public, and the connection goes to the checked address (no second
// lookup); no redirects; a time and a size cap. Documents are cached in the
// process.

import * as dns from "node:dns/promises";
import * as https from "node:https";
import * as net from "node:net";
import type { AppClient } from "./app-access.ts";

export const CLIENT_METADATA_TIMEOUT_MS = 5_000;
export const CLIENT_METADATA_MAX_BYTES = 5 * 1024;
export const CLIENT_METADATA_CACHE_MS = 10 * 60_000;
export const CLIENT_METADATA_CACHE_MAX = 200;
export const CLIENT_METADATA_IN_FLIGHT_MAX = 16;
/** System lookups at once. dns.lookup runs on the libuv thread pool (4
 * threads by default) and cannot be cancelled: slow lookups must never hold
 * the whole pool. */
export const CLIENT_METADATA_LOOKUP_MAX = 2;
export const CLIENT_NAME_MAX = 100;

export interface ClientMetadata extends AppClient {
  redirectUris: string[];
}

export type ClientMetadataRefusal =
  "bad_client_id" | "not_public" | "unreachable" | "bad_document";

export type ClientMetadataResult =
  | { ok: true; client: ClientMetadata }
  | { ok: false; reason: ClientMetadataRefusal };

/** How the fetch reaches the network; tests replace both. */
export interface ClientMetadataNet {
  /** Every address the host resolves to. */
  resolve(host: string, signal?: AbortSignal): Promise<string[]>;
  /** GET https://<host><path> connected to `address`, SNI and Host `host`,
   * no redirects, within the caps. Status and body bytes (at most
   * maxBytes + 1, so the caller sees an overrun). */
  get(args: {
    url: URL;
    address: string;
    timeoutMs: number;
    maxBytes: number;
  }): Promise<{ status: number; body: Uint8Array }>;
}

/** Whether an IPv4 or IPv6 literal is a public unicast address: not
 * loopback, private, link-local, CGNAT, unique local, multicast,
 * unspecified, documentation or reserved, and not an IPv4-mapped or
 * NAT64 form of one. */
export function isPublicAddress(address: string): boolean {
  const kind = net.isIP(address);
  if (kind === 4) return publicV4(v4Bytes(address));
  if (kind === 6) {
    const words = v6Words(address);
    return words !== null && publicV6(words);
  }
  return false;
}

/** The client id as a URL when it may be fetched, else null. */
export function parseClientId(clientId: string): URL | null {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.port) return null;
  if (url.hash || clientId.includes("#")) return null;
  if (url.pathname === "/" || url.pathname === "") return null;
  // The id is compared as a string: only its normal form is accepted, so
  // one document has one id.
  if (url.href !== clientId) return null;
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, ""))) return null;
  return url;
}

/** Validate a fetched document for `url`. */
export function parseClientDocument(
  url: URL,
  body: unknown,
): ClientMetadata | null {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return null;
  const doc = body as Record<string, unknown>;
  if (doc.client_id !== url.href) return null;
  const redirects = doc.redirect_uris;
  if (
    !Array.isArray(redirects) ||
    redirects.length === 0 ||
    redirects.length > 20 ||
    !redirects.every(
      (uri) =>
        typeof uri === "string" && uri.length <= 2000 && safeRedirect(uri),
    )
  )
    return null;
  const method = doc.token_endpoint_auth_method;
  const methods = doc.token_endpoint_auth_methods_supported;
  // A public client: "none" as its method, or among the methods it supports
  // (ChatGPT's document names private_key_jwt and lists "none" too).
  const publicClient =
    method === "none" || (Array.isArray(methods) && methods.includes("none"));
  if (!publicClient) return null;
  const name =
    typeof doc.client_name === "string" ? cleanName(doc.client_name) : "";
  return {
    clientId: url.href,
    name: name || url.hostname,
    host: url.hostname,
    redirectUris: [...(redirects as string[])],
  };
}

/** Whether `given` matches a registered redirect URI: the exact string, or
 * for an http loopback redirect (localhost, 127.0.0.1, [::1]) the same URI
 * with any port (RFC 8252 7.3). */
export function redirectMatches(
  registered: readonly string[],
  given: string,
): boolean {
  if (registered.includes(given)) return true;
  const target = loopbackWithoutPort(given);
  if (target === null) return false;
  return registered.some((uri) => loopbackWithoutPort(uri) === target);
}

/** Fetch (or take from the cache) and validate an app's document.
 *
 * The consent page calls this before sign-in, for any client id a stranger
 * sends, so the work is bounded. The caller waits at most
 * CLIENT_METADATA_TIMEOUT_MS for the lookup and again for the fetch; the
 * fetch itself stops then, but the system lookup cannot be cancelled and
 * runs on until the resolver gives up. Calls for one id share one fetch. At
 * most CLIENT_METADATA_IN_FLIGHT_MAX network operations and
 * CLIENT_METADATA_LOOKUP_MAX lookups run at once, each counted until it
 * settles, not until its caller stops waiting; the next is refused as
 * unreachable. */
export async function fetchClientMetadata(
  clientId: string,
  net: ClientMetadataNet = LIVE_NET,
): Promise<ClientMetadataResult> {
  const url = parseClientId(clientId);
  if (!url) return { ok: false, reason: "bad_client_id" };
  const cached = cache.get(url.href);
  if (cached && Date.now() < cached.until)
    return { ok: true, client: cached.client };
  if (cached) cache.delete(url.href);
  const pending = inFlight.get(url.href);
  if (pending) return pending;
  // The cap counts network work, not callers: a lookup or a fetch that
  // outlives its caller's deadline keeps its slot until it settles.
  if (busy >= CLIENT_METADATA_IN_FLIGHT_MAX)
    return { ok: false, reason: "unreachable" };
  const loading = load(url, net);
  inFlight.set(url.href, loading);
  try {
    return await loading;
  } finally {
    inFlight.delete(url.href);
  }
}

/** Network work that has started and not settled (see fetchClientMetadata). */
let busy = 0;
/** The lookups among it (CLIENT_METADATA_LOOKUP_MAX). */
let lookups = 0;

/** Hold one slot until `work` settles, whatever its caller does. */
function holdSlot<T>(work: Promise<T>): Promise<T> {
  busy += 1;
  void work.then(
    () => (busy -= 1),
    () => (busy -= 1),
  );
  return work;
}

/** Hold a lookup slot and a network slot until `work` settles. */
function holdLookup<T>(work: Promise<T>): Promise<T> {
  lookups += 1;
  void work.then(
    () => (lookups -= 1),
    () => (lookups -= 1),
  );
  return holdSlot(work);
}

async function load(
  url: URL,
  net: ClientMetadataNet,
): Promise<ClientMetadataResult> {
  let addresses: string[];
  if (lookups >= CLIENT_METADATA_LOOKUP_MAX)
    return { ok: false, reason: "unreachable" };
  const lookup = new AbortController();
  try {
    addresses = await within(
      holdLookup(net.resolve(url.hostname, lookup.signal)),
      CLIENT_METADATA_TIMEOUT_MS,
      lookup,
    );
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (addresses.length === 0) return { ok: false, reason: "unreachable" };
  if (!addresses.every(isPublicAddress))
    return { ok: false, reason: "not_public" };

  let answer: { status: number; body: Uint8Array };
  try {
    answer = await holdSlot(
      net.get({
        url,
        address: addresses[0],
        timeoutMs: CLIENT_METADATA_TIMEOUT_MS,
        maxBytes: CLIENT_METADATA_MAX_BYTES,
      }),
    );
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (answer.status !== 200) return { ok: false, reason: "unreachable" };
  if (answer.body.byteLength > CLIENT_METADATA_MAX_BYTES)
    return { ok: false, reason: "bad_document" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(answer.body),
    );
  } catch {
    return { ok: false, reason: "bad_document" };
  }
  const client = parseClientDocument(url, parsed);
  if (!client) return { ok: false, reason: "bad_document" };

  while (cache.size >= CLIENT_METADATA_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(url.href, {
    client,
    until: Date.now() + CLIENT_METADATA_CACHE_MS,
  });
  return { ok: true, client };
}

/** `work`, or a rejection once `ms` passes, which also aborts `controller`
 * so work that can stop does. */
function within<T>(
  work: Promise<T>,
  ms: number,
  controller: AbortController,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("timeout"));
    }, ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// ------------------------------------------------------------- internals

const cache = new Map<string, { client: ClientMetadata; until: number }>();
const inFlight = new Map<string, Promise<ClientMetadataResult>>();

/** Control characters out, runs of space folded, at most CLIENT_NAME_MAX. */
function cleanName(raw: string): string {
  return raw
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CLIENT_NAME_MAX)
    .trim();
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A private-use URI scheme of a native app (RFC 8252 7.1): a reverse
 * domain name, so it has a dot, which javascript:, data: and file: have not. */
const NATIVE_SCHEME = /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/;

/**
 * Whether a redirect URI may be registered. The consent page navigates the
 * browser to it, so only: https; http to a loopback host (RFC 8252 7.3); or
 * a native app's private-use scheme. Never a fragment or userinfo, so
 * javascript:, data:, file: and the like never reach the browser.
 */
function safeRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash || uri.includes("#") || url.username || url.password)
    return false;
  if (url.protocol === "https:") return url.hostname !== "";
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  return NATIVE_SCHEME.test(url.protocol);
}

/** An http loopback URI with its port removed, or null for any other. */
function loopbackWithoutPort(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname))
    return null;
  url.port = "";
  return url.href;
}

function v4Bytes(address: string): number[] {
  return address.split(".").map(Number);
}

function inV4(bytes: number[], prefix: number[], bits: number): boolean {
  let left = bits;
  for (let i = 0; i < 4 && left > 0; i++) {
    const take = Math.min(8, left);
    const mask = (0xff << (8 - take)) & 0xff;
    if ((bytes[i] & mask) !== ((prefix[i] ?? 0) & mask)) return false;
    left -= take;
  }
  return true;
}

/** IANA special-purpose IPv4 blocks that are not globally reachable. */
const V4_BLOCKED: [number[], number][] = [
  [[0], 8],
  [[10], 8],
  [[100, 64], 10],
  [[127], 8],
  [[169, 254], 16],
  [[172, 16], 12],
  [[192, 0, 0], 24],
  [[192, 0, 2], 24],
  [[192, 88, 99], 24],
  [[192, 168], 16],
  [[198, 18], 15],
  [[198, 51, 100], 24],
  [[203, 0, 113], 24],
  [[224], 4],
  [[240], 4],
];

function publicV4(bytes: number[]): boolean {
  return !V4_BLOCKED.some(([prefix, bits]) => inV4(bytes, prefix, bits));
}

/** Eight 16-bit words, or null. */
function v6Words(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) return null;
  let tail: number[] = [];
  const lastColon = text.lastIndexOf(":");
  const dotted = text.slice(lastColon + 1);
  if (dotted.includes(".")) {
    if (net.isIP(dotted) !== 4) return null;
    const b = v4Bytes(dotted);
    tail = [(b[0] << 8) | b[1], (b[2] << 8) | b[3]];
    text = text.slice(0, lastColon + 1) + "0:0";
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const part = (s: string) =>
    s === "" ? [] : s.split(":").map((w) => parseInt(w, 16));
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 1 && fill !== 0) return null;
  if (fill < 0) return null;
  const words = [...head, ...Array<number>(fill).fill(0), ...rest];
  if (words.length !== 8 || words.some((w) => Number.isNaN(w))) return null;
  if (tail.length) words.splice(6, 2, ...tail);
  return words;
}

function publicV6(w: number[]): boolean {
  const zeroUpTo = (n: number) => w.slice(0, n).every((x) => x === 0);
  // ::, ::1 and the deprecated IPv4-compatible ::/96.
  if (zeroUpTo(6)) return false;
  // IPv4-mapped ::ffff:0:0/96: judged as its IPv4 address.
  if (zeroUpTo(5) && w[5] === 0xffff)
    return publicV4([w[6] >> 8, w[6] & 0xff, w[7] >> 8, w[7] & 0xff]);
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48 reach IPv4 through a translator.
  if (w[0] === 0x64 && w[1] === 0xff9b) return false;
  // Global unicast is 2000::/3 only.
  if ((w[0] & 0xe000) !== 0x2000) return false;
  // Inside it: documentation 2001:db8::/32 and 3fff::/20, 6to4 2002::/16
  // (wraps an IPv4 address), Teredo and other 2001::/23 IETF blocks.
  if (w[0] === 0x2001 && w[1] === 0x0db8) return false;
  if (w[0] === 0x2002) return false;
  if (w[0] === 0x2001 && w[1] < 0x0200) return false;
  if ((w[0] & 0xfff0) === 0x3ff0) return false;
  return true;
}

/** The network as it is: the resolver, and an HTTPS GET connected to the
 * checked address with the host for SNI and certificate check. */
const LIVE_NET: ClientMetadataNet = {
  // The system resolver cannot be cancelled: an abort leaves the lookup to
  // finish, and its slot stays held until it does.
  async resolve(host) {
    const answers = await dns.lookup(host, { all: true, verbatim: true });
    return answers.map((answer) => answer.address);
  },
  get({ url, address, timeoutMs, maxBytes }) {
    return new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: url.hostname,
          servername: url.hostname,
          port: 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: { accept: "application/json" },
          // The connection goes to the address that was checked, never a
          // second lookup.
          lookup: (_host, options, callback) => {
            const family = net.isIP(address);
            if ((options as { all?: boolean }).all)
              (
                callback as (
                  e: null,
                  a: { address: string; family: number }[],
                ) => void
              )(null, [{ address, family }]);
            else
              (callback as (e: null, a: string, f: number) => void)(
                null,
                address,
                family,
              );
          },
          timeout: timeoutMs,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              chunks.push(
                chunk.subarray(0, maxBytes + 1 - (size - chunk.length)),
              );
              response.destroy();
              resolve({
                status: response.statusCode ?? 0,
                body: new Uint8Array(Buffer.concat(chunks)),
              });
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              body: new Uint8Array(Buffer.concat(chunks)),
            }),
          );
          response.on("error", reject);
        },
      );
      const timer = setTimeout(
        () => request.destroy(new Error("timeout")),
        timeoutMs,
      );
      request.on("close", () => clearTimeout(timer));
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", reject);
      request.end();
    });
  },
};
