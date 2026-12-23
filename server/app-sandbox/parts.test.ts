// The small pure parts of the app sandbox: the server's own addresses, the
// texts for nft and ip, the disk floor, the secrets file and the spec. What the
// walls stop is sandbox.live.test.ts's to prove, against a real sandbox.

import { describe, expect, it } from "bun:test";
import { dirname } from "node:path";
import { renderSecretsEnv } from "../app-secrets.ts";
import { DISK_RULE, diskRefusal, type DiskStat } from "./disk.ts";
import {
  parseLocalAddresses,
  renderFilter,
  renderFilterAdd,
  renderRoutes,
  SANDBOX_DNS,
} from "./network.ts";
import { parseSecretsEnv } from "./secrets-env.ts";
import {
  parseSpec,
  readyFilePath,
  renderSpec,
  SANDBOX_PROGRAMS,
  type SandboxSpec,
} from "./spec.ts";

// Two tables, as the kernel prints them when policy rules split them. 203.0.113
// is a whole local range (`ip route add local ... dev lo`); 198.51.100.7 is a
// remote host route, which is not the server.
const FIB_TRIE = `Main:
  +-- 0.0.0.0/0 3 0 5
     |-- 0.0.0.0
        /0 universe UNICAST
     |-- 192.0.2.0
        /24 link UNICAST
     |-- 198.51.100.7
        /32 universe UNICAST
Local:
  +-- 0.0.0.0/0 3 0 5
     +-- 127.0.0.0/8 2 0 2
        +-- 127.0.0.0/31 1 0 0
           |-- 127.0.0.0
              /8 host LOCAL
           |-- 127.0.0.1
              /32 host LOCAL
        |-- 127.255.255.255
           /32 link BROADCAST
     |-- 172.17.0.1
        /32 host LOCAL
     |-- 192.0.2.15
        /32 host LOCAL
     |-- 192.0.2.255
        /32 link BROADCAST
     |-- 203.0.113.0
        /24 host LOCAL
`;

describe("app-sandbox: the server's own addresses", () => {
  // MUTANT: only "/32 host LOCAL" (the range is missing, so the app reaches
  // the server through it).
  it("reads each local address and local range, and nothing remote", () => {
    const own = parseLocalAddresses(FIB_TRIE);
    // Loopback is the sandbox's own there; whether it is listed is no matter.
    expect(own.filter((a) => !a.startsWith("127.")).sort()).toEqual([
      "172.17.0.1/32",
      "192.0.2.15/32",
      "203.0.113.0/24",
    ]);
  });

  it("lists an address once when two tables hold it", () => {
    const own = parseLocalAddresses(
      FIB_TRIE + FIB_TRIE.replace("Main:", "Id 200:"),
    );
    expect(own.filter((a) => a === "192.0.2.15/32")).toHaveLength(1);
  });

  // An empty answer would start the app with no address refused.
  it("throws when the text has no local address", () => {
    expect(() => parseLocalAddresses("")).toThrow();
    expect(() =>
      parseLocalAddresses(
        "Main:\n     |-- 0.0.0.0\n        /0 universe UNICAST\n",
      ),
    ).toThrow();
  });
});

describe("app-sandbox: the filter and the routes", () => {
  const OWN = ["192.0.2.15/32", "203.0.113.0/24"];
  // Private, shared, link-local, metadata and special ranges. Written here on
  // purpose, not imported: a range dropped from the code must fail.
  const REFUSED = [
    "10.0.0.0/8",
    "100.64.0.0/10",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.168.0.0/16",
    "198.18.0.0/15",
    "168.63.129.16",
  ];

  it("both walls hold every refused range and every own address", () => {
    for (const text of [renderFilter(OWN), renderRoutes(OWN)])
      for (const range of [...REFUSED, "192.0.2.15", "203.0.113.0/24"])
        expect(text).toContain(range);
  });

  it("the filter drops by default and names the resolver as the exception", () => {
    const filter = renderFilter(OWN);
    expect(filter).toMatch(/hook output[^\n]*policy drop/);
    expect(filter).toContain(SANDBOX_DNS);
  });

  it("adds only the new addresses to a running sandbox", () => {
    const text = renderFilterAdd(["192.0.2.99/32"]);
    expect(text).toContain("192.0.2.99");
    expect(text).not.toContain("192.0.2.15");
  });

  // Text for nft and ip goes in on a pipe: a value that is no address must
  // never become a line of its own there.
  it("refuses a value that is not an address", () => {
    const bad = ["192.0.2.1/32 }\nflush ruleset"];
    expect(() => renderFilter(bad)).toThrow();
    expect(() => renderFilterAdd(bad)).toThrow();
    expect(() => renderRoutes(bad)).toThrow();
  });
});

describe("app-sandbox: the disk floor", () => {
  const GIB = 1024 ** 3;
  const BLOCK = 4096;
  const disk = (
    totalGib: number,
    freeBytes: number,
    over: Partial<DiskStat> = {},
  ): DiskStat => ({
    bsize: BLOCK,
    blocks: (totalGib * GIB) / BLOCK,
    bavail: Math.floor(freeBytes / BLOCK),
    files: 1000,
    ffree: 1000,
    ...over,
  });

  // [disk size, floor], in GiB: under the lower bound, the share, over the
  // upper bound.
  for (const [total, floor] of [
    [20, 3],
    [100, 5],
    [2048, 10],
  ]) {
    it(`a ${total} GiB disk: refuses below ${floor} GiB free`, () => {
      expect(diskRefusal(disk(total, floor * GIB), DISK_RULE)).toBeNull();
      expect(
        diskRefusal(disk(total, floor * GIB - BLOCK), DISK_RULE),
      ).toBeString();
    });
  }

  it("refuses below 5% free inodes, with enough bytes free", () => {
    const at = (files: number, ffree: number) =>
      diskRefusal(disk(100, 50 * GIB, { files, ffree }), DISK_RULE);
    expect(at(1000, 50)).toBeNull();
    expect(at(1000, 49)).toBeString();
    // btrfs counts no inodes.
    expect(at(0, 0)).toBeNull();
  });
});

describe("app-sandbox: the secrets file", () => {
  it("reads back what the office writes, whatever the value", () => {
    const env = {
      PLAIN: "abc",
      EMPTY: "",
      SPACES: "  a b  ",
      QUOTES: `it's "quoted"`,
      SHELL: '$HOME `id` \\ \\\\ \\" $$ %h',
      HASH: "#not a comment",
      EQUALS: "a=b=c",
      UNICODE: "clé 鍵",
    };
    expect(parseSecretsEnv(renderSecretsEnv(env))).toEqual(env);
    expect(parseSecretsEnv("")).toEqual({});
  });

  it("drops a secret that takes the name of the app token", () => {
    expect(
      parseSecretsEnv(renderSecretsEnv({ ISOMUX_APP_TOKEN: "t", OTHER: "o" })),
    ).toEqual({ OTHER: "o" });
  });

  it("throws on a line of another form", () => {
    for (const line of [
      "NAME=bare",
      'NAME="open',
      'NAME="a"b"',
      'NAME="trailing\\"',
      "junk",
    ])
      expect(() => parseSecretsEnv(`GOOD="x"\n${line}\n`)).toThrow();
  });
});

describe("app-sandbox: the spec", () => {
  const spec: SandboxSpec = {
    name: "hello",
    port: 21000,
    cwd: `/home/u/a "b" $c 100% \\ é`,
    dataDir: "/home/u/.isomux/apps/data/hello",
    launcher: "/home/u/.isomux/apps/units/hello.sh",
    secretsFile: "/home/u/.isomux/secrets/apps/hello.env",
    readyFile: "/home/u/.isomux/apps/units/hello.ready",
    home: "/home/u",
    stateRoot: "/home/u/.isomux",
    bun: "/home/u/.bun/bin/bun",
    programs: Object.fromEntries(
      SANDBOX_PROGRAMS.map((name) => [name, `/usr/bin/${name}`]),
    ) as SandboxSpec["programs"],
    memoryMb: 512,
  };

  it("comes back as it was, on one line", () => {
    expect(renderSpec(spec)).not.toContain("\n");
    expect(parseSpec(renderSpec(spec))).toEqual(spec);
  });

  // The runner must not start with a wall that it was not told about.
  it("refuses a spec with any field missing, empty or of another type", () => {
    const full = JSON.parse(renderSpec(spec)) as Record<string, unknown>;
    const broken: string[] = ["", "null", "[]", "{}", "not json"];
    for (const field of Object.keys(full)) {
      const { [field]: value, ...rest } = full;
      broken.push(
        JSON.stringify(rest),
        JSON.stringify({ ...full, [field]: null }),
        JSON.stringify({
          ...full,
          [field]: typeof value === "number" ? "1" : 1,
        }),
      );
    }
    const programs = full.programs as Record<string, string>;
    for (const name of SANDBOX_PROGRAMS) {
      const { [name]: _gone, ...rest } = programs;
      broken.push(
        JSON.stringify({ ...full, programs: rest }),
        // A name the shell would look up in PATH.
        JSON.stringify({ ...full, programs: { ...programs, [name]: name } }),
      );
    }
    const accepted = broken.filter((text) => {
      try {
        parseSpec(text);
        return true;
      } catch {
        return false;
      }
    });
    expect(accepted).toEqual([]);
    expect(broken.length).toBeGreaterThan(40);
  });

  it("keeps the ready file beside the launcher, one per app", () => {
    const a = readyFilePath("/units/a.sh");
    expect(dirname(a)).toBe("/units");
    expect(new Set([a, readyFilePath("/units/b.sh"), "/units/a.sh"]).size).toBe(
      3,
    );
    // The token file's name (app-supervisor.ts).
    expect(a).not.toBe("/units/a.env");
  });
});
