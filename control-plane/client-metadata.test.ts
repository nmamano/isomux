// Client metadata is an untrusted HTTPS fetch. The injected network boundary
// keeps these checks offline while proving that only checked public addresses
// reach the pinned connection.

import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import * as dns from "node:dns/promises";
import * as https from "node:https";
import { describe, expect, jest, spyOn, test } from "bun:test";
import {
  fetchClientMetadata,
  isPublicAddress,
  parseClientDocument,
  parseClientId,
  redirectMatches,
} from "./client-metadata.ts";
import type { ClientMetadataNet } from "./client-metadata.ts";

const REDIRECT = "https://assistant.example/callback";

function uniqueClientId(): string {
  return `https://metadata-${randomUUID()}.example/client.json`;
}

function metadata(
  clientId: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    client_id: clientId,
    client_name: "Assistant",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    ...over,
  };
}

function body(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

describe("CIMD client identifiers and documents", () => {
  test("client IDs use a safe HTTPS document URL", () => {
    for (const value of [
      "http://assistant.example/client.json",
      "https://user:pass@assistant.example/client.json",
      "https://assistant.example:8443/client.json",
      "https://assistant.example/client.json#fragment",
      "not a URL",
    ]) {
      expect(parseClientId(value)).toBeNull();
    }

    const parsed = parseClientId("https://assistant.example/client.json");
    expect(parsed?.protocol).toBe("https:");
    expect(parsed?.hostname).toBe("assistant.example");
    expect(parsed?.pathname).toBe("/client.json");
  });

  test("metadata names exactly its document URL and a public client callback", () => {
    const url = new URL("https://assistant.example/client.json");
    const valid = parseClientDocument(url, metadata(url.href));
    expect(valid?.clientId).toBe(url.href);
    expect(valid?.host).toBe("assistant.example");
    expect(valid?.name).toBe("Assistant");
    expect(valid?.redirectUris).toStrictEqual([REDIRECT]);

    for (const invalid of [
      metadata("https://other.example/client.json"),
      metadata(url.href, { redirect_uris: [] }),
      metadata(url.href, { redirect_uris: ["", 3] }),
      metadata(url.href, { token_endpoint_auth_method: "client_secret_basic" }),
      metadata(url.href, {
        token_endpoint_auth_method: undefined,
        token_endpoint_auth_methods_supported: ["client_secret_post"],
      }),
    ]) {
      expect(parseClientDocument(url, invalid)).toBeNull();
    }

    const supportedMethods = parseClientDocument(
      url,
      metadata(url.href, {
        token_endpoint_auth_method: undefined,
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      }),
    );
    expect(supportedMethods?.clientId).toBe(url.href);
  });

  test("client documents cannot register unsafe or cleartext browser redirects", () => {
    const url = new URL("https://assistant.example/client.json");
    for (const redirect of [
      "javascript:void(0)",
      "data:text/html,example",
      "file:///tmp/callback",
      "relative/callback",
      "http://assistant.example/callback",
      "https://assistant.example/callback#fragment",
      "https://user@assistant.example/callback",
    ]) {
      expect(
        parseClientDocument(
          url,
          metadata(url.href, { redirect_uris: [redirect] }),
        ),
      ).toBeNull();
    }

    const loopback = parseClientDocument(
      url,
      metadata(url.href, {
        redirect_uris: ["http://localhost:49152/callback"],
      }),
    );
    expect(loopback?.redirectUris).toStrictEqual([
      "http://localhost:49152/callback",
    ]);

    const native = parseClientDocument(
      url,
      metadata(url.href, {
        redirect_uris: ["com.example.app:/oauth2redirect"],
      }),
    );
    expect(native?.redirectUris).toStrictEqual([
      "com.example.app:/oauth2redirect",
    ]);
  });

  test("display names remove controls, fit the cap, and fall back to the document host", () => {
    const url = new URL("https://assistant.example/client.json");
    const cleaned = parseClientDocument(
      url,
      metadata(url.href, { client_name: " \u0000My\n Assistant\t " }),
    );
    expect(cleaned?.name).toBe("My Assistant");

    const long = parseClientDocument(
      url,
      metadata(url.href, { client_name: "x".repeat(101) }),
    );
    expect((long?.name.length ?? 101) <= 100).toBe(true);

    const blank = parseClientDocument(
      url,
      metadata(url.href, { client_name: " \n\t " }),
    );
    expect(blank?.name).toBe("assistant.example");
  });
});

describe("client metadata redirect matching", () => {
  test("only loopback HTTP callbacks may vary their port", () => {
    for (const [registered, given, expected] of [
      [
        ["http://localhost:1234/callback"],
        "http://localhost:4567/callback",
        true,
      ],
      [
        ["http://127.0.0.1:1234/callback"],
        "http://127.0.0.1:4567/callback",
        true,
      ],
      [["http://[::1]:1234/callback"], "http://[::1]:4567/callback", true],
      [
        ["http://localhost:1234/callback"],
        "http://localhost:1234/callback",
        true,
      ],
      [
        ["https://localhost:1234/callback"],
        "https://localhost:4567/callback",
        false,
      ],
      [
        ["http://assistant.example:1234/callback"],
        "http://assistant.example:4567/callback",
        false,
      ],
      [
        ["http://localhost:1234/callback"],
        "http://localhost.evil.example:4567/callback",
        false,
      ],
      [
        ["http://localhost:1234/callback"],
        "http://localhost:4567/other",
        false,
      ],
      [
        ["http://localhost:1234/callback"],
        "https://localhost:4567/callback",
        false,
      ],
    ] as const) {
      expect(redirectMatches(registered, given)).toBe(expected);
    }
  });
});

describe("client metadata network boundary", () => {
  test("only public unicast addresses pass the address check", () => {
    for (const address of [
      "8.8.8.8",
      "1.1.1.1",
      "2001:4860:4860::8888",
      "2606:4700:4700::1111",
    ]) {
      expect(isPublicAddress(address)).toBe(true);
    }

    for (const address of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.1.1",
      "172.16.0.1",
      "192.0.2.1",
      "192.168.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fe80::1",
      "ff02::1",
      "2001:db8::1",
      "::ffff:10.0.0.1",
      "64:ff9b::a00:1",
      "64:ff9b:1::a00:1",
      "not an address",
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
  });

  test("a document fetch connects to one of the checked addresses with fixed caps", async () => {
    const clientId = uniqueClientId();
    const calls: {
      host: string;
      args: Parameters<ClientMetadataNet["get"]>[0];
    }[] = [];
    const net: ClientMetadataNet = {
      resolve: async (host) => {
        expect(host.startsWith("metadata-")).toBe(true);
        return ["8.8.8.8"];
      },
      get: async (args) => {
        calls.push({ host: args.url.hostname, args });
        return { status: 200, body: body(metadata(clientId)) };
      },
    };

    const result = await fetchClientMetadata(clientId, net);
    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]?.host).toBe(new URL(clientId).hostname);
    expect(calls[0]?.args.address).toBe("8.8.8.8");
    expect(calls[0]?.args.url.href).toBe(clientId);
    expect(calls[0]?.args.timeoutMs).toBe(5_000);
    expect(calls[0]?.args.maxBytes).toBe(5 * 1024);
  });

  test("the default HTTPS transport pins the checked address and keeps host SNI", async () => {
    const clientId = uniqueClientId();
    const url = new URL(clientId);
    let dnsCalls = 0;
    let requestCalls = 0;
    let responseStatus = 200;
    let lookupPresent = false;
    let pinned: unknown;
    const captured: { requestOptions?: Record<string, unknown> } = {};
    const dnsSpy = spyOn(dns, "lookup").mockImplementation((() => {
      dnsCalls += 1;
      return Promise.resolve([{ address: "8.8.8.8", family: 4 }]);
    }) as unknown as typeof dns.lookup);
    const httpsSpy = spyOn(https, "request").mockImplementation(((
      options: Record<string, unknown>,
      callback: (response: unknown) => void,
    ) => {
      requestCalls += 1;
      captured.requestOptions = options;
      const lookup = options.lookup as
        | ((
            host: string,
            options: { all: true },
            callback: (error: Error | null, addresses?: unknown) => void,
          ) => void)
        | undefined;
      lookupPresent = typeof lookup === "function";
      lookup?.(url.hostname, { all: true }, (error, addresses) => {
        if (!error) pinned = addresses;
      });

      const response = new EventEmitter() as EventEmitter & {
        statusCode: number;
        destroy: () => void;
      };
      response.statusCode = responseStatus;
      response.destroy = () => {};
      const request = new EventEmitter() as EventEmitter & {
        end: () => void;
        destroy: (error?: Error) => void;
      };
      request.end = () => {
        callback(response);
        queueMicrotask(() => {
          response.emit(
            "data",
            Buffer.from(JSON.stringify(metadata(clientId))),
          );
          response.emit("end");
          request.emit("close");
        });
      };
      request.destroy = (error) => {
        request.emit("close");
        if (error) request.emit("error", error);
      };
      return request;
    }) as typeof https.request);
    try {
      const result = await fetchClientMetadata(clientId);
      expect(result.ok).toBe(true);
      expect(dnsCalls).toBe(1);
      expect(lookupPresent).toBe(true);
      expect(pinned).toStrictEqual([{ address: "8.8.8.8", family: 4 }]);
      const requestOptions = captured.requestOptions;
      if (!requestOptions)
        throw new Error("the live HTTPS request did not reach its transport");
      expect(requestOptions.host).toBe(url.hostname);
      expect(requestOptions.servername).toBe(url.hostname);
      expect(requestOptions.port).toBe(443);
      expect(requestOptions.timeout).toBe(5_000);

      responseStatus = 302;
      const redirect = await fetchClientMetadata(uniqueClientId());
      expect(redirect.ok).toBe(false);
      expect(requestCalls).toBe(2);
      expect(dnsCalls).toBe(2);
    } finally {
      httpsSpy.mockRestore();
      dnsSpy.mockRestore();
    }
  });

  test("a mixed public and private DNS answer is refused before connecting", async () => {
    const clientId = uniqueClientId();
    let resolveCalls = 0;
    let getCalls = 0;
    const result = await fetchClientMetadata(clientId, {
      resolve: async () => {
        resolveCalls += 1;
        return ["8.8.8.8", "127.0.0.1"];
      },
      get: async () => {
        getCalls += 1;
        return { status: 200, body: body(metadata(clientId)) };
      },
    });

    expect(resolveCalls).toBe(1);
    expect(getCalls).toBe(0);
    expect(result).toStrictEqual({ ok: false, reason: "not_public" });
  });

  test("bad status and over-limit bodies fail without following redirects", async () => {
    const redirectId = uniqueClientId();
    let redirectGets = 0;
    const redirect = await fetchClientMetadata(redirectId, {
      resolve: async () => ["8.8.8.8"],
      get: async () => {
        redirectGets += 1;
        return { status: 302, body: new Uint8Array() };
      },
    });
    expect(redirect.ok).toBe(false);
    expect(redirectGets).toBe(1);

    const largeId = uniqueClientId();
    const large = await fetchClientMetadata(largeId, {
      resolve: async () => ["8.8.8.8"],
      get: async () => ({
        status: 200,
        body: new Uint8Array(5 * 1024 + 1),
      }),
    });
    expect(large).toStrictEqual({ ok: false, reason: "bad_document" });
  });

  test("successful metadata is cached briefly and the cache stays bounded", async () => {
    const clientId = uniqueClientId();
    let calls = 0;
    const net: ClientMetadataNet = {
      resolve: async () => ["8.8.8.8"],
      get: async ({ url }) => {
        calls += 1;
        return { status: 200, body: body(metadata(url.href)) };
      },
    };

    const clock = spyOn(Date, "now").mockReturnValue(10_000);
    try {
      expect((await fetchClientMetadata(clientId, net)).ok).toBe(true);
      clock.mockReturnValue(10_000 + 10 * 60_000 - 1);
      expect((await fetchClientMetadata(clientId, net)).ok).toBe(true);
      expect(calls).toBe(1);

      clock.mockReturnValue(10_000 + 10 * 60_000);
      expect((await fetchClientMetadata(clientId, net)).ok).toBe(true);
      expect(calls).toBe(2);
    } finally {
      clock.mockRestore();
    }

    calls = 0;
    const ids = Array.from({ length: 200 + 1 }, () => uniqueClientId());
    for (const id of ids) {
      const result = await fetchClientMetadata(id, {
        resolve: async () => ["8.8.8.8"],
        get: async ({ url }) => {
          calls += 1;
          return { status: 200, body: body(metadata(url.href)) };
        },
      });
      expect(result.ok).toBe(true);
    }
    expect(calls).toBe(200 + 1);

    const first = ids[0];
    if (!first) throw new Error("the client list was empty");
    const afterEviction = await fetchClientMetadata(first, {
      resolve: async () => ["8.8.8.8"],
      get: async ({ url }) => {
        calls += 1;
        return { status: 200, body: body(metadata(url.href)) };
      },
    });
    expect(afterEviction.ok).toBe(true);
    expect(calls).toBe(200 + 2);
  });

  test("timed-out DNS work holds two lookup slots until the resolver settles", async () => {
    jest.useFakeTimers();
    let active = 0;
    let peak = 0;
    let resolveCalls = 0;
    const signals: (AbortSignal | undefined)[] = [];
    const releases: (() => void)[] = [];
    const net: ClientMetadataNet = {
      resolve: (_host: string, signal?: AbortSignal) => {
        resolveCalls += 1;
        active += 1;
        peak = Math.max(peak, active);
        signals.push(signal);
        return new Promise<string[]>((resolve) => {
          let settled = false;
          releases.push(() => {
            if (settled) return;
            settled = true;
            active -= 1;
            resolve(["8.8.8.8"]);
          });
        });
      },
      get: async ({ url }) => ({
        status: 200,
        body: body(metadata(url.href)),
      }),
    };

    const first = Array.from({ length: 2 }, () =>
      fetchClientMetadata(uniqueClientId(), net),
    );
    let extra: Promise<unknown> | null = null;
    let afterRelease: ReturnType<typeof fetchClientMetadata> | null = null;
    try {
      expect(resolveCalls).toBe(2);
      expect(active).toBe(2);
      jest.advanceTimersByTime(5_000);
      const timedOut = await Promise.all(first);
      expect(
        timedOut.every(
          (result) => !result.ok && result.reason === "unreachable",
        ),
      ).toBe(true);
      expect(signals.every((signal) => signal?.aborted === true)).toBe(true);
      expect(active).toBe(2);

      extra = fetchClientMetadata(uniqueClientId(), net);
      expect(resolveCalls).toBe(2);
      expect(active).toBe(2);
      expect(peak).toBe(2);
      expect(await extra).toStrictEqual({
        ok: false,
        reason: "unreachable",
      });

      for (const release of releases) release();
      await Promise.resolve();
      expect(active).toBe(0);

      afterRelease = fetchClientMetadata(uniqueClientId(), net);
      expect(resolveCalls).toBe(3);
      releases[2]?.();
      expect((await afterRelease).ok).toBe(true);
    } finally {
      for (const release of releases) release();
      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
      const pending: Promise<unknown>[] = [...first];
      if (extra !== null) pending.push(extra);
      if (afterRelease !== null) pending.push(afterRelease);
      await Promise.allSettled(pending);
      jest.useRealTimers();
    }
  });

  test("all active metadata network work shares the global cap", async () => {
    let resolveCalls = 0;
    let getCalls = 0;
    let active = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const net: ClientMetadataNet = {
      resolve: async () => {
        resolveCalls += 1;
        return ["8.8.8.8"];
      },
      get: async ({ url }) => {
        getCalls += 1;
        active += 1;
        peak = Math.max(peak, active);
        return await new Promise((resolve) => {
          let settled = false;
          releases.push(() => {
            if (settled) return;
            settled = true;
            active -= 1;
            resolve({
              status: 200,
              body: body(metadata(url.href)),
            });
          });
        });
      },
    };

    const pending: ReturnType<typeof fetchClientMetadata>[] = [];
    let overLimit: ReturnType<typeof fetchClientMetadata> | null = null;
    let released = 0;
    async function releaseAll() {
      for (let turn = 0; turn < 20; turn += 1) {
        while (released < releases.length) {
          releases[released]?.();
          released += 1;
        }
        await Promise.resolve();
      }
    }

    try {
      for (let batch = 0; batch < 8; batch += 1) {
        const target = getCalls + 2;
        pending.push(fetchClientMetadata(uniqueClientId(), net));
        pending.push(fetchClientMetadata(uniqueClientId(), net));
        for (let turn = 0; turn < 20 && getCalls < target; turn += 1)
          await Promise.resolve();
        expect(getCalls).toBe(target);
      }

      expect(active).toBe(16);
      expect(peak).toBe(16);
      overLimit = fetchClientMetadata(uniqueClientId(), net);
      for (let turn = 0; turn < 20 && resolveCalls === 16; turn += 1)
        await Promise.resolve();
      expect(resolveCalls).toBe(16);
      expect(getCalls).toBe(16);
      expect(await overLimit).toStrictEqual({
        ok: false,
        reason: "unreachable",
      });

      await releaseAll();
      const results = await Promise.all(pending);
      expect(results.every((result) => result.ok)).toBe(true);
      expect(resolveCalls).toBe(16);
      expect(active).toBe(0);
    } finally {
      await releaseAll();
      const remaining = [...pending];
      if (overLimit !== null) remaining.push(overLimit);
      await Promise.allSettled(remaining);
    }
  });
});
