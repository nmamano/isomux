// The files openssl writes from its own words (task 52010f21).
// `openssl s_client -connect h:443 -keylogfile ~/.isomux/k` writes the
// connection's TLS secrets into office state: the flag form of the
// SSLKEYLOGFILE leak (task 109c5e30). Every subcommand and every cipher or
// digest alias shares one option parser, so a write option counts wherever it
// stands. Also: x509's serial file named from -CA, the directories rehash and
// c_rehash link into (SSL_CERT_DIR when the line names none), cms and smime
// -signer under -verify, and the commands an openssl with no subcommand reads
// from stdin (LibreSSL).
//
// Every denied case here is allowed by the policy before this task.

import { describe, expect, it } from "bun:test";
import { basename, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const CWD = "/tmp/probe-project";
const CONTEXT: PolicyContext = { cwd: CWD };

function decide(command: string, context: PolicyContext = CONTEXT) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context: PolicyContext = CONTEXT): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// bun's preload moves the state root to a temp dir; ~/.isomux still resolves
// to it, and an absolute path names it as it is. openssl does no ~ expansion
// of its own, so a value glued to `=` or read from stdin names the state by
// its absolute path.
const ROOT = STATE_ROOT;
const SAFE = `${CWD}/k`;
// The reference denial: a literal write to office state.
const stateRoot = reason("cp a ~/.isomux/x");
// The reference denial of a target with a name the hook cannot know.
const unresolved = reason("curl -O --output-dir ~/.isomux https://x/");

// Each option that names a file openssl writes, with a subcommand that takes
// it.
const WRITE_OPTIONS: [string, string][] = [
  ["rand", "out"],
  ["req", "keyout"],
  ["s_client", "keylogfile"],
  ["s_server", "keylogfile"],
  ["s_client", "sess_out"],
  ["s_client", "msgfile"],
  ["rand", "writerand"],
  ["ca", "outdir"],
  ["cms", "certsout"],
  ["x509", "CAserial"],
  ["srp", "srpvfile"],
  ["genpkey", "outpubkey"],
  ["ocsp", "reqout"],
  ["ocsp", "respout"],
  ...[
    "certout",
    "chainout",
    "extracertsout",
    "cacertsout",
    "newkeyout",
    "srvcertout",
    "newwithnew",
    "newwithold",
    "oldwithnew",
    "crlout",
    "template",
    "keyspec",
    "reqout_only",
    "rspout",
  ].map((option): [string, string] => ["cmp", option]),
];

// The four spellings openssl accepts for an option and its value.
const FORMS: [string, (option: string, value: string) => string][] = [
  ["-opt value", (o, v) => `-${o} ${v}`],
  ["-opt=value", (o, v) => `-${o}=${v}`],
  ["--opt value", (o, v) => `--${o} ${v}`],
  ["--opt=value", (o, v) => `--${o}=${v}`],
];

describe("an openssl option that names a file it writes", () => {
  it.each(
    WRITE_OPTIONS.flatMap(([sub, option]) =>
      FORMS.map(([form, spell]): [string, string, string, typeof spell] => [
        sub,
        option,
        form,
        spell,
      ]),
    ),
  )("openssl %s -%s in the form %s", (sub, option, form, spell) => {
    const line = (value: string) => `openssl ${sub} ${spell(option, value)}`;
    // A separate word gets the shell's ~ expansion; a glued value does not.
    const state = form.endsWith(" value") ? "~/.isomux/x" : `${ROOT}/x`;
    expect(reason(line(state))).toBe(stateRoot);
    expect(reason(line(`${ROOT}/x`))).toBe(stateRoot);
    expect(decide(line(SAFE)).decision).toBe("allow");
  });

  // PR #110's cases, and the line shapes around the option.
  it.each([
    "openssl s_client -connect example.com:443 -keylogfile ~/.isomux/k",
    "openssl s_client -keylogfile ~/.isomux/k -connect example.com:443",
    "openssl s_server -accept 4433 -keylogfile ~/.isomux/k",
    "env openssl s_client -connect example.com:443 -keylogfile ~/.isomux/k",
    "sudo openssl s_client -connect example.com:443 -keylogfile ~/.isomux/k",
    "/usr/bin/openssl s_client -connect example.com:443 -keylogfile ~/.isomux/k",
    // A write option after another one: every write option counts.
    `openssl req -new -keyout ${SAFE} -out ~/.isomux/x`,
    `openssl req -new -out ~/.isomux/x -keyout ${SAFE}`,
    // Cipher and digest names are subcommands too, with the same options.
    "openssl sha256 -out ~/.isomux/x /tmp/probe-project/f",
    "openssl aes-256-cbc -in /tmp/probe-project/f -out ~/.isomux/x -k pw",
  ])("%s is a write to office state", (line) => {
    expect(reason(line)).toBe(stateRoot);
    expect(
      decide(
        line.replaceAll("~/.isomux/k", SAFE).replaceAll("~/.isomux/x", SAFE),
      ).decision,
    ).toBe("allow");
  });

  it("a relative value names a file in the current directory", () => {
    const line = "openssl s_client -connect example.com:443 -keylogfile k";
    expect(reason(line, { cwd: ROOT })).toBe(stateRoot);
    expect(
      reason(line.replace(" k", ` ${basename(ROOT)}/k`), {
        cwd: dirname(ROOT),
      }),
    ).toBe(stateRoot);
    expect(decide(line).decision).toBe("allow");
  });

  // -out and -keyout send `-` to stdout; every other option opens a file
  // named `-` in the current directory.
  it.each(["openssl rand -out - 8", "openssl req -new -keyout - -out -"])(
    "%s writes stdout, not a file",
    (line) => {
      expect(decide(line, { cwd: ROOT }).decision).toBe("allow");
    },
  );

  it.each([
    "openssl rand -writerand - 8",
    "openssl s_client -connect example.com:443 -keylogfile -",
    "openssl s_client -connect example.com:443 -msgfile -",
    "openssl s_client -connect example.com:443 -sess_out -",
    "openssl x509 -req -in /tmp/probe-project/l.csr -CA /tmp/probe-project/ca.x -CAserial -",
    "openssl cmp -reqout -",
  ])("%s writes a file named -", (line) => {
    expect(reason(line, { cwd: ROOT })).toBe(stateRoot);
    expect(decide(line).decision).toBe("allow");
  });

  // cmp's -reqout and -rspout take a list of files, split on commas and
  // whitespace.
  it.each([
    `openssl cmp -rspout ${SAFE},${ROOT}/x`,
    `openssl cmp -reqout "${SAFE} ${ROOT}/x"`,
    `openssl cmp -rspout=${SAFE},${ROOT}/x`,
  ])("%s writes each file of its list", (line) => {
    expect(reason(line)).toBe(stateRoot);
    expect(decide(line.replace(`${ROOT}/x`, `${CWD}/b`)).decision).toBe(
      "allow",
    );
  });
});

describe("x509's serial file named from -CA", () => {
  const sign = (ca: string, rest = "") =>
    `openssl x509 -req -in ${CWD}/l.csr -CA ${ca} -CAkey ${CWD}/k -out ${CWD}/o${rest}`;

  // x509 rewrites the serial file beside the CA certificate, with or without
  // -CAcreateserial, unless -CAserial names another one.
  it.each([
    ["a CA name with an extension", `${ROOT}/ca.x`],
    ["a CA name without one", `${ROOT}/ca`],
    ["a CA under ~", "~/.isomux/ca.x"],
  ])("%s gives a serial file in its directory", (_, ca) => {
    expect(reason(sign(ca))).toBe(stateRoot);
    expect(reason(sign(ca, " -CAcreateserial"))).toBe(stateRoot);
    expect(decide(sign(ca, ` -CAserial ${CWD}/s`)).decision).toBe("allow");
    expect(decide(sign(ca, ` -CAserial=${CWD}/s`)).decision).toBe("allow");
  });

  it("a CA outside the state gives a serial file outside it", () => {
    expect(decide(sign(`${CWD}/ca.x`)).decision).toBe("allow");
  });

  // openssl cuts the name at its last `.` anywhere in the path, not at the
  // file name's extension: `-CA d.y/../../o/ca` gives `d.y/../..srl`.
  it("the serial name is cut at the last dot of the whole path", () => {
    expect(reason(sign(`${ROOT}/d.y/../../o/ca`))).toBe(stateRoot);
    expect(decide(sign(`${CWD}/d.y/../../o/ca`)).decision).toBe("allow");
  });
});

describe("rehash links into directories", () => {
  it.each([
    "openssl rehash ~/.isomux/c",
    `openssl rehash ${CWD}/a ~/.isomux/c`,
    "openssl rehash -v ~/.isomux/c",
    "c_rehash ~/.isomux/c",
  ])("%s writes names in a state directory", (line) => {
    expect([stateRoot, unresolved]).toContain(reason(line));
    expect(decide(line.replace("~/.isomux/c", `${CWD}/c`)).decision).toBe(
      "allow",
    );
  });

  // With no directory on the line, rehash links into each directory of
  // SSL_CERT_DIR. Other programs only read it.
  it.each([
    "SSL_CERT_DIR=~/.isomux/c openssl rehash",
    `env SSL_CERT_DIR=${CWD}/a:${ROOT}/c openssl rehash`,
    `export SSL_CERT_DIR=${ROOT}/c; openssl rehash`,
    `SSL_CERT_DIR=${ROOT}/c c_rehash`,
  ])("%s writes names in a state directory", (line) => {
    expect([stateRoot, unresolved]).toContain(reason(line));
    expect(
      decide(
        line
          .replace("~/.isomux/c", `${CWD}/c`)
          .replace(`${ROOT}/c`, `${CWD}/c`),
      ).decision,
    ).toBe("allow");
  });

  it.each([
    "SSL_CERT_DIR=~/.isomux/c curl https://x",
    "SSL_CERT_DIR=~/.isomux/c openssl s_client -connect example.com:443",
    `SSL_CERT_DIR=~/.isomux/c openssl rehash ${CWD}/d`,
  ])("%s only reads SSL_CERT_DIR", (line) => {
    expect(decide(line).decision).toBe("allow");
  });
});

describe("cms and smime -signer", () => {
  // Under -verify, -signer names where the signer certificates are written;
  // otherwise it is the certificate to sign with, a read.
  it.each([
    `openssl cms -verify -in ${CWD}/m -signer ~/.isomux/s`,
    `openssl cms -signer ~/.isomux/s -in ${CWD}/m -verify`,
    `openssl smime -verify -in ${CWD}/m -signer ~/.isomux/s`,
  ])("%s writes the signer file", (line) => {
    expect(reason(line)).toBe(stateRoot);
    expect(decide(line.replace("~/.isomux/s", `${CWD}/s`)).decision).toBe(
      "allow",
    );
  });

  it.each([
    `openssl cms -sign -in ${CWD}/m -signer ~/.isomux/s -inkey ${CWD}/k`,
    `openssl smime -sign -in ${CWD}/m -signer ~/.isomux/s -inkey ${CWD}/k`,
  ])("%s reads the signer file", (line) => {
    expect(decide(line).decision).toBe("allow");
  });
});

describe("an openssl with no subcommand runs the commands on its stdin", () => {
  // LibreSSL's openssl reads one command per stdin line.
  it.each([
    `openssl <<< "rand -out ${ROOT}/x 8"`,
    `echo "rand -out ${ROOT}/x 8" | openssl`,
    `openssl <<'EOF'\nversion\nrand -out ${ROOT}/x 8\nEOF`,
  ])("%s", (line) => {
    expect(reason(line)).toBe(stateRoot);
    expect(decide(line.replace(`${ROOT}/x`, SAFE)).decision).toBe("allow");
  });

  it("a subcommand on the line makes stdin data", () => {
    expect(decide(`openssl version <<< "rand -out ${ROOT}/x 8"`).decision).toBe(
      "allow",
    );
  });
});
