// The access levels Read only and Work with agents show the chats (task
// e13063a0), through the real HTTP and WS server: a member gets the messages
// and the answers, and no owner's log comes with them. Then the levels that
// older versions stored in users.json and removed-members.json: a list that is
// an old level becomes the new one, once. The match itself is
// shared/pack-fit.test.ts; the default of company sign-in is in
// company-sign-in-access.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getUserByName } from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { startTerminalRecording } from "../terminal-recorder.ts";
import {
  LOGS_ON_OPEN_WS_PARAM,
  LOGS_ON_OPEN_WS_VALUE,
} from "../../shared/log-stream.ts";
import {
  MEMBER_PACK_PRESETS,
  parseMemberPack,
  type MemberPack,
} from "../../shared/pack-fit.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const { readOnly: READ, workWithAgents: WORK } = MEMBER_PACK_PRESETS;
const withChats = (pack: MemberPack): MemberPack => ({
  ...pack,
  areas: { ...pack.areas, logs: "read" },
});
// A level as the versions before stored it.
const old = ({ areas, ...rest }: MemberPack): MemberPack => {
  const { logs: _logs, ...before } = areas;
  return { ...rest, areas: before };
};
const CUSTOM: MemberPack = { ...old(WORK), agentCeiling: "chat" };

async function call(
  srv: TestServer,
  as: { session?: string; bearer?: string },
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await srv.http(path, {
    method,
    headers: {
      ...(as.bearer ? { Authorization: `Bearer ${as.bearer}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    rawSessionId: as.session,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let error: { code?: string; area?: string } = {};
  try {
    error = (JSON.parse(text) as { error?: typeof error }).error ?? {};
  } catch {
    // No JSON body.
  }
  return { status: res.status, text, error };
}

async function setLevel(
  srv: TestServer,
  owner: string,
  username: string,
  pack: MemberPack,
) {
  const res = await call(
    srv,
    { session: owner },
    "PUT",
    `/api/users/${username}/access`,
    { allowedRooms: [srv.agentManager.getRooms()[0].id], pack },
  );
  expect(res.status).toBe(200);
  // The mark is the file's own, never the wire's.
  expect(res.text).not.toContain("packVersion");
}

const packOf = (username: string) => getUserByName(username)?.pack;

describe.each([
  // The stop of their agents, and who writes in the chat.
  ["Read only", READ, "chat", "Morgan"],
  ["Work with agents", WORK, "office", "Casey"],
] as const)("a member at %s", (_name, level, access, writer) => {
  async function office() {
    const srv = (server = await startTestServer({
      fakeBackend: new FakeBackend({
        storedSessionState: "durable",
        session: {
          onSend: (_t, _a, s) => s.completeTurn({ text: "All is well." }),
        },
      }),
    }));
    const owner = (await srv.seedOwner("Morgan")).rawSessionId;
    const casey = await srv.seedMember("Casey");
    await setLevel(srv, owner, casey.username, level);
    const spawn = async (name: string) => {
      const agent = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        srv.agentManager.getRooms()[0].id,
        undefined,
        undefined,
        undefined,
        casey.username,
        "claude",
        undefined,
        getUserByName(casey.username)!.id,
      );
      if (!agent) throw new Error(`spawn failed: ${name}`);
      const res = await call(
        srv,
        { session: owner },
        "PUT",
        `/api/agents/${agent.id}/access`,
        { access },
      );
      expect(res.status).toBe(200);
      return agent;
    };
    return { srv, owner, casey: casey.rawSessionId, spawn };
  }

  it("sees in an agent's chat the message and the answer, live and when the chat opens again", async () => {
    const o = await office();
    const agent = await o.spawn("Helper");
    const connect = async (requestId: string) => {
      const sock = await o.srv.connectWs(o.casey, {
        query: `${LOGS_ON_OPEN_WS_PARAM}=${LOGS_ON_OPEN_WS_VALUE}`,
      });
      await sock.waitFor("log_replay_complete");
      sock.send({ type: "open_log", agentId: agent.id, requestId });
      await sock.waitFor("log_open_done", 3000).catch(() => {
        throw new Error("the chat did not open: no log_open_done");
      });
      return sock;
    };
    const chat = (sock: Awaited<ReturnType<typeof connect>>) =>
      (
        sock.messages as {
          type: string;
          entry?: { kind: string; content: string };
        }[]
      )
        .filter((m) => m.type === "log_entry")
        .map((m) => `${m.entry!.kind}: ${m.entry!.content}`)
        .filter((line) => /^(user_message|text): /.test(line));
    const both = ["user_message: How is it going?", "text: All is well."];

    const live = await connect("r1");
    expect(chat(live)).toEqual([]);
    const send = (session: string, text: string) =>
      call(o.srv, { session }, "POST", `/api/agents/${agent.id}/messages`, {
        text,
      });
    if (writer === "Morgan") {
      // Casey reads the chat and still cannot write in it.
      const { status, error } = await send(o.casey, "Not sent");
      expect({ status, area: error.area }).toEqual({
        status: 403,
        area: "agents",
      });
    }
    const sent = await send(
      writer === "Casey" ? o.casey : o.owner,
      "How is it going?",
    );
    expect(sent.status).toBe(200);
    const deadline = Date.now() + 3000;
    while (chat(live).length < both.length && Date.now() < deadline)
      await Bun.sleep(10);
    expect(chat(live)).toEqual(both);
    expect(chat(await connect("r2"))).toEqual(both);
  }, 30_000);

  it("reads no audit log and no terminal recording, and their agent reads no chat of another agent", async () => {
    const o = await office();
    const helper = await o.spawn("Helper");
    const other = await o.spawn("Other");
    const recording = startTerminalRecording({
      agentId: other.id,
      cols: 80,
      rows: 24,
      startedBy: { kind: "member", id: "m1", name: "Morgan" },
      root: o.srv.stateRoot,
    });
    recording.output("$ ls\r\n");
    await recording.close();

    // The level does give the area of these routes.
    const logs = `/api/agents/${other.id}/logs`;
    const casey = { session: o.casey };
    expect((await call(o.srv, casey, "GET", logs)).status).toBe(200);
    for (const path of [
      "/api/audit-log",
      "/api/terminal-recordings",
      `/api/terminal-recordings/${recording.id}`,
    ]) {
      const owner = await call(o.srv, { session: o.owner }, "GET", path);
      expect({ path, status: owner.status }).toEqual({ path, status: 200 });
      const { status, error } = await call(o.srv, casey, "GET", path);
      // No area: the owner check refuses, not the level's list.
      expect({ path, status, code: error.code, area: error.area }).toEqual({
        path,
        status: 403,
        code: "forbidden",
        area: undefined,
      });
    }

    const bearer = getAgentTokenRaw(helper.id)!;
    const { status, error } = await call(o.srv, { bearer }, "GET", logs);
    expect({ status, area: error.area }).toEqual({ status: 403, area: "logs" });
  }, 30_000);
});

describe("the levels that an older version stored", () => {
  type StoredUser = { name: string; pack?: unknown; packVersion?: unknown };
  // As a version before packVersion wrote it.
  const older = (user: StoredUser, pack: MemberPack) => {
    delete user.packVersion;
    user.pack = pack;
  };

  it("in users.json: an old level becomes the new one, once; a Custom level and a list that an owner sets later stay", async () => {
    const before = await startTestServer();
    server = before;
    const owner = (await before.seedOwner("Morgan")).rawSessionId;
    const at: Record<string, string> = {};
    for (const name of ["Casey", "Robin", "Dana"]) {
      at[name] = (await before.seedMember(name)).username;
      await setLevel(before, owner, at[name], WORK);
    }
    const file = join(before.stateRoot, "users.json");
    const stored = () =>
      JSON.parse(readFileSync(file, "utf8")) as Record<string, StoredUser>;
    const named = (all: Record<string, StoredUser>, name: string) =>
      Object.values(all).find((u) => u.name === name)!;
    let srv = (server = await before.restart({
      beforeBoot: () => {
        const all = stored();
        older(named(all, at.Casey), old(WORK));
        older(named(all, at.Robin), old(READ));
        older(named(all, at.Dana), CUSTOM);
        writeFileSync(file, JSON.stringify(all));
      },
    }));
    const packs = () => [packOf(at.Casey), packOf(at.Robin), packOf(at.Dana)];
    expect(packs()).toEqual([withChats(WORK), withChats(READ), CUSTOM]);
    // An older server still reads the record: it takes a pack with these two
    // keys only, and drops any other, which is full access.
    const casey = named(stored(), at.Casey);
    expect(parseMemberPack(casey.pack)).toEqual(withChats(WORK));
    expect(casey.packVersion).toBe(2);

    await setLevel(srv, owner, at.Casey, old(WORK));
    await setLevel(srv, owner, at.Dana, old(READ));
    srv = server = await srv.restart();
    expect(packs()).toEqual([old(WORK), withChats(READ), old(READ)]);
  }, 30_000);

  it("in removed-members.json: the same after a restore, also when another removal wrote the file in between", async () => {
    const before = await startTestServer();
    server = before;
    const owner = (await before.seedOwner("Morgan")).rawSessionId;
    const ids: Record<string, string> = {};
    const at: Record<string, string> = {};
    const remove = async (srv: TestServer, name: string) => {
      const res = await call(
        srv,
        { session: owner },
        "DELETE",
        `/api/users/${at[name]}`,
      );
      expect(res.status).toBe(204);
    };
    for (const [name, pack] of [
      ["Casey", WORK],
      ["Dana", WORK],
      // Removed by this version, at the old list by an owner's choice.
      ["Evan", old(READ)],
      ["Fran", WORK],
    ] as const) {
      at[name] = (await before.seedMember(name)).username;
      ids[name] = getUserByName(at[name])!.id;
      await setLevel(before, owner, at[name], pack);
    }
    for (const name of ["Casey", "Dana", "Evan"]) await remove(before, name);
    const file = join(before.stateRoot, "removed-members.json");
    let srv = (server = await before.restart({
      beforeBoot: () => {
        const all = JSON.parse(readFileSync(file, "utf8")) as Record<
          string,
          { user: StoredUser; packVersion?: unknown }
        >;
        for (const [name, pack] of [
          ["Casey", old(WORK)],
          ["Dana", CUSTOM],
        ] as const) {
          delete all[ids[name]].packVersion;
          older(all[ids[name]].user, pack);
        }
        writeFileSync(file, JSON.stringify(all));
      },
    }));
    const list = await call(
      srv,
      { session: owner },
      "GET",
      "/api/removed-members",
    );
    expect(list.text).toContain(ids.Casey);
    expect(list.text).not.toContain("packVersion");

    await remove(srv, "Fran");
    srv = server = await srv.restart();
    for (const name of ["Casey", "Dana", "Evan"]) {
      const res = await call(
        srv,
        { session: owner },
        "POST",
        `/api/removed-members/${ids[name]}/restore`,
        {},
      );
      expect({ name, status: res.status }).toEqual({ name, status: 200 });
      expect(res.text).not.toContain("packVersion");
    }
    const packs = () => [packOf(at.Casey), packOf(at.Dana), packOf(at.Evan)];
    expect(packs()).toEqual([withChats(WORK), CUSTOM, old(READ)]);
    server = await srv.restart();
    expect(packs()).toEqual([withChats(WORK), CUSTOM, old(READ)]);
  }, 30_000);
});
