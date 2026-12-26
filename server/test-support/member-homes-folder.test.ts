// The folder of an agent at Folder or Web through the real HTTP server, where
// the folder is a member's home or a folder that a variable names: the office
// reads the managed variables, its own env, passwd and the member's runner
// (office-access-policy.ts folderRuleState). The lists themselves are in
// ../folder-rule-homes.test.ts, and what the rule does with them in
// ../agent-folder-rules.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { localAgentFs, type AgentFs } from "../agent-host.ts";
import { passwdHome } from "../locked-member-apps.ts";
import { forgetMemberOsUser, recordMemberOsUser } from "../member-os-users.ts";
import {
  managedOfficeEnvPath,
  removeManagedUserEnv,
  writeManagedOfficeEnv,
  writeManagedUserEnv,
} from "../user-env.ts";
import { getUserByName } from "../users.ts";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

// Protocol values: the refusal codes.
const REFUSED = { status: 422, code: "folder_not_allowed" };
const UNCHECKED = { status: 500, code: "policy_facts_invalid" };
const MADE = { status: 201, code: undefined };

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const step of undo.splice(0).reverse()) step();
  iso?.dispose();
  iso = null;
});

function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "member-homes-folder-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Morgan owns the office; Casey is a member with its room and no pack.
async function office() {
  const srv = (server = await startTestServer({
    fakeBackend: new FakeBackend(),
  }));
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Casey");
  const room = srv.agentManager.getRooms()[0].id;
  const send = async (
    session: string,
    method: string,
    path: string,
    body: unknown,
  ) => {
    const res = await srv.http(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      rawSessionId: session,
    });
    const answer = (await res.json().catch(() => null)) as {
      error?: { code?: string };
    } | null;
    return { status: res.status, code: answer?.error?.code };
  };
  const access = await send(
    owner.rawSessionId,
    "PUT",
    `/api/users/${member.username}/access`,
    { allowedRooms: [room], pack: null },
  );
  expect(access.status).toBe(200);
  let n = 0;
  return {
    srv,
    casey: (method: string, path: string, body: unknown) =>
      send(member.rawSessionId, method, path, body),
    caseyId: getUserByName(member.username)!.id,
    // A spawn at Folder, or at `access`.
    spawn: (
      who: "owner" | "casey",
      cwd: string,
      access: "folder" | "web" | "standard" = "folder",
    ) =>
      send(
        who === "owner" ? owner.rawSessionId : member.rawSessionId,
        "POST",
        "/api/agents",
        {
          name: `Agent ${++n}`,
          roomId: room,
          agentType: "claude",
          cwd,
          ...(access === "standard" ? {} : { access }),
        },
      ),
  };
}

describe("a Folder agent and a folder that a variable names", () => {
  // MUTANT: the rules read the server's env only, or the variables of the
  // agent's own manager only (Casey's folders refuse the owner's agent).
  it("is refused for a member's variable, an office variable and the server's own env", async () => {
    const o = await office();
    const folders = {
      memberClaude: freshFolder(),
      memberCodex: freshFolder(),
      memberOpenCode: freshFolder(),
      officeClaude: freshFolder(),
      officeCodex: freshFolder(),
      serverOpenCode: freshFolder(),
      // An office variable names another folder in its place.
      serverCodex: freshFolder(),
    };
    writeManagedUserEnv(o.caseyId, {
      CLAUDE_CONFIG_DIR: folders.memberClaude,
      CODEX_HOME: folders.memberCodex,
      OPENCODE_CONFIG_DIR: folders.memberOpenCode,
    });
    undo.push(() => removeManagedUserEnv(o.caseyId));
    writeManagedOfficeEnv({
      CLAUDE_CONFIG_DIR: folders.officeClaude,
      CODEX_HOME: folders.officeCodex,
    });
    undo.push(() => rmSync(managedOfficeEnvPath(), { force: true }));
    for (const [name, folder] of [
      ["OPENCODE_CONFIG_DIR", folders.serverOpenCode],
      ["CODEX_HOME", folders.serverCodex],
    ] as const) {
      const before = process.env[name];
      process.env[name] = folder;
      undo.push(() => {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
      });
    }
    const answers: Record<string, unknown> = {};
    for (const [name, folder] of Object.entries(folders))
      answers[name] = await o.spawn("owner", folder);
    expect(answers).toEqual(
      Object.fromEntries(Object.keys(folders).map((name) => [name, REFUSED])),
    );
    // Only the folder decides: another one passes, and so does Standard.
    expect(await o.spawn("owner", freshFolder())).toEqual(MADE);
    expect(await o.spawn("owner", folders.memberClaude, "standard")).toEqual(
      MADE,
    );
  });
});

describe("a Folder agent and the home of a member with their own OS user", () => {
  // A system account stands in for the member's OS user: the office only
  // looks its home up, and connects no runner.
  const daemonHome =
    process.platform === "linux" ? passwdHome("daemon", 1) : null;
  // MUTANT: the home asked from the member's host only, which has none
  // while the runner is not connected.
  it.skipIf(daemonHome === null)(
    "is refused at the home that passwd names while the runner is not connected",
    async () => {
      const o = await office();
      recordMemberOsUser(o.caseyId, { name: "daemon", uid: 1 });
      undo.push(() => forgetMemberOsUser(o.caseyId));
      for (const access of ["folder", "web"] as const)
        expect({
          access,
          ...(await o.spawn("owner", daemonHome!, access)),
        }).toEqual({ access, ...REFUSED });
      expect(await o.spawn("owner", freshFolder())).toEqual(MADE);
      expect(await o.spawn("owner", daemonHome!, "standard")).toEqual(MADE);
    },
  );

  // MUTANT: an unknown home read as "no home to protect".
  it("gets no answer in any folder while a member's home is not known", async () => {
    const o = await office();
    const folder = freshFolder();
    recordMemberOsUser(o.caseyId, { name: "isomux-no-such-user", uid: 4242 });
    undo.push(() => forgetMemberOsUser(o.caseyId));
    expect(await o.spawn("owner", folder)).toEqual(UNCHECKED);
    expect(await o.spawn("owner", folder, "standard")).toEqual(MADE);
  });

  it("is refused at the member's own home, where their Standard agents still work", async () => {
    const o = await office();
    iso = await isolateMember(o.caseyId);
    const skills = join(iso.home, ".claude", "skills");
    mkdirSync(skills, { recursive: true });
    expect({
      home: await o.spawn("casey", iso.home),
      tilde: await o.spawn("casey", "~"),
      engine: await o.spawn("casey", skills),
    }).toEqual({ home: REFUSED, tilde: REFUSED, engine: REFUSED });
    expect(await o.spawn("casey", "~", "standard")).toEqual(MADE);
  });

  // The runner of this member is recorded and connected, but nothing listens
  // on its socket. MUTANT: the rules never ask the member's runner, and
  // judge a folder the office cannot read as written.
  it.skipIf(process.getuid?.() === 0)(
    "gets no answer where the office cannot read and the member's runner is silent; an agent of another manager does",
    async () => {
      const o = await office();
      iso = await isolateMember(o.caseyId);
      const closed = join(iso.home, "closed");
      const project = join(closed, "project");
      mkdirSync(project, { recursive: true });
      chmodSync(closed, 0);
      undo.push(() => chmodSync(closed, 0o700));
      // The member's host sees the folder, as their runner does.
      const fs: AgentFs = {
        ...localAgentFs,
        stat: (path) => localAgentFs.stat(path === project ? iso!.home : path),
        enter: (path) =>
          localAgentFs.enter(path === project ? iso!.home : path),
      };
      (iso.member.host as { fs: AgentFs }).fs = fs;
      expect(await o.spawn("casey", project)).toEqual(UNCHECKED);
      expect(await o.spawn("owner", freshFolder())).toEqual(MADE);
      // Enabling condition: only the check at Folder stops it.
      expect(await o.spawn("casey", project, "standard")).toEqual(MADE);
    },
  );

  // The checks after the spawn. MUTANT: one of them does not say whose
  // runner to ask, and passes the folder.
  it.skipIf(process.getuid?.() === 0)(
    "gets no answer there either at a change of its folder or its access, and no session",
    async () => {
      const o = await office();
      iso = await isolateMember(o.caseyId);
      const closed = join(iso.home, "closed");
      const project = join(closed, "project");
      const other = join(closed, "other");
      for (const dir of [project, other]) mkdirSync(dir, { recursive: true });
      const inHome = (path: string) =>
        path === project || path === other ? iso!.home : path;
      (iso.member.host as { fs: AgentFs }).fs = {
        ...localAgentFs,
        stat: (path) => localAgentFs.stat(inHome(path)),
        enter: (path) => localAgentFs.enter(inHome(path)),
      };
      const idAt = (cwd: string) =>
        o.srv.agentManager.getAllAgents().find((a) => a.cwd === cwd)!.id;
      const sessionsOf = (id: string) =>
        o.srv.fakeBackend.sessions.filter((s) => s.opts.agentId === id).length;
      const say = (id: string) =>
        o.casey("POST", `/api/agents/${id}/messages`, { text: "hello" });
      const until = async (label: string, done: () => boolean) => {
        for (const end = Date.now() + 3_000; !done(); await Bun.sleep(5))
          if (Date.now() > end) throw new Error(`not in time: ${label}`);
      };

      const elsewhere = freshFolder();
      expect([
        await o.spawn("casey", project),
        await o.spawn("casey", other, "standard"),
        await o.spawn("casey", elsewhere),
      ]).toEqual([MADE, MADE, MADE]);
      const [settled, full, mover] = [project, other, elsewhere].map(idAt);
      chmodSync(closed, 0);
      undo.push(() => chmodSync(closed, 0o700));

      expect({
        access: await o.casey("PUT", `/api/agents/${full}/access`, {
          access: "folder",
        }),
        folder: await o.casey("PATCH", `/api/agents/${mover}`, {
          cwd: join(closed, "third"),
        }),
      }).toEqual({ access: UNCHECKED, folder: UNCHECKED });
      expect((await say(settled)).status).toBeLessThan(500);
      await until(
        "the refused start",
        () => o.srv.agentManager.getAgent(settled)?.state === "error",
      );
      expect(sessionsOf(settled)).toBe(0);
      // Enabling condition: with the folder open to the office it gets one.
      chmodSync(closed, 0o700);
      await say(settled);
      await until("a session", () => sessionsOf(settled) > 0);
    },
  );
});
