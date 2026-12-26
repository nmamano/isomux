// The member file move on enable (server/member-move.ts, office side, and
// server/member-move-receive.ts, the runner side run in process here;
// internal-docs/member-os-user-design.md 2.2; slice 1c-ii-a of task
// b94dfd25). The plan is made from the office's paths before the member is
// isolated, and staged after, as go-on does. The properties: a link, a hard
// link, a linked folder, a FIFO, an oversize file or a file swapped after
// the walk never carries content across, and each skip names its path; the
// total cap stops the move before the runner gets a byte; a Claude session
// is taken by exact id from the pinned root first, with its <id>/ folder,
// and its new pin is where it lands; a session in the personal home moves
// with that tree; a Codex rollout lands at the same path in the member's
// Codex home, and one whose dest is outside the member's home is skipped;
// the office copies of what moved are deleted, and nothing that did not move
// is deleted; a connect while an office copy is left names it. Task 0410d3d9:
// the office's own second names of a conversation (engine-sessions) do not
// stop its move, any other name does; what stayed is in `left`.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as nodeFs from "node:fs";
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, join, relative, resolve } from "path";
import { OFFICE_APP_DATA_ROOT } from "../member-app-move.ts";
import type { MoveOutResult } from "../member-move-out.ts";
import type { AgentHost } from "../agent-host.ts";
import {
  agentStoreDir,
  keepSessionFiles,
  sessionStoreDir,
  type StoreFs,
} from "../engine-session-store.ts";
import {
  memberMovePlanIsEmpty,
  planAgentMoveIn,
  planAgentMoveInFromOut,
  planMemberMove,
  setMemberMoveDeps,
  stageMemberMove,
  type MemberMoveAgent,
} from "../member-move.ts";
import {
  doneFiles,
  placeFiles,
  receiveFiles,
  undoFiles,
  type MoveInInput,
  type MoveStepInput,
} from "../member-move-receive.ts";
import {
  clearMemberMoving,
  connectMemberHost,
  forgetMemberHost,
  hostFor,
  markMemberMoving,
  memberMoveHost,
} from "../member-hosts.ts";
import { setMemberMoveWiring } from "../member-user-admin.ts";
import { officePersonalProviderHome } from "../provider-homes.ts";
import { claudeConfigRoot } from "../claude-session-root.ts";
import { buildOfficeEnv } from "../env-loader.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { ISOMUX_CODEX_HOME } from "../backends/codex/native-bin.ts";
import {
  loadAgentHistory,
  saveAgentHistory,
  setSessionClaudeConfigDir,
} from "../persistence.ts";
import { STATE_ROOT } from "../config.ts";
import { AGENT_ROOT } from "../split/roots.ts";
import { createMember, deleteUserById } from "../users.ts";
import { removeManagedUserEnv, writeManagedUserEnv } from "../user-env.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { requireSafeId } from "../safe-id.ts";

const SESSION = "5e551011-aaaa-4bbb-8ccc-0123456789ab";
const THREAD = "019e0000-1111-7222-8333-444455556666";
const CWD = "/tmp/member-move-cwd";

let alice: string;
let iso: IsolatedMember | null;
let outside: string;
let logs: string[];
const created: string[] = [];
const scratch: string[] = [];

beforeEach(() => {
  iso = null;
  outside = mkdtempSync(join(tmpdir(), "member-move-outside-"));
  writeFileSync(join(outside, "secret"), "OFFICE-ONLY");
  const made = createMember(`MoveAlice${created.length}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  alice = made.user.id;
  created.push(alice);
  logs = [];
  setMemberMoveDeps({ log: (line) => logs.push(line) });
  // A file that booted the production office before this one leaves the
  // connect check set.
  setMemberMoveWiring(null);
});

afterEach(() => {
  setMemberMoveDeps(null);
  setMemberMoveWiring(null);
  clearMemberMoving(alice);
  iso?.dispose();
  rmSync(join(officePersonalProviderHome(alice, "claude"), ".."), {
    recursive: true,
    force: true,
  });
  for (const p of scratch.splice(0))
    rmSync(p, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
  for (const id of created.splice(0)) {
    removeManagedUserEnv(id);
    deleteUserById(id);
  }
});

const home = () => iso!.home;
const agentRoot = () => join(iso!.home, ".isomux-agent");

// The member's runner, in process: the entries call the receive side.
function runnerHost(): AgentHost {
  const steps: Record<string, (input: MoveStepInput) => unknown> = {
    "files-place": placeFiles,
    "files-undo": undoFiles,
    "files-done": doneFiles,
  };
  return {
    home: () => home(),
    agentRoot: () => agentRoot(),
    runEntry: async (name: string, input: unknown) =>
      steps[name](input as MoveStepInput),
    runEntryStream: (
      _name: string,
      input: unknown,
      body: AsyncIterable<Uint8Array>,
    ) => receiveFiles(input as MoveInInput, body, { freeBytes: () => 2 ** 50 }),
  } as unknown as AgentHost;
}

// go-on's order: plan from the office's paths, isolate, mark moving, stage.
async function move(agents: MemberMoveAgent[] = [], before?: () => void) {
  const plan = planMemberMove(alice, agents);
  iso = await isolateMember(alice);
  before?.();
  markMemberMoving(alice);
  return stageMemberMove(plan, runnerHost());
}

// Every file in the member's home but the staging, by path from home.
function landed(): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readdirSync(home(), {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(e.parentPath, e.name);
    const rel = relative(home(), path);
    if (e.isFile() && !rel.startsWith(".isomux-agent/.move-in"))
      out.set(rel, readFileSync(path, "utf8"));
  }
  return out;
}

const officeHome = () => officePersonalProviderHome(alice, "claude");
const landedHome = (rel: string) =>
  join(".isomux-agent", "provider-homes", alice, "claude", rel);
const skipped = (path: string) =>
  logs.filter((l) => l.includes(alice) && l.includes(path));

describe("the M1 read side, over the member's personal home", () => {
  beforeEach(() => {
    mkdirSync(join(officeHome(), "sub"), { recursive: true });
    writeFileSync(join(officeHome(), "sub", "kept.txt"), "MINE");
  });

  it("carries a plain file in a plain folder", async () => {
    await move();
    expect(landed().get(landedHome("sub/kept.txt"))).toBe("MINE");
    expect(logs).toEqual([]);
  });

  it("skips a link, a hard link and a linked folder to office files, and names each", async () => {
    symlinkSync(join(outside, "secret"), join(officeHome(), "link"));
    linkSync(join(outside, "secret"), join(officeHome(), "hard"));
    // A folder whose file has one link: only the walk's lstat keeps it out.
    mkdirSync(join(outside, "dir"));
    writeFileSync(join(outside, "dir", "inner"), "OFFICE-ONLY");
    symlinkSync(join(outside, "dir"), join(officeHome(), "dirlink"));
    const staged = await move();
    const got = landed();
    expect([...got.values()].filter((v) => v === "OFFICE-ONLY")).toEqual([]);
    expect(got.get(landedHome("sub/kept.txt"))).toBe("MINE");
    for (const name of ["link", "hard", "dirlink"])
      expect([name, skipped(join(officeHome(), name)).length]).toEqual([
        name,
        1,
      ]);
    // Task 0410d3d9: the owner hears of the regular file that stayed, and
    // the delete leaves its name. MUTANT: a file with more links counted as
    // one with no content of its own (dies on the name).
    expect(staged.left).toEqual([{ kind: "files", count: 1 }]);
    staged.deleteOfficeCopies();
    expect(readFileSync(join(officeHome(), "hard"), "utf8")).toBe(
      "OFFICE-ONLY",
    );
    expect(existsSync(join(officeHome(), "sub", "kept.txt"))).toBe(false);
  });

  it("skips a FIFO without blocking on it", async () => {
    const fifo = join(officeHome(), "fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    await move();
    expect(landed().get(landedHome("sub/kept.txt"))).toBe("MINE");
    expect(skipped(fifo)).toHaveLength(1);
  }, 5000);

  it("skips a file whose size changed between the walk and the open, and keeps the office copy", async () => {
    const target = join(officeHome(), "sub", "kept.txt");
    setMemberMoveDeps({
      log: (line) => logs.push(line),
      // The same inode, one byte longer: an append.
      afterWalkBeforeOpen: (path) => {
        if (path === target) writeFileSync(target, "MINE!");
      },
    });
    const staged = await move();
    expect(landed().has(landedHome("sub/kept.txt"))).toBe(false);
    expect(skipped(target)).toHaveLength(1);
    staged.deleteOfficeCopies();
    expect(readFileSync(target, "utf8")).toBe("MINE!");
  });

  it("skips a file over the file bound", async () => {
    writeFileSync(join(officeHome(), "big"), "x".repeat(64));
    setMemberMoveDeps({ fileMax: 32, log: (line) => logs.push(line) });
    await move();
    expect(landed().has(landedHome("big"))).toBe(false);
    expect(landed().get(landedHome("sub/kept.txt"))).toBe("MINE");
    expect(skipped(join(officeHome(), "big"))).toHaveLength(1);
  });

  it("skips a file replaced by another between the walk and the open", async () => {
    const target = join(officeHome(), "sub", "kept.txt");
    let swapped = 0;
    setMemberMoveDeps({
      log: (line) => logs.push(line),
      afterWalkBeforeOpen: (path) => {
        if (path !== target) return;
        swapped++;
        // A new inode at the same path; the parent stays a real folder, so
        // only the ino check sees it.
        writeFileSync(`${target}.new`, "EVIL");
        renameSync(`${target}.new`, target);
      },
    });
    await move();
    expect(swapped).toBe(1);
    // Same size as the walked file: only the ino check can tell.
    expect(landed().has(landedHome("sub/kept.txt"))).toBe(false);
    expect(skipped(target)).toHaveLength(1);
  });

  it("skips a file whose parent folder became a link between the walk and the open", async () => {
    const sub = join(officeHome(), "sub");
    const target = join(sub, "kept.txt");
    // Same size as the walked file.
    writeFileSync(join(outside, "kept.txt"), "EVIL");
    let swapped = 0;
    setMemberMoveDeps({
      log: (line) => logs.push(line),
      afterWalkBeforeOpen: (path) => {
        if (path !== target) return;
        swapped++;
        renameSync(sub, `${sub}.gone`);
        symlinkSync(outside, sub);
      },
    });
    await move();
    expect(swapped).toBe(1);
    expect([...landed().values()]).not.toContain("EVIL");
    expect(skipped(target)).toHaveLength(1);
  });

  it("stops over the total cap before the runner gets a byte", async () => {
    writeFileSync(join(officeHome(), "a"), "x".repeat(40));
    setMemberMoveDeps({ totalMax: 16, log: (line) => logs.push(line) });
    expect(
      await move().then(
        () => "moved",
        () => "stopped",
      ),
    ).toBe("stopped");
    expect(existsSync(join(agentRoot(), ".move-in"))).toBe(false);
    expect(
      [...landed().keys()].filter((k) => k.includes("provider-homes")),
    ).toEqual([]);
  });
});

describe("a Claude session of the member", () => {
  // A fresh agent per test: a pin written by one test stays in the store.
  let agentId = "";
  beforeEach(() => {
    agentId = `agent-${crypto.randomUUID()}`;
    // A sessions-map entry with no pin.
    setSessionClaudeConfigDir(agentId, SESSION, null);
  });
  const agents = (): MemberMoveAgent[] => [
    { id: agentId, name: agentId, agentType: "claude", cwd: CWD },
  ];
  const officeRoot = () => resolve(claudeConfigRoot(buildOfficeEnv()));
  const projectDir = (root: string) =>
    claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: root });
  const file = (root: string) => join(projectDir(root), `${SESSION}.jsonl`);
  const folder = (root: string) => join(projectDir(root), SESSION);
  const put = (root: string, text: string) => {
    mkdirSync(projectDir(root), { recursive: true });
    writeFileSync(file(root), text);
    scratch.push(file(root), folder(root));
  };
  const memberRoot = () => join(home(), ".claude");

  it("moves the transcript from the office root with its <id>/ folder, and pins where it lands", async () => {
    put(officeRoot(), "TRANSCRIPT");
    mkdirSync(join(folder(officeRoot()), "tool-results"), { recursive: true });
    writeFileSync(
      join(folder(officeRoot()), "tool-results", "r.txt"),
      "RESULT",
    );
    symlinkSync(
      join(outside, "secret"),
      join(folder(officeRoot()), "tool-results", "leak"),
    );
    const staged = await move(agents());
    expect(readFileSync(file(memberRoot()), "utf8")).toBe("TRANSCRIPT");
    expect(
      readFileSync(join(folder(memberRoot()), "tool-results", "r.txt"), "utf8"),
    ).toBe("RESULT");
    expect(existsSync(join(folder(memberRoot()), "tool-results", "leak"))).toBe(
      false,
    );
    expect(
      skipped(join(folder(officeRoot()), "tool-results", "leak")),
    ).toHaveLength(1);
    expect(staged.pins).toEqual([
      { agentId, sessionId: SESSION, root: memberRoot() },
    ]);
  });

  it("takes the session from the pinned root first", async () => {
    const pinned = mkdtempSync(join(tmpdir(), "member-move-pin-"));
    scratch.push(pinned);
    put(pinned, "PINNED");
    put(officeRoot(), "OFFICE");
    setSessionClaudeConfigDir(agentId, SESSION, pinned);
    await move(agents());
    expect(readFileSync(file(memberRoot()), "utf8")).toBe("PINNED");
  });

  it("moves a session in the personal home with that tree, and pins the personal home in the agent space", async () => {
    put(officeHome(), "IN-HOME");
    const staged = await move(agents());
    const personal = join(agentRoot(), "provider-homes", alice, "claude");
    expect(readFileSync(file(personal), "utf8")).toBe("IN-HOME");
    expect(existsSync(file(memberRoot()))).toBe(false);
    expect(staged.pins).toEqual([
      { agentId, sessionId: SESSION, root: personal },
    ]);
  });

  it("skips a session whose project folder is a link, and deletes nothing through it", async () => {
    rmSync(projectDir(officeRoot()), { recursive: true, force: true });
    mkdirSync(join(projectDir(officeRoot()), ".."), { recursive: true });
    mkdirSync(join(outside, "proj", SESSION), { recursive: true });
    writeFileSync(join(outside, "proj", `${SESSION}.jsonl`), "OFFICE-ONLY");
    writeFileSync(join(outside, "proj", SESSION, "r.txt"), "OFFICE-ONLY");
    symlinkSync(join(outside, "proj"), projectDir(officeRoot()));
    scratch.push(projectDir(officeRoot()));
    const staged = await move(agents());
    expect([...landed().values()]).not.toContain("OFFICE-ONLY");
    expect(skipped(file(officeRoot()))).not.toEqual([]);
    // No pin for a session whose transcript did not move.
    expect(staged.pins).toEqual([]);
    staged.deleteOfficeCopies();
    expect(
      readFileSync(join(outside, "proj", `${SESSION}.jsonl`), "utf8"),
    ).toBe("OFFICE-ONLY");
    expect(readFileSync(join(outside, "proj", SESSION, "r.txt"), "utf8")).toBe(
      "OFFICE-ONLY",
    );
  });

  it("deletes the office copies of what moved, without following a link inside them", async () => {
    put(officeRoot(), "TRANSCRIPT");
    mkdirSync(folder(officeRoot()), { recursive: true });
    symlinkSync(outside, join(folder(officeRoot()), "out"));
    mkdirSync(officeHome(), { recursive: true });
    symlinkSync(outside, join(officeHome(), "out"));
    writeFileSync(join(officeHome(), "kept.txt"), "MINE");
    const staged = await move(agents());
    staged.deleteOfficeCopies();
    expect(existsSync(file(officeRoot()))).toBe(false);
    expect(existsSync(folder(officeRoot()))).toBe(false);
    expect(existsSync(join(officeHome(), "kept.txt"))).toBe(false);
    expect(readFileSync(join(outside, "secret"), "utf8")).toBe("OFFICE-ONLY");
  });
});

// Task 0410d3d9: the office keeps a second name of each agent's current
// conversation in engine-sessions (server/engine-session-store.ts). The names
// are made here by the store's own keep.
describe("a conversation that engine-sessions links", () => {
  const KILLED = "5e551011-eeee-4bbb-8ccc-0123456789ab";
  let agentId = "";
  let other = "";
  const historyIds: string[] = [];
  beforeEach(() => {
    agentId = `agent-${crypto.randomUUID()}`;
    other = `agent-${crypto.randomUUID()}`;
    setSessionClaudeConfigDir(agentId, SESSION, null);
    scratch.push(
      agentStoreDir(AGENT_ROOT, requireSafeId(agentId)),
      agentStoreDir(AGENT_ROOT, requireSafeId(other)),
    );
  });
  afterEach(() => {
    const history = loadAgentHistory();
    for (const id of historyIds.splice(0)) delete history[id];
    saveAgentHistory(history);
  });
  const agent = (id = agentId): MemberMoveAgent => ({
    id,
    name: `Name of ${id}`,
    agentType: "claude",
    cwd: CWD,
  });
  const officeRoot = () => resolve(claudeConfigRoot(buildOfficeEnv()));
  const projectDir = (root: string) =>
    claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: root });
  const file = (root: string, session = SESSION) =>
    join(projectDir(root), `${session}.jsonl`);
  const result = (root: string) => join(projectDir(root), SESSION, "r.txt");
  const store = (id = agentId, session = SESSION) =>
    sessionStoreDir(AGENT_ROOT, requireSafeId(id), requireSafeId(session));
  const kept = (id = agentId, session = SESSION) =>
    join(store(id, session), `${session}.jsonl`);
  const put = (root: string, text: string, session = SESSION) => {
    mkdirSync(projectDir(root), { recursive: true });
    writeFileSync(file(root, session), text);
    scratch.push(file(root, session), join(projectDir(root), session));
  };
  const keep = (root: string, id = agentId, session = SESSION, fs?: StoreFs) =>
    keepSessionFiles(
      {
        root: projectDir(root),
        entries: [`${session}.jsonl`, `${session}/`],
        agentStore: agentStoreDir(AGENT_ROOT, requireSafeId(id)),
        sessionId: requireSafeId(session),
      },
      fs,
    );
  const links = (path: string) => statSync(path).nlink;
  const conversation = (reason: string, path: string, id = agentId) => ({
    kind: "conversation",
    agent: `Name of ${id}`,
    reason,
    path,
  });
  const landedRoot = (where: string) =>
    where === "personal"
      ? join(agentRoot(), "provider-homes", alice, "claude")
      : join(home(), ".claude");
  const rootOf = (where: string) =>
    where === "personal" ? resolve(officeHome()) : officeRoot();

  for (const where of ["office", "personal"]) {
    // MUTANTS: the walk takes a file with one link only, the open takes one
    // with one link only (each dies on the landed text); the store names left
    // after the delete (dies on the agent's store folder).
    it(`moves with its <id>/ folder from the ${where} root, and its second names go with the office copy`, async () => {
      const root = rootOf(where);
      put(root, "TRANSCRIPT");
      mkdirSync(join(result(root), ".."), { recursive: true });
      writeFileSync(result(root), "RESULT");
      keep(root);
      // The enabling condition.
      expect([links(file(root)), links(result(root))]).toEqual([2, 2]);
      const staged = await move([agent()]);
      expect(readFileSync(file(landedRoot(where)), "utf8")).toBe("TRANSCRIPT");
      expect(readFileSync(result(landedRoot(where)), "utf8")).toBe("RESULT");
      expect(staged.pins).toEqual([
        { agentId, sessionId: SESSION, root: landedRoot(where) },
      ]);
      expect(staged.left).toEqual([]);
      // Nothing of the office goes before the delete.
      expect(readFileSync(kept(), "utf8")).toBe("TRANSCRIPT");
      staged.deleteOfficeCopies();
      expect(existsSync(file(root))).toBe(false);
      expect(existsSync(result(root))).toBe(false);
      expect(
        existsSync(agentStoreDir(AGENT_ROOT, requireSafeId(agentId))),
      ).toBe(false);
    });

    // MUTANTS: any file with a name in the store moves, whatever its other
    // names (dies on the landed text); the delete takes a file that did not
    // move (dies on the name in the office root, the loss of the task).
    it(`stays in the ${where} root when a name that is not the office's own is there too, keeps every name, and is reported`, async () => {
      const root = rootOf(where);
      put(root, "TRANSCRIPT");
      keep(root);
      linkSync(file(root), join(outside, "foreign"));
      const staged = await move([agent()]);
      expect([...landed().values()]).not.toContain("TRANSCRIPT");
      expect(staged.pins).toEqual([]);
      expect(staged.left).toEqual([
        conversation("links", file(root)),
      ] as typeof staged.left);
      staged.deleteOfficeCopies();
      for (const name of [file(root), kept(), join(outside, "foreign")])
        expect([name, readFileSync(name, "utf8")]).toEqual([
          name,
          "TRANSCRIPT",
        ]);
    });

    // The engine deleted the transcript of an idle agent; the store has it.
    // MUTANTS: no put-back (dies on the landed text); a plan of only such
    // sessions counted as empty, so that go-on moves nothing.
    it(`moves from the store when only the store has it, for a session pinned in the ${where} root`, async () => {
      const root = rootOf(where);
      put(root, "SWEPT");
      keep(root);
      unlinkSync(file(root));
      setSessionClaudeConfigDir(agentId, SESSION, root);
      expect(memberMovePlanIsEmpty(planMemberMove(alice, [agent()]))).toBe(
        false,
      );
      // The plan only reads.
      expect(existsSync(file(root))).toBe(false);
      const staged = await move([agent()]);
      expect(readFileSync(file(landedRoot(where)), "utf8")).toBe("SWEPT");
      expect(staged.pins).toEqual([
        { agentId, sessionId: SESSION, root: landedRoot(where) },
      ]);
      expect(staged.left).toEqual([]);
      staged.deleteOfficeCopies();
      expect(existsSync(file(root))).toBe(false);
      expect(existsSync(kept())).toBe(false);
    });
  }

  // MUTANT: the put-back in the first searched root, not the pinned one
  // (dies on the roots that had it during the move).
  it("is put back in its pinned root, not in the current one", async () => {
    const pinned = mkdtempSync(join(tmpdir(), "member-move-pin-"));
    scratch.push(pinned);
    put(pinned, "SWEPT");
    keep(pinned);
    unlinkSync(file(pinned));
    setSessionClaudeConfigDir(agentId, SESSION, pinned);
    let putBack: string[] = [];
    setMemberMoveDeps({
      log: (line) => logs.push(line),
      afterWalkBeforeOpen: () => {
        putBack = [pinned, officeRoot()].filter((r) => existsSync(file(r)));
      },
    });
    await move([agent()]);
    expect(putBack).toEqual([pinned]);
    expect(readFileSync(file(landedRoot("office")), "utf8")).toBe("SWEPT");
  });

  // A stop between the delete of the office copy and of its store name. What
  // the office's store has is then old: put back, the next enable would meet
  // the member's newer file and fail each time. MUTANT: the pin in the
  // member's home not looked at (dies on the plan).
  it("is not put back from the office's store when its pin says it moved", async () => {
    put(officeRoot(), "OLD");
    keep(officeRoot());
    unlinkSync(file(officeRoot()));
    iso = await isolateMember(alice);
    // The condition: with no pin in their home, the plan takes it.
    expect(planMemberMove(alice, [agent()]).stored).toHaveLength(1);
    setSessionClaudeConfigDir(agentId, SESSION, join(home(), ".claude"));
    expect(planMemberMove(alice, [agent()]).stored ?? []).toEqual([]);
  });

  // A key of sessions.json that is no file name: no path is made of it, so
  // the owner hears of it by the file that names it.
  it("is reported when its id is no file name, and the others move", async () => {
    put(officeRoot(), "TRANSCRIPT");
    setSessionClaudeConfigDir(agentId, SESSION, null);
    const list = join(STATE_ROOT, "logs", agentId, "sessions.json");
    const sessions = JSON.parse(readFileSync(list, "utf8")) as object;
    writeFileSync(
      list,
      JSON.stringify({ "../odd": { agentType: "claude" }, ...sessions }),
    );
    const other = planAgentMoveIn(agent(), null, alice, []);
    const staged = await move([agent()]);
    expect(readFileSync(file(landedRoot("office")), "utf8")).toBe("TRANSCRIPT");
    expect(staged.left).toEqual([
      conversation("other", list),
    ] as typeof staged.left);
    expect(logs.some((line) => line.includes(list))).toBe(true);
    // The move of the agent alone says the same.
    await staged.done();
    expect((await stageMemberMove(other, runnerHost())).left).toContainEqual(
      conversation("other", list) as never,
    );
  });

  // MUTANT: a failed put-back only logged (dies on left).
  it("is reported when only the store has it and it cannot be put back, and stays in the store", async () => {
    const pinned = mkdtempSync(join(tmpdir(), "member-move-pin-"));
    scratch.push(pinned);
    put(pinned, "SWEPT");
    keep(pinned);
    rmSync(projectDir(pinned), { recursive: true });
    // A file where the project folder goes.
    writeFileSync(projectDir(pinned), "x");
    setSessionClaudeConfigDir(agentId, SESSION, pinned);
    const staged = await move([agent()]);
    expect(staged.left).toMatchObject([
      { kind: "conversation", agent: agent().name, reason: "store_only" },
    ]);
    staged.deleteOfficeCopies();
    expect(readFileSync(kept(), "utf8")).toBe("SWEPT");
  });

  // Two conversations with one id: the current one is only in the store, an
  // older copy is in another project folder of the personal home. MUTANT:
  // the store names of a sent file taken by their path alone (dies on the
  // store: the last copy of a conversation reported as still there).
  it("keeps the store of a conversation that stays when an older copy of it elsewhere moves", async () => {
    const root = resolve(officeHome());
    put(root, "CURRENT");
    keep(root);
    rmSync(projectDir(root), { recursive: true });
    writeFileSync(projectDir(root), "x");
    const older = join(root, "projects", "-older", `${SESSION}.jsonl`);
    mkdirSync(join(older, ".."));
    writeFileSync(older, "OLDER");
    setSessionClaudeConfigDir(agentId, SESSION, root);
    const staged = await move([agent()]);
    expect(staged.left).toMatchObject([
      { kind: "conversation", agent: agent().name, reason: "store_only" },
    ]);
    staged.deleteOfficeCopies();
    // The condition: the older copy moved.
    expect(existsSync(older)).toBe(false);
    expect(readFileSync(kept(), "utf8")).toBe("CURRENT");
  });

  // Two agents on one conversation: each store has its own name.
  // MUTANT: at most one own name allowed (dies on the first move); the names
  // of every agent of the office taken as own (dies on the second).
  it("moves when each other name is of a moving agent's store, and stays while an agent that does not move holds it", async () => {
    put(officeRoot(), "SHARED");
    keep(officeRoot());
    keep(officeRoot(), other);
    setSessionClaudeConfigDir(other, SESSION, null);
    expect(links(file(officeRoot()))).toBe(3);
    const alone = planAgentMoveIn(agent(), null, alice, []);
    iso = await isolateMember(alice);
    const stays = await stageMemberMove(alone, runnerHost());
    expect(landed().size).toBe(0);
    expect(stays.left).toEqual([
      conversation("links", file(officeRoot())),
    ] as typeof stays.left);
    stays.deleteOfficeCopies();
    expect(links(file(officeRoot()))).toBe(3);
    iso.dispose();

    const staged = await move([agent(), agent(other)]);
    expect(readFileSync(file(landedRoot("office")), "utf8")).toBe("SHARED");
    staged.deleteOfficeCopies();
    for (const gone of [file(officeRoot()), kept(), kept(other)])
      expect([gone, existsSync(gone)]).toEqual([gone, false]);
  });

  // An agent's code puts its own name on another member's conversation. The
  // engine has since dropped that member's file, so the link count is the
  // one of a conversation of its own. MUTANT: any name in engine-sessions
  // taken as own (dies on the landed text).
  it("never carries another member's stored conversation that is linked in its place", async () => {
    const theirs = join(outside, "theirs");
    put(theirs, "BOB-ONLY");
    keep(theirs, other);
    mkdirSync(projectDir(officeRoot()), { recursive: true });
    linkSync(kept(other), file(officeRoot()));
    scratch.push(file(officeRoot()));
    rmSync(theirs, { recursive: true });
    expect(links(file(officeRoot()))).toBe(2);
    const staged = await move([agent()]);
    expect([...landed().values()]).not.toContain("BOB-ONLY");
    staged.deleteOfficeCopies();
    expect(readFileSync(kept(other), "utf8")).toBe("BOB-ONLY");
  });

  // MUTANT: the open counts the names the walk saw, without a new look at
  // them (dies on the landed text).
  it("stays when its own second name was exchanged for another between the walk and the open", async () => {
    put(officeRoot(), "TRANSCRIPT");
    keep(officeRoot());
    let swapped = 0;
    setMemberMoveDeps({
      log: (line) => logs.push(line),
      afterWalkBeforeOpen: (path) => {
        if (path !== file(officeRoot())) return;
        swapped++;
        linkSync(path, join(outside, "foreign"));
        unlinkSync(kept());
      },
    });
    const staged = await move([agent()]);
    expect([swapped, links(file(officeRoot()))]).toEqual([1, 2]);
    expect(landed().size).toBe(0);
    expect(staged.left).toHaveLength(1);
    staged.deleteOfficeCopies();
    expect(readFileSync(file(officeRoot()), "utf8")).toBe("TRANSCRIPT");
  });

  // Across file systems the store holds a copy, here an older one: what
  // moved is the conversation, and a later resume must not put back the old
  // one. The store of a conversation that did not move is not touched.
  // MUTANTS: store names removed by inode only (dies on the copy); the
  // agent's whole store removed (dies on the other session).
  it("takes the store's older copy of a moved conversation, and leaves the other sessions of the store", async () => {
    put(officeRoot(), "ONE");
    keep(officeRoot(), agentId, SESSION, {
      ...nodeFs,
      linkSync: () => {
        throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      },
    });
    appendFileSync(file(officeRoot()), "-TWO");
    mkdirSync(store(agentId, KILLED), { recursive: true });
    writeFileSync(kept(agentId, KILLED), "OTHER");
    expect(readFileSync(kept(), "utf8")).toBe("ONE");
    const staged = await move([agent()]);
    expect(readFileSync(file(landedRoot("office")), "utf8")).toBe("ONE-TWO");
    staged.deleteOfficeCopies();
    expect(existsSync(store())).toBe(false);
    expect(readFileSync(kept(agentId, KILLED), "utf8")).toBe("OTHER");
  });

  // MUTANT: the store names removed whatever became of the office copy
  // (dies on the store name).
  it("keeps its second name when the office copy changed after it was sent", async () => {
    put(officeRoot(), "TRANSCRIPT");
    keep(officeRoot());
    const staged = await move([agent()]);
    expect(readFileSync(file(landedRoot("office")), "utf8")).toBe("TRANSCRIPT");
    writeFileSync(`${file(officeRoot())}.new`, "NEWER");
    renameSync(`${file(officeRoot())}.new`, file(officeRoot()));
    staged.deleteOfficeCopies();
    expect(readFileSync(file(officeRoot()), "utf8")).toBe("NEWER");
    expect(readFileSync(kept(), "utf8")).toBe("TRANSCRIPT");
  });

  // The member's personal folder moves whole, with the conversations of
  // their killed agents, whose stores stay for a revive. MUTANTS: the stores
  // of the live agents only (dies on the killed one); the stores of every
  // killed agent (dies on the other member's).
  it("moves the conversation of a killed agent of the member with the personal folder, and not one of another member's agent", async () => {
    const history = loadAgentHistory();
    for (const [id, userId] of [
      [agentId, alice],
      [other, "ffffffff"],
    ]) {
      history[id] = {
        name: id,
        lastRoomId: "r",
        lastRoomName: "r",
        killedAt: 1,
        userId,
      };
      historyIds.push(id);
    }
    saveAgentHistory(history);
    const root = resolve(officeHome());
    put(root, "KILLED-HERS");
    put(root, "KILLED-THEIRS", KILLED);
    keep(root);
    keep(root, other, KILLED);
    const staged = await move([]);
    const personal = landedRoot("personal");
    expect(readFileSync(file(personal), "utf8")).toBe("KILLED-HERS");
    expect(existsSync(file(personal, KILLED))).toBe(false);
    expect(staged.left).toMatchObject([
      { kind: "conversation", agent: null, reason: "links" },
    ]);
    staged.deleteOfficeCopies();
    expect(existsSync(kept())).toBe(false);
    expect(readFileSync(file(root, KILLED), "utf8")).toBe("KILLED-THEIRS");
  });

  // MUTANT: every link of a walked folder removed (dies on the link: the
  // conversation is then lost to the office).
  it("keeps a link above a conversation that did not move, and reports it once", async () => {
    mkdirSync(join(outside, "projects"), { recursive: true });
    mkdirSync(officeHome(), { recursive: true });
    symlinkSync(join(outside, "projects"), join(officeHome(), "projects"));
    symlinkSync(outside, join(officeHome(), "elsewhere"));
    put(resolve(officeHome()), "BEHIND-LINK");
    setSessionClaudeConfigDir(agentId, SESSION, resolve(officeHome()));
    const staged = await move([agent()]);
    expect([...landed().values()]).not.toContain("BEHIND-LINK");
    expect(staged.left).toMatchObject([
      { kind: "conversation", agent: agent().name },
    ]);
    expect(staged.left).toHaveLength(1);
    staged.deleteOfficeCopies();
    expect(readFileSync(file(resolve(officeHome())), "utf8")).toBe(
      "BEHIND-LINK",
    );
    // A link that leads to no conversation goes, as before.
    expect(existsSync(join(officeHome(), "elsewhere"))).toBe(false);
  });
});

describe("what the move keeps in the office", () => {
  it("keeps a file of the personal home that did not move", async () => {
    mkdirSync(officeHome(), { recursive: true });
    writeFileSync(join(officeHome(), "big"), "x".repeat(64));
    writeFileSync(join(officeHome(), "small"), "y");
    setMemberMoveDeps({ fileMax: 32, log: (line) => logs.push(line) });
    const staged = await move();
    staged.deleteOfficeCopies();
    expect(existsSync(join(officeHome(), "small"))).toBe(false);
    expect(readFileSync(join(officeHome(), "big"), "utf8")).toBe(
      "x".repeat(64),
    );
  });
});

describe("a Codex session of the member", () => {
  let agentId = "";
  beforeEach(() => {
    agentId = `agent-${crypto.randomUUID()}`;
    setSessionClaudeConfigDir(agentId, THREAD, null);
  });
  const agents = (): MemberMoveAgent[] => [
    { id: agentId, name: agentId, agentType: "codex", cwd: CWD },
  ];
  const rollout = (codexHome: string) =>
    join(
      codexHome,
      "sessions",
      "2026",
      "11",
      "15",
      `rollout-2026-11-15T10-00-00-${THREAD}.jsonl`,
    );
  const putRollout = () => {
    mkdirSync(join(rollout(ISOMUX_CODEX_HOME), ".."), { recursive: true });
    writeFileSync(rollout(ISOMUX_CODEX_HOME), "ROLLOUT");
    scratch.push(rollout(ISOMUX_CODEX_HOME));
  };

  it("moves the rollout from the office Codex home to the same path in the member's", async () => {
    putRollout();
    await move(agents());
    expect(readFileSync(rollout(join(agentRoot(), "codex-home")), "utf8")).toBe(
      "ROLLOUT",
    );
  });

  it("skips a rollout whose dest is outside the member's home, and moves the rest", async () => {
    putRollout();
    mkdirSync(officeHome(), { recursive: true });
    writeFileSync(join(officeHome(), "kept.txt"), "MINE");
    const elsewhere = mkdtempSync(join(tmpdir(), "member-move-codex-"));
    scratch.push(elsewhere);
    await move(agents(), () =>
      writeManagedUserEnv(alice, { CODEX_HOME: elsewhere }),
    );
    expect(existsSync(rollout(elsewhere))).toBe(false);
    expect(landed().get(landedHome("kept.txt"))).toBe("MINE");
    expect(skipped(rollout(ISOMUX_CODEX_HOME))).toHaveLength(1);
  });
});

describe("a move that a server stop cut", () => {
  it("is named in the log at the member's connect while the office copy is there, and not otherwise", async () => {
    iso = await isolateMember(alice);
    setMemberMoveWiring({
      holdMember: async () => ({ serversLeft: false }),
      releaseMember: () => {},
      memberAgents: () => [],
    });
    forgetMemberHost(alice);
    expect(await connectMemberHost(alice)).toBe(true);
    expect(logs.filter((l) => l.includes(alice))).toEqual([]);

    mkdirSync(officeHome(), { recursive: true });
    writeFileSync(join(officeHome(), "left.txt"), "x");
    forgetMemberHost(alice);
    expect(await connectMemberHost(alice)).toBe(true);
    expect(logs.filter((l) => l.includes(alice))).toHaveLength(1);
  });

  const connectWith = async (agents: MemberMoveAgent[]) => {
    setMemberMoveWiring({
      holdMember: async () => ({ serversLeft: false }),
      releaseMember: () => {},
      memberAgents: () => agents,
    });
    forgetMemberHost(alice);
    expect(await connectMemberHost(alice)).toBe(true);
    return logs.filter((l) => l.includes(alice));
  };

  it("is not named for an office copy that a move would skip", async () => {
    iso = await isolateMember(alice);
    mkdirSync(officeHome(), { recursive: true });
    writeFileSync(join(officeHome(), "big"), "x".repeat(64));
    // The enabling condition: the same file under the bound is named.
    expect(await connectWith([])).toHaveLength(1);
    logs.length = 0;
    setMemberMoveDeps({ fileMax: 32, log: (line) => logs.push(line) });
    expect(await connectWith([])).toEqual([]);
  });

  it("is not named for a conversation already in the member's home, pinned there or not", async () => {
    iso = await isolateMember(alice);
    const agentId = `agent-${crypto.randomUUID()}`;
    const memberRoot = join(home(), ".claude");
    const transcript = join(
      claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: memberRoot }),
      `${SESSION}.jsonl`,
    );
    mkdirSync(join(transcript, ".."), { recursive: true });
    writeFileSync(transcript, "MOVED");
    const agents: MemberMoveAgent[] = [
      { id: agentId, name: agentId, agentType: "claude", cwd: CWD },
    ];
    setSessionClaudeConfigDir(agentId, SESSION, null);
    expect(await connectWith(agents)).toEqual([]);
    setSessionClaudeConfigDir(agentId, SESSION, memberRoot);
    expect(await connectWith(agents)).toEqual([]);
    // The enabling condition: the same transcript in the office root is named.
    const officeTranscript = join(
      claudeProjectDir(CWD, {
        CLAUDE_CONFIG_DIR: claudeConfigRoot(buildOfficeEnv()),
      }),
      `${SESSION}.jsonl`,
    );
    mkdirSync(join(officeTranscript, ".."), { recursive: true });
    writeFileSync(officeTranscript, "LEFT");
    scratch.push(officeTranscript);
    expect(await connectWith(agents)).toHaveLength(1);
  });
});

describe("a member whose files move", () => {
  it("gets a host with their paths that starts nothing and reads no file, and only the move gets the runner", async () => {
    iso = await isolateMember(alice);
    const runner = hostFor(alice);
    const outcome = (p: Promise<unknown>) =>
      p.then(
        () => "done",
        () => "refused",
      );
    expect(memberMoveHost(alice) === undefined).toBe(true);
    markMemberMoving(alice);
    const moving = hostFor(alice);
    expect([moving.home(), moving.agentRoot()]).toEqual([home(), agentRoot()]);
    expect(await outcome(moving.fs.readText(join(home(), "x")))).toBe(
      "refused",
    );
    expect(await outcome(moving.run(["true"], {}))).toBe("refused");
    expect(await outcome(moving.runEntry("files-done", {}))).toBe("refused");
    expect(memberMoveHost(alice) === runner).toBe(true);
    clearMemberMoving(alice);
    expect(hostFor(alice) === runner).toBe(true);
  });
});

// Task abdb452b: one agent of an office member (Zoe) gets the isolated
// Alice as its manager. Only its sessions move, each as a single file and
// folder, from the office root, Zoe's personal home or Zoe's Codex home;
// Zoe's trees and her other agent's sessions stay. Alice is ready (not
// moving): her other agents may run.
describe("one agent's files on a manager change", () => {
  const SESSION_A2 = "5e551011-cccc-4bbb-8ccc-0123456789ab";
  const SESSION_B = "5e551011-dddd-4bbb-8ccc-0123456789ab";
  const THREAD_B = "019e0000-9999-7222-8333-444455556666";
  let zoe = "";
  let a = "";
  let b = "";
  beforeEach(() => {
    const made = createMember(`MoveZoe${created.length}`, { role: "member" });
    if (!made.ok) throw new Error(made.error);
    zoe = made.user.id;
    created.push(zoe);
    a = `agent-${crypto.randomUUID()}`;
    b = `agent-${crypto.randomUUID()}`;
  });
  afterEach(() => {
    rmSync(join(officePersonalProviderHome(zoe, "claude"), ".."), {
      recursive: true,
      force: true,
    });
  });
  const officeRoot = () => resolve(claudeConfigRoot(buildOfficeEnv()));
  const zoeClaude = () => resolve(officePersonalProviderHome(zoe, "claude"));
  const memberRoot = () => join(home(), ".claude");
  const transcriptOf = (root: string, session: string) =>
    join(
      claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: root }),
      `${session}.jsonl`,
    );
  const put = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    scratch.push(path);
  };
  const rollout = (codexHome: string, thread: string) =>
    join(
      codexHome,
      "sessions",
      "2026",
      "11",
      "16",
      `rollout-2026-11-16T10-00-00-${thread}.jsonl`,
    );

  // MUTANT: the whole-member plan of Zoe (dies on her settings and the
  // other agent's session); a session of the personal home marked personal
  // (dies on A2: no tree carries it).
  it("moves only this agent's Claude sessions to Alice's root, pins them there, and deletes only their office copies", async () => {
    put(transcriptOf(officeRoot(), SESSION), "A-ONE");
    const folderA = join(
      claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: officeRoot() }),
      SESSION,
    );
    put(join(folderA, "r.txt"), "A-ONE-RESULT");
    scratch.push(folderA);
    put(transcriptOf(zoeClaude(), SESSION_A2), "A-TWO");
    put(transcriptOf(officeRoot(), SESSION_B), "B-ONE");
    put(join(zoeClaude(), "settings.json"), "ZOE");
    setSessionClaudeConfigDir(a, SESSION, null);
    setSessionClaudeConfigDir(a, SESSION_A2, zoeClaude());
    setSessionClaudeConfigDir(b, SESSION_B, null);
    const plan = planAgentMoveIn(
      { id: a, name: a, agentType: "claude", cwd: CWD },
      zoe,
      alice,
      [],
    );
    expect(plan.trees).toEqual([]);
    iso = await isolateMember(alice);
    const staged = await stageMemberMove(plan, runnerHost());
    const got = landed();
    expect(readFileSync(transcriptOf(memberRoot(), SESSION), "utf8")).toBe(
      "A-ONE",
    );
    expect(
      readFileSync(
        join(
          claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: memberRoot() }),
          SESSION,
          "r.txt",
        ),
        "utf8",
      ),
    ).toBe("A-ONE-RESULT");
    expect(readFileSync(transcriptOf(memberRoot(), SESSION_A2), "utf8")).toBe(
      "A-TWO",
    );
    expect([...got.values()]).not.toContain("B-ONE");
    expect([...got.values()]).not.toContain("ZOE");
    expect([...got.keys()].filter((k) => k.includes("provider-homes"))).toEqual(
      [],
    );
    expect(
      [...staged.pins].sort((x, y) => x.sessionId.localeCompare(y.sessionId)),
    ).toEqual([
      { agentId: a, sessionId: SESSION, root: memberRoot() },
      { agentId: a, sessionId: SESSION_A2, root: memberRoot() },
    ]);
    staged.deleteOfficeCopies();
    expect(existsSync(transcriptOf(officeRoot(), SESSION))).toBe(false);
    expect(existsSync(transcriptOf(zoeClaude(), SESSION_A2))).toBe(false);
    expect(readFileSync(transcriptOf(officeRoot(), SESSION_B), "utf8")).toBe(
      "B-ONE",
    );
    expect(readFileSync(join(zoeClaude(), "settings.json"), "utf8")).toBe(
      "ZOE",
    );
  });

  // The second stage of a member->member move: what the first stage put in
  // the office goes on to Alice. MUTANT: keep never set (dies on the file
  // that was there before and on the swapped one: their office copies are
  // deleted); the pin dropped from a transcript (dies on the pins); the
  // place of a pinned transcript not kept for the names of the store (dies on
  // the store's copy). The
  // arrived file outside every office root is checked three times (the
  // kind, the root, collectPlan's destination): dropping the first two
  // still leaves it skipped.
  it("sends on exactly what the first stage placed, pins the transcript, and deletes only the office copies that stage placed", async () => {
    const project = claudeProjectDir(CWD, { CLAUDE_CONFIG_DIR: officeRoot() });
    const transcript = join(project, `${SESSION}.jsonl`);
    const folder = join(project, SESSION);
    const result = join(folder, "r.txt");
    const before = join(folder, "old.txt");
    const swapped = join(folder, "swap.txt");
    const roll = rollout(ISOMUX_CODEX_HOME, THREAD);
    const appDir = join(OFFICE_APP_DATA_ROOT, `hm-app-${a.slice(-6)}`);
    const appFile = join(appDir, "db.json");
    put(transcript, "T-ONE");
    put(result, "R-ONE");
    // In the office before the first stage, with the same bytes: it arrived
    // but that stage did not place it.
    put(before, "OLD");
    put(swapped, "S-ONE");
    const swappedIno = statSync(swapped).ino;
    // Replaced after the first stage placed it: another inode.
    writeFileSync(`${swapped}.new`, "S-TWO");
    renameSync(`${swapped}.new`, swapped);
    put(roll, "ROLL");
    put(appFile, "APP");
    // The store's copy of it, made across file systems.
    const kept = join(
      sessionStoreDir(AGENT_ROOT, requireSafeId(a), requireSafeId(SESSION)),
      `${SESSION}.jsonl`,
    );
    put(kept, "T-OLD");
    scratch.push(folder, appDir, agentStoreDir(AGENT_ROOT, requireSafeId(a)));
    const ino = (path: string) => statSync(path).ino;
    const claudeDir = {
      index: 1,
      kind: "claude-dir",
      path: "/member/x",
      destRoot: folder,
    };
    const out = {
      pins: [],
      undo: () => {},
      removeMemberCopy: async () => {},
      done: () => {},
      arrived: [
        {
          source: {
            index: 0,
            kind: "claude-file",
            path: "/member/x.jsonl",
            dest: transcript,
            session: { agentId: a, sessionId: SESSION, root: officeRoot() },
          },
          dest: transcript,
        },
        { source: claudeDir, dest: result },
        { source: claudeDir, dest: before },
        { source: claudeDir, dest: swapped },
        {
          source: {
            index: 2,
            kind: "codex",
            home: "/member/codex",
            threadId: THREAD,
            destRoot: ISOMUX_CODEX_HOME,
          },
          dest: roll,
        },
        {
          source: {
            index: 3,
            kind: "tree",
            path: "/member/app",
            destRoot: appDir,
          },
          dest: appFile,
        },
        {
          source: {
            index: 4,
            kind: "tree",
            path: "/member/y",
            destRoot: outside,
          },
          dest: join(outside, "secret"),
        },
      ],
      placed: [
        { dest: transcript, ino: ino(transcript) },
        { dest: result, ino: ino(result) },
        { dest: swapped, ino: swappedIno },
        { dest: roll, ino: ino(roll) },
        { dest: appFile, ino: ino(appFile) },
      ],
      madeDirs: [],
    } as unknown as MoveOutResult;
    const plan = planAgentMoveInFromOut(
      { id: a, name: a, agentType: "claude", cwd: CWD },
      out,
      alice,
    );
    iso = await isolateMember(alice);
    const staged = await stageMemberMove(plan, runnerHost());
    const memberProject = claudeProjectDir(CWD, {
      CLAUDE_CONFIG_DIR: memberRoot(),
    });
    expect(readFileSync(join(memberProject, `${SESSION}.jsonl`), "utf8")).toBe(
      "T-ONE",
    );
    expect(readFileSync(join(memberProject, SESSION, "r.txt"), "utf8")).toBe(
      "R-ONE",
    );
    expect(readFileSync(join(memberProject, SESSION, "old.txt"), "utf8")).toBe(
      "OLD",
    );
    expect(
      readFileSync(rollout(join(agentRoot(), "codex-home"), THREAD), "utf8"),
    ).toBe("ROLL");
    expect(
      readFileSync(
        join(agentRoot(), "apps", "data", basename(appDir), "db.json"),
        "utf8",
      ),
    ).toBe("APP");
    expect([...landed().values()]).not.toContain("OFFICE-ONLY");
    expect(staged.pins).toEqual([
      { agentId: a, sessionId: SESSION, root: memberRoot() },
    ]);
    staged.deleteOfficeCopies();
    for (const gone of [transcript, result, roll, appFile, kept])
      expect([gone, existsSync(gone)]).toEqual([gone, false]);
    expect(readFileSync(before, "utf8")).toBe("OLD");
    expect(readFileSync(swapped, "utf8")).toBe("S-TWO");
    expect(readFileSync(join(outside, "secret"), "utf8")).toBe("OFFICE-ONLY");
  });

  // MUTANT: only the office Codex homes searched (dies on the rollout in
  // Zoe's own CODEX_HOME).
  it("moves this agent's rollout from the old manager's Codex home, and not the other agent's", async () => {
    const zoeCodex = mkdtempSync(join(tmpdir(), "member-move-zoe-codex-"));
    scratch.push(zoeCodex);
    writeManagedUserEnv(zoe, { CODEX_HOME: zoeCodex });
    try {
      put(rollout(zoeCodex, THREAD), "A-ROLLOUT");
      put(rollout(ISOMUX_CODEX_HOME, THREAD_B), "B-ROLLOUT");
      setSessionClaudeConfigDir(a, THREAD, null);
      setSessionClaudeConfigDir(b, THREAD_B, null);
      const plan = planAgentMoveIn(
        { id: a, name: a, agentType: "codex", cwd: CWD },
        zoe,
        alice,
        [],
      );
      iso = await isolateMember(alice);
      await stageMemberMove(plan, runnerHost());
      const memberCodex = join(agentRoot(), "codex-home");
      expect(readFileSync(rollout(memberCodex, THREAD), "utf8")).toBe(
        "A-ROLLOUT",
      );
      expect(existsSync(rollout(memberCodex, THREAD_B))).toBe(false);
    } finally {
      removeManagedUserEnv(zoe);
    }
  });
});
