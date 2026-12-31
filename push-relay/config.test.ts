// The relay's config file and the key files that it names.
import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, loadConfig } from "./config.ts";
import { appleKeys, googleKeys } from "./test-stand-ins.ts";

const dir = mkdtempSync(join(tmpdir(), "push-relay-config-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
/** Writes a file and gives its path. */
const file = (text: string) => {
  const path = join(dir, `file-${++files}`);
  writeFileSync(path, text);
  return path;
};
const sealKey = (n: number, bytes = 32) =>
  Buffer.alloc(bytes, n).toString("base64");
const account = (change: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "service_account", ...googleKeys.account, ...change });

type Fields = Record<string, unknown>;
const good = (): Fields & { apple: Fields; google: Fields } => ({
  origin: "https://push.example.com",
  host: "127.0.0.1",
  port: 8080,
  clientIpHeader: "X-Forwarded-For",
  sealKeys: [file(sealKey(1)), file(`${sealKey(2)}\n`)],
  apple: {
    keyFile: file(appleKeys.pem),
    keyId: "APPLEKEY01",
    teamId: "TEAM000001",
    topic: "com.example.app",
  },
  google: { serviceAccountFile: file(account()) },
});
const load = (config: unknown) =>
  loadConfig(
    file(typeof config === "string" ? config : JSON.stringify(config)),
  );

it("reads the config and its key files", () => {
  const config = load(good());
  expect(config).toMatchObject({
    origin: "https://push.example.com",
    host: "127.0.0.1",
    port: 8080,
    clientIpHeader: "X-Forwarded-For",
    apple: {
      keyPem: appleKeys.pem,
      keyId: "APPLEKEY01",
      teamId: "TEAM000001",
      topic: "com.example.app",
    },
    google: { account: googleKeys.account },
  });
  expect(config.sealKeys.map((key) => [key.length, key[0], key[31]])).toEqual([
    [32, 1, 1],
    [32, 2, 2],
  ]);
  const { clientIpHeader: _, ...without } = good();
  expect(load(without).clientIpHeader).toBeUndefined();
});

describe("a fault stops the start, names the field and quotes no file", () => {
  const SECRET = "SECRETVALUE";
  const apple = (change: Fields) => {
    const config = good();
    return { ...config, apple: { ...config.apple, ...change } };
  };
  const google = (text: string) => ({
    ...good(),
    google: { serviceAccountFile: file(text) },
  });
  const missing = join(dir, "missing");

  it.each<[string, () => unknown, string]>([
    ["an unknown field", () => ({ ...good(), sealkeys: [] }), "sealkeys"],
    ["an unknown inner field", () => apple({ sandbox: true }), "sandbox"],
    ["no origin", () => ({ ...good(), origin: undefined }), "origin"],
    ["http", () => ({ ...good(), origin: "http://a.example" }), "origin"],
    ["a path", () => ({ ...good(), origin: "https://a.example/" }), "origin"],
    ["a port", () => ({ ...good(), origin: "https://a.example:1" }), "origin"],
    ["a text as port", () => ({ ...good(), port: "8080" }), "port"],
    [
      "a header with a space",
      () => ({ ...good(), clientIpHeader: "a b" }),
      "clientIpHeader",
    ],
    ["no sealing key", () => ({ ...good(), sealKeys: [] }), "sealKeys"],
    [
      "a sealing key with no file",
      () => ({ ...good(), sealKeys: [missing] }),
      "sealKeys",
    ],
    [
      "a short sealing key",
      () => ({ ...good(), sealKeys: [file(sealKey(1, 31))] }),
      "sealKeys",
    ],
    [
      "a sealing key that is not base64",
      () => ({ ...good(), sealKeys: [file(`${SECRET} !`)] }),
      "sealKeys",
    ],
    [
      "a sealing key twice",
      () => ({ ...good(), sealKeys: [file(sealKey(1)), file(sealKey(1))] }),
      "sealKeys",
    ],
    ["no topic", () => apple({ topic: undefined }), "topic"],
    ["an Apple key with no file", () => apple({ keyFile: missing }), "keyFile"],
    [
      "an Apple key that is no key",
      () => apple({ keyFile: file(SECRET) }),
      "keyFile",
    ],
    [
      "an Apple key of another kind",
      () => apple({ keyFile: file(googleKeys.account.private_key) }),
      "keyFile",
    ],
    ["no Google", () => ({ ...good(), google: undefined }), "google"],
    [
      "an account that is no JSON",
      () => google(`{"private_key": ${SECRET}}`),
      "serviceAccountFile",
    ],
    [
      "an account with no project",
      () => google(account({ project_id: undefined })),
      "serviceAccountFile",
    ],
    [
      "an account whose key is no key",
      () => google(account({ private_key: SECRET })),
      "serviceAccountFile",
    ],
  ])("%s", (_name, config, field) => {
    let caught: unknown;
    try {
      load(config());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const { message, cause } = caught as ConfigError;
    expect(message).toContain(field);
    expect(message).not.toContain(SECRET);
    expect(cause).toBeUndefined();
  });

  it("a config file that is no JSON, or is not there", () => {
    for (const path of [file(`{"origin": ${SECRET}}`), missing]) {
      let caught: unknown;
      try {
        loadConfig(path);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ConfigError);
      expect((caught as ConfigError).message).not.toBe("not implemented");
      expect(Bun.inspect(caught)).not.toContain(SECRET);
    }
  });
});
