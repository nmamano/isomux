// The model catalog of a Codex below Standard (task 3a33f602): what it says
// about each model, the file the office server keeps, and what an isolated
// member's Codex gets. The live proof that Codex then offers no script tool
// and fetches no other list is server/backends/codex-access.live.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import { CODEX_BELOW_STANDARD_MODELS } from "../../../shared/agent-access.ts";
import { localAgentHost, type AgentHost } from "../../agent-host.ts";
import {
  BUILT_IN_MODELS,
  builtInList,
  OFFICE_CATALOG_PATH,
} from "../../test-support/codex-catalog.ts";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import {
  codexBelowStandardCatalog,
  codexCatalogArtifact,
  codexModelCatalogPath,
  ensureCodexModelCatalog,
  setCodexCatalogDeps,
} from "./below-standard-catalog.ts";
import { _test as hookInstall } from "./safety-hook-install.ts";

const PROVEN = [
  "gpt-5.5",
  "gpt-6-luna",
  "gpt-5.6-luna",
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
];
const DIRECT = {
  tool_mode: "direct",
  experimental_supported_tools: [],
  use_responses_lite: false,
};
// The catalog of BUILT_IN_MODELS, by slug.
const WANTED = Object.fromEntries(
  BUILT_IN_MODELS.filter((m) => PROVEN.includes(m.slug)).map((m) => [
    m.slug,
    { ...m, ...DIRECT },
  ]),
);
const bySlug = (catalog: { models: Record<string, unknown>[] }) => {
  expect(catalog.models).toHaveLength(PROVEN.length);
  return Object.fromEntries(catalog.models.map((m) => [String(m.slug), m]));
};
const fileCatalog = (path = OFFICE_CATALOG_PATH) =>
  bySlug(JSON.parse(readFileSync(path, "utf8")));

describe("codexBelowStandardCatalog", () => {
  it("keeps the proven models alone, sends the tools of each one directly, and leaves the rest of its entry", () => {
    expect(CODEX_BELOW_STANDARD_MODELS).toEqual(PROVEN);
    // gpt-5.5 too: its entry names no tool_mode, and Codex's default for that
    // is not pinned here.
    expect(
      bySlug(codexBelowStandardCatalog(JSON.parse(builtInList()))),
    ).toEqual(WANTED);
  });

  const without = (slug: string) => ({
    models: BUILT_IN_MODELS.filter((m) => m.slug !== slug),
  });
  const unreadable: [string, unknown][] = [
    ["null", null],
    ["a list", BUILT_IN_MODELS],
    ["no models", {}],
    ["models that are no list", { models: { "gpt-5.5": {} } }],
    ["an entry that is no object", { models: [...BUILT_IN_MODELS, null] }],
    ...PROVEN.map((slug): [string, unknown] => [`no ${slug}`, without(slug)]),
  ];
  for (const [label, builtIn] of unreadable)
    it(`throws on ${label}`, () => {
      // The condition: the full list passes.
      codexBelowStandardCatalog({ models: BUILT_IN_MODELS });
      expect(() => codexBelowStandardCatalog(builtIn)).toThrow();
    });
});

describe("the office's catalog file", () => {
  let reads = 0;
  let writer = false;
  // How the next reads answer; the last one repeats.
  let answers: (() => Promise<string>)[] = [];
  beforeEach(() => {
    writer = hookInstall.isHookWriter();
    hookInstall.setHookWriter(true);
    rmSync(OFFICE_CATALOG_PATH, { force: true });
    reads = 0;
    answers = [async () => builtInList()];
    setCodexCatalogDeps({
      readBuiltIn: () => {
        const answer = answers[Math.min(reads, answers.length - 1)]!;
        reads++;
        return answer();
      },
    });
  });
  afterEach(() => {
    hookInstall.setHookWriter(writer);
    setCodexCatalogDeps(null);
    rmSync(OFFICE_CATALOG_PATH, { force: true });
  });

  it("is beside the safety hook, whole at once, and no other user can write it", async () => {
    expect(codexModelCatalogPath(localAgentHost)).toBe(OFFICE_CATALOG_PATH);
    await ensureCodexModelCatalog(localAgentHost);
    expect(fileCatalog()).toEqual(WANTED);
    expect(statSync(OFFICE_CATALOG_PATH).mode & 0o022).toBe(0);
    // No part file stays.
    expect(
      readdirSync(dirname(OFFICE_CATALOG_PATH)).filter((name) =>
        name.includes(basename(OFFICE_CATALOG_PATH)),
      ),
    ).toEqual([basename(OFFICE_CATALOG_PATH)]);
  });

  it("starts at once share one read, and a changed or removed file is written again without another", async () => {
    await Promise.all(
      [1, 2, 3].map(() => ensureCodexModelCatalog(localAgentHost)),
    );
    expect(fileCatalog()).toEqual(WANTED);
    // Codex reads the file at each thread start: the built-in list here would
    // give the script tool back.
    writeFileSync(OFFICE_CATALOG_PATH, builtInList());
    await ensureCodexModelCatalog(localAgentHost);
    expect(fileCatalog()).toEqual(WANTED);
    rmSync(OFFICE_CATALOG_PATH);
    await ensureCodexModelCatalog(localAgentHost);
    expect(fileCatalog()).toEqual(WANTED);
    expect(reads).toBe(1);
  });

  it("rejects and writes nothing when the list cannot be read or used, and the next start reads again", async () => {
    answers = [
      async () => {
        throw new Error("codex did not run");
      },
      async () => "not json",
      async () => JSON.stringify({ models: [BUILT_IN_MODELS[0]] }),
      async () => builtInList(),
    ];
    for (let i = 0; i < 3; i++) {
      await expectRejection(ensureCodexModelCatalog(localAgentHost), /./);
      expect({ i, exists: existsSync(OFFICE_CATALOG_PATH) }).toEqual({
        i,
        exists: false,
      });
    }
    await ensureCodexModelCatalog(localAgentHost);
    expect(fileCatalog()).toEqual(WANTED);
    expect(reads).toBe(4);
  });

  // As the safety hook: a script run from another checkout must not install
  // that checkout's catalog for the whole office.
  it("a process that is not the office server uses a right file, and rejects a missing or changed one without writing it", async () => {
    await ensureCodexModelCatalog(localAgentHost);
    hookInstall.setHookWriter(false);
    await ensureCodexModelCatalog(localAgentHost);
    writeFileSync(OFFICE_CATALOG_PATH, "changed");
    await expectRejection(ensureCodexModelCatalog(localAgentHost), /./);
    expect(readFileSync(OFFICE_CATALOG_PATH, "utf8")).toBe("changed");
    rmSync(OFFICE_CATALOG_PATH);
    await expectRejection(ensureCodexModelCatalog(localAgentHost), /./);
    expect(existsSync(OFFICE_CATALOG_PATH)).toBe(false);
  });

  // The pinned Codex itself: its list has the shape the catalog reads and
  // every proven model.
  it("comes from the pinned Codex's own list", async () => {
    setCodexCatalogDeps(null);
    await ensureCodexModelCatalog(localAgentHost);
    const models = Object.values(fileCatalog());
    expect(models.map((m) => m.slug as string).sort()).toEqual(
      [...PROVEN].sort(),
    );
    for (const model of models) {
      expect(model).toMatchObject(DIRECT);
      // A whole entry, not only the fields set here.
      expect(String(model.base_instructions).length).toBeGreaterThan(100);
    }
  }, 30_000);
});

// An isolated member's Codex takes the file of their runtime in the share,
// which the office installs: a wrong one gets one reinstall.
describe("an isolated member's catalog", () => {
  const host = {
    ...localAgentHost,
    kind: "runner",
    member: "alice-id",
  } as AgentHost;
  let dir: string;
  let file: string;
  let good: string;
  let writer = false;
  let reinstalls: string[] = [];
  let onReinstall: () => void = () => {};
  let share: string | null = null;
  const put = (text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  beforeEach(async () => {
    writer = hookInstall.isHookWriter();
    hookInstall.setHookWriter(true);
    dir = mkdtempSync(join(tmpdir(), "member-catalog-"));
    share = dir;
    // Written out: where a member's Codex reads it is part of the test.
    file = join(dir, "runtime", "current", "bin", "isomux-codex-models.json");
    reinstalls = [];
    onReinstall = () => {};
    setCodexCatalogDeps({
      readBuiltIn: async () => builtInList(),
      shareOf: (userId) => (userId === "alice-id" ? share : null),
      reinstall: async (userId) => {
        reinstalls.push(userId);
        onReinstall();
      },
    });
    const artifact = await codexCatalogArtifact();
    good = readFileSync(artifact.path, "utf8");
    // What the runtime carries is what its hash says.
    expect(createHash("sha256").update(good).digest("hex")).toBe(
      artifact.sha256,
    );
    expect(fileCatalog(artifact.path)).toEqual(WANTED);
  });
  afterEach(() => {
    hookInstall.setHookWriter(writer);
    setCodexCatalogDeps(null);
    rmSync(dir, { recursive: true, force: true });
    rmSync(OFFICE_CATALOG_PATH, { force: true });
  });

  it("is the one of their runtime, and a right file needs no reinstall", async () => {
    expect(codexModelCatalogPath(host)).toBe(file);
    put(good);
    await ensureCodexModelCatalog(host);
    expect(reinstalls).toEqual([]);
  });

  for (const [label, before] of [
    ["missing", null],
    ["changed", "changed"],
  ] as const) {
    it(`a ${label} file gets one reinstall, and a start when that brings the right one`, async () => {
      if (before !== null) put(before);
      onReinstall = () => put(good);
      await ensureCodexModelCatalog(host);
      expect(reinstalls).toEqual(["alice-id"]);
    });

    it(`rejects when the file is still ${label} after the reinstall`, async () => {
      if (before !== null) put(before);
      await expectRejection(ensureCodexModelCatalog(host), /./);
      expect(reinstalls).toEqual(["alice-id"]);
      // Only the runtime install writes in a share.
      expect(existsSync(file) ? readFileSync(file, "utf8") : null).toBe(before);
    });
  }

  it("rejects when the reinstall fails, and when the member has no share", async () => {
    onReinstall = () => {
      throw new Error("share not writable");
    };
    await expectRejection(ensureCodexModelCatalog(host), /./);
    expect(reinstalls).toEqual(["alice-id"]);
    share = null;
    await expectRejection(ensureCodexModelCatalog(host), /./);
  });
});
