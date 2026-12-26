import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertAuthorizedChallenge,
  runDnsHook,
} from "./cloudflare-dns-hook.ts";

describe("the DNS hook authorization gate", () => {
  test("permits only the one challenge name bound to the office", () => {
    assertAuthorizedChallenge(
      "_acme-challenge.office.example.",
      "_acme-challenge.office.example",
    );
    assertAuthorizedChallenge(
      "_ACME-CHALLENGE.OFFICE.EXAMPLE",
      "_acme-challenge.office.example",
    );
    for (const name of [
      "_acme-challenge.victim.example",
      "_acme-challenge.child.office.example",
      "office.example",
    ]) {
      expect(() =>
        assertAuthorizedChallenge(name, "_acme-challenge.office.example"),
      ).toThrow("not authorized");
    }
    expect(() =>
      assertAuthorizedChallenge("_acme-challenge.office.example", undefined),
    ).toThrow("not authorized");
  });

  test("a forged foreign challenge cannot reach the production write seam", async () => {
    let writes = 0;
    const intents = mkdtempSync(join(tmpdir(), "isomux-hook-"));
    const production = {
      NODE_ENV: "production",
      ISOMUX_CERT_TARGET: "production",
      ISOMUX_CERTIFICATE_LIVE: "1",
      ISOMUX_ACME_DIRECTORY: "https://acme-v02.api.letsencrypt.org/directory",
      ISOMUX_CF_API: "https://api.cloudflare.com/client/v4",
      ISOMUX_CF_ZONE_ID: "production-zone",
      ISOMUX_CF_PRODUCTION_ZONE_ID: "production-zone",
      ISOMUX_CF_TOKEN: "production-shaped-but-fake",
      ISOMUX_DNS_ALLOWED_FQDN: "_acme-challenge.office.example",
      ISOMUX_DNS_INTENTS_DIR: intents,
    };
    try {
      const failed = await runDnsHook(
        "present",
        "_acme-challenge.victim.example",
        "forged-challenge",
        production,
        async () => {
          writes++;
          return Response.json({ success: true, result: [] });
        },
      ).catch((reason: unknown) => reason);
      expect((failed as Error).message).toContain("not authorized");
      expect(writes).toBe(0);
    } finally {
      rmSync(intents, { recursive: true, force: true });
    }
  });

  // lego gives up on a challenge call after 30 s. A Cloudflare request with no
  // limit would still write its record after that.
  test("every Cloudflare request of the hook can be aborted", async () => {
    const intents = mkdtempSync(join(tmpdir(), "isomux-hook-"));
    const signals: [string, boolean][] = [];
    const env = {
      ISOMUX_CERT_TARGET: "test",
      ISOMUX_ACME_DIRECTORY: "http://127.0.0.1:14000/directory",
      ISOMUX_CF_API: "http://127.0.0.1:18080",
      ISOMUX_CF_ZONE_ID: "fake-zone",
      ISOMUX_CF_PRODUCTION_ZONE_ID: "production-zone",
      ISOMUX_CF_TOKEN: "fake",
      ISOMUX_DNS_ALLOWED_FQDN: "_acme-challenge.office.example",
      ISOMUX_DNS_INTENTS_DIR: intents,
    };
    const record = {
      id: "r1",
      name: "_acme-challenge.office.example",
      content: "v",
    };
    let set = false;
    try {
      for (const verb of ["present", "cleanup"] as const)
        await runDnsHook(verb, record.name, "v", env, async (_url, init) => {
          const method = init?.method ?? "GET";
          signals.push([method, init?.signal instanceof AbortSignal]);
          if (method === "POST") set = true;
          return Response.json({
            success: true,
            result: method === "GET" ? (set ? [record] : []) : record,
          });
        });
    } finally {
      rmSync(intents, { recursive: true, force: true });
    }
    expect(signals).toEqual([
      ["GET", true],
      ["POST", true],
      ["GET", true],
      ["DELETE", true],
    ]);
  });
});
