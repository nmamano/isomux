// The relay's config file. README.md describes it.
import { createPrivateKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { GoogleAccount } from "./google.ts";

export type Config = {
  /** https, host name only: phones and offices keep it for good. */
  origin: string;
  host: string;
  port: number;
  /** The header with the client's IP address, when a proxy stands in front. */
  clientIpHeader?: string;
  /** 32 bytes each. The first one seals, all of them open. */
  sealKeys: Uint8Array[];
  apple: { keyPem: string; keyId: string; teamId: string; topic: string };
  google: { account: GoogleAccount };
};

/** Names the field at fault, never what a file holds. */
export class ConfigError extends Error {}

type Fields = Record<string, unknown>;

// The parser's own error quotes the text, so no message or cause of another
// error goes into a ConfigError.
function parse(text: string, field: string): Fields {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError(`${field}: not JSON`);
  }
  return object(value, field);
}

function object(value: unknown, field: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ConfigError(`${field}: must be an object`);
  return value as Fields;
}

function onlyKnown(fields: Fields, known: string[], where: string): void {
  for (const name of Object.keys(fields))
    if (!known.includes(name))
      throw new ConfigError(`${where}: unknown field ${JSON.stringify(name)}`);
}

function text(fields: Fields, name: string, where = ""): string {
  const value = fields[name];
  if (typeof value !== "string" || value === "")
    throw new ConfigError(`${where}${name}: must be a text`);
  return value;
}

function read(path: string, field: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new ConfigError(`${field}: cannot read the file`);
  }
}

function privateKey(pem: string, field: string): KeyObject {
  try {
    return createPrivateKey(pem);
  } catch {
    throw new ConfigError(`${field}: no private key in it`);
  }
}

function sealKeys(value: unknown, folder: string): Uint8Array[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new ConfigError("sealKeys: must be a list with at least one file");
  const seen = new Set<string>();
  return value.map((path: unknown, index) => {
    const field = `sealKeys[${index}]`;
    if (typeof path !== "string")
      throw new ConfigError(`${field}: must be a text`);
    const written = read(resolve(folder, path), field).trim();
    const key = Buffer.from(written, "base64");
    // Buffer skips what is not base64, so compare with its own spelling.
    if (key.length !== 32 || key.toString("base64") !== written)
      throw new ConfigError(`${field}: must hold 32 bytes as base64`);
    if (seen.has(written))
      throw new ConfigError(`${field}: the same key as another one`);
    seen.add(written);
    return new Uint8Array(key);
  });
}

function origin(fields: Fields): string {
  const value = text(fields, "origin");
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== "https:" || url.origin !== value || url.port !== "")
    throw new ConfigError("origin: must be https:// and a host name, no more");
  return value;
}

/** Reads the config and the key files that it names. Throws ConfigError. */
export function loadConfig(path: string): Config {
  const folder = dirname(resolve(path));
  const all = parse(read(path, "config"), "config");
  onlyKnown(
    all,
    ["origin", "host", "port", "clientIpHeader", "sealKeys", "apple", "google"],
    "config",
  );
  const { port, clientIpHeader } = all;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535
  )
    throw new ConfigError("port: must be a whole number from 0 to 65535");
  if (
    clientIpHeader !== undefined &&
    (typeof clientIpHeader !== "string" ||
      !/^[A-Za-z0-9-]+$/.test(clientIpHeader))
  )
    throw new ConfigError("clientIpHeader: must be the name of a header");

  const apple = object(all.apple, "apple");
  onlyKnown(apple, ["keyFile", "keyId", "teamId", "topic"], "apple");
  const keyPem = read(
    resolve(folder, text(apple, "keyFile", "apple.")),
    "apple.keyFile",
  );
  const appleKey = privateKey(keyPem, "apple.keyFile");
  if (appleKey.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw new ConfigError("apple.keyFile: must be a P-256 key");

  const google = object(all.google, "google");
  onlyKnown(google, ["serviceAccountFile"], "google");
  const field = "google.serviceAccountFile";
  // Google's file has more fields than the relay needs.
  const account = parse(
    read(resolve(folder, text(google, "serviceAccountFile", "google.")), field),
    field,
  );
  const pem = text(account, "private_key", `${field}: `);
  if (privateKey(pem, `${field}: private_key`).asymmetricKeyType !== "rsa")
    throw new ConfigError(`${field}: private_key: must be an RSA key`);

  return {
    origin: origin(all),
    host: text(all, "host"),
    port,
    ...(clientIpHeader === undefined ? {} : { clientIpHeader }),
    sealKeys: sealKeys(all.sealKeys, folder),
    apple: {
      keyPem,
      keyId: text(apple, "keyId", "apple."),
      teamId: text(apple, "teamId", "apple."),
      topic: text(apple, "topic", "apple."),
    },
    google: {
      account: {
        project_id: text(account, "project_id", `${field}: `),
        client_email: text(account, "client_email", `${field}: `),
        private_key: pem,
        private_key_id: text(account, "private_key_id", `${field}: `),
        token_uri: text(account, "token_uri", `${field}: `),
      },
    },
  };
}
