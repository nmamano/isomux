// Unit tests for the client-side REST helper (Phase 3 transport slice 1). Pins
// the reusable harness the whole client cutover rides on: request shaping,
// envelope/204 handling, ApiError, and demo-shim routing. The network is mocked
// (globalThis.fetch); the demo shim is exercised without any demo-server import.

import { describe, it, expect, afterEach } from "bun:test";
import { apiFetch, ApiError, NoConnectionError, setApiShim } from "./api.ts";
import { LOCKED_HEADER } from "../shared/errors.ts";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  setApiShim(null);
});

function mockFetch(
  res: Response,
  capture?: (input: unknown, init?: RequestInit) => void,
): void {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    capture?.(input, init);
    return res;
  }) as typeof fetch;
}

describe("apiFetch", () => {
  it("sends a JSON body + same-origin credentials on a mutation and parses the response", async () => {
    let seenPath: unknown;
    let seenInit: RequestInit | undefined;
    mockFetch(
      new Response(JSON.stringify({ ok: true, keyCount: 3 }), { status: 200 }),
      (p, i) => {
        seenPath = p;
        seenInit = i;
      },
    );
    const r = await apiFetch<{ ok: boolean; keyCount: number }>(
      "POST",
      "/api/validate/env",
      { scope: "office" },
    );
    expect(r).toEqual({ ok: true, keyCount: 3 });
    expect(seenPath).toBe("/api/validate/env");
    expect(seenInit?.method).toBe("POST");
    expect(seenInit?.credentials).toBe("same-origin");
    expect((seenInit?.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    expect(seenInit?.body).toBe(JSON.stringify({ scope: "office" }));
  });

  it("omits body + Content-Type on a bodyless call", async () => {
    let seenInit: RequestInit | undefined;
    mockFetch(new Response(JSON.stringify([]), { status: 200 }), (_p, i) => {
      seenInit = i;
    });
    await apiFetch("GET", "/api/tasks");
    expect(seenInit?.method).toBe("GET");
    expect(seenInit?.body).toBeUndefined();
    expect(seenInit?.headers).toBeUndefined();
  });

  it("returns undefined for a 204 no-content response", async () => {
    mockFetch(new Response(null, { status: 204 }));
    const r = await apiFetch("DELETE", "/api/tasks/abc");
    expect(r).toBeUndefined();
  });

  it("throws ApiError carrying the server error envelope on a non-2xx response", async () => {
    mockFetch(
      new Response(
        JSON.stringify({ error: { code: "forbidden", message: "nope" } }),
        { status: 403 },
      ),
    );
    let err: unknown;
    try {
      await apiFetch("POST", "/api/validate/env", {});
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 403,
      code: "forbidden",
      message: "nope",
    });
  });

  it("falls back to a synthetic code when the error body is not an envelope", async () => {
    mockFetch(new Response("boom", { status: 500 }));
    let err: unknown;
    try {
      await apiFetch("POST", "/api/x", {});
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(500);
    expect((err as ApiError).code).toBe("http_500");
  });

  it("routes to the demo shim instead of the network when one is set", async () => {
    let networkHit = false;
    globalThis.fetch = (() => {
      networkHit = true;
      throw new Error("network should not be hit in demo mode");
    }) as unknown as typeof fetch;
    setApiShim(async (method, path, body) => ({ method, path, body }));
    const r = await apiFetch("POST", "/api/validate/cwd", { cwd: "/x" });
    expect(r).toEqual({
      method: "POST",
      path: "/api/validate/cwd",
      body: { cwd: "/x" },
    });
    expect(networkHit).toBe(false);
  });

  it("throws on a path not under /api/ (dev guard) before touching network or shim", async () => {
    let networkHit = false;
    globalThis.fetch = (() => {
      networkHit = true;
      throw new Error("network should not be hit for a bad path");
    }) as unknown as typeof fetch;
    let shimHit = false;
    setApiShim(async () => {
      shimHit = true;
      return undefined;
    });
    let err: unknown;
    try {
      await apiFetch("GET", "/validate/cwd");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("/api/");
    // The guard runs first: neither the network nor the demo shim is reached.
    expect(networkHit).toBe(false);
    expect(shimHit).toBe(false);
  });

  // --- Phase 3d slice 8b harness extensions ---------------------------------
  it("sends opts.headers on the request (the editor's connection header)", async () => {
    let seenInit: RequestInit | undefined;
    mockFetch(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
      (_p, i) => {
        seenInit = i;
      },
    );
    await apiFetch("GET", "/api/agents/a/file", undefined, {
      headers: { "X-Isomux-Connection-Id": "conn-1" },
    });
    expect(
      (seenInit?.headers as Record<string, string>)["X-Isomux-Connection-Id"],
    ).toBe("conn-1");
  });

  it("ApiError.detail carries the full error envelope (extra fields past code/message)", async () => {
    mockFetch(
      new Response(
        JSON.stringify({
          error: { code: "stale", message: "changed", currentMtime: 42 },
        }),
        { status: 409 },
      ),
    );
    let err: unknown;
    try {
      await apiFetch("PUT", "/api/agents/a/file", {});
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("stale");
    expect((err as ApiError).detail?.currentMtime).toBe(42);
  });
  // Task c7fadbcf: no answer from the office is one known error, whatever the
  // browser throws for it. An answer of the office, a locked one too, is an
  // ApiError.
  it("turns a request with no answer into NoConnectionError, with the browser's error as its cause", async () => {
    const loadFailed = new TypeError("Load failed");
    globalThis.fetch = (async () => {
      throw loadFailed;
    }) as unknown as typeof fetch;
    const noReply = await apiFetch("POST", "/api/x", {}).catch(
      (e: unknown) => e,
    );
    expect(noReply).toBeInstanceOf(NoConnectionError);
    expect(noReply).not.toBeInstanceOf(ApiError);
    expect((noReply as Error).cause).toBe(loadFailed);

    // The headers came, the body did not: the outcome is as unknown.
    for (const status of [200, 409]) {
      const lostBody = new Response("{}", { status });
      lostBody.text = async () => {
        throw loadFailed;
      };
      mockFetch(lostBody);
      const lost = await apiFetch("POST", "/api/x", {}).catch(
        (e: unknown) => e,
      );
      expect([status, lost instanceof NoConnectionError]).toEqual([
        status,
        true,
      ]);
    }
  });

  it("passes the caller's own abort through as it is", async () => {
    const aborted = new DOMException("stopped", "AbortError");
    globalThis.fetch = (async () => {
      throw aborted;
    }) as unknown as typeof fetch;
    expect(await apiFetch("GET", "/api/x").catch((e: unknown) => e)).toBe(
      aborted,
    );
  });

  it("tells a proxy's answer for a stopped office from an answer of the office", async () => {
    const thrown = async (
      status: number,
      body: string,
      headers: Record<string, string> = {},
    ) => {
      mockFetch(new Response(body, { status, headers }));
      const e = await apiFetch("GET", "/api/x").catch((e: unknown) => e);
      if (e instanceof NoConnectionError) return "no connection";
      if (e instanceof ApiError)
        return { status: e.status, code: e.code, locked: e.locked };
      return e;
    };
    const page = "<!doctype html><p>gateway</p>";
    const envelope = JSON.stringify({
      error: { code: "upstream_failed", message: "The app gave no answer." },
    });
    for (const status of [502, 503, 504]) {
      expect(await thrown(status, page)).toBe("no connection");
      expect(await thrown(status, "")).toBe("no connection");
      expect(await thrown(status, envelope)).toEqual({
        status,
        code: "upstream_failed",
        locked: false,
      });
    }
    // A locked or moving office answers /api with a page too: the move page
    // reads it (OfficeMovePane).
    expect(await thrown(503, page, { [LOCKED_HEADER]: "1" })).toMatchObject({
      status: 503,
      locked: true,
    });
  });
});
