// The three gap flags of Chat.tla's conformance block, read off a running
// office (the in-process test server). Each flag says what the code does
// today; when a fix lands, the flag no longer matches, this test goes red,
// and the spec must follow (the gap leaves KnownGaps).
//
// DELETE_REMOVES_FILE: after a delete, the post's file is no longer served,
// also not through a new post that names it, in a room chat and in a 1:1
// chat alike (one flag for both).
// DM_PUSH_NEEDS_LIVE_USER: an office-socket push skips a member whose user
// record is gone (wsPushAllowed), in the window of a removal before
// evictSessionsForUserId closes the member's sockets: a dm_* push, and the
// removal's own pushes to a removed owner.
// DM_WEB_PUSH_PACK_CUT: the web push of a new 1:1 message skips a recipient
// whose pack has no 1:1 chat area. An iPhone asks later, and then skips it too.

import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
  type TestSocket,
} from "../../server/test-support/harness.ts";
import {
  deleteUserById,
  getUserByName,
  setUserRoleById,
} from "../../server/users.ts";
import type { PhoneNewsRes } from "../../shared/contract-shapes.ts";
import type { MembersChatMessage } from "../../shared/types.ts";
import { parseConformanceBlock, str } from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "Chat.tla"), "utf8"),
);
const flag = (name: string): string => {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return str(value, name);
};
const TF = (b: boolean) => (b ? "T" : "F");

type Msg = Record<string, unknown>;
type Attachment = MembersChatMessage["attachments"][number];

let server: TestServer | null = null;
const sockets: TestSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  await server?.stop();
  server = null;
});

interface Member {
  session: string;
  name: string;
  id: string;
}

// An office: Nil owns it; Pau and Mia are members. pushed records each web
// push endpoint the server sent to.
async function office() {
  const pushed: string[] = [];
  const srv = await startTestServer({
    startServer: {
      webPushFetch: async (url) => {
        pushed.push(url);
        return new Response(null, { status: 201 });
      },
    },
  });
  server = srv;
  const m = (s: SeededIdentity): Member => ({
    session: s.rawSessionId,
    name: s.username,
    id: getUserByName(s.username)!.id,
  });
  const nil = m(await srv.seedOwner("Nil"));
  const pau = m(await srv.seedMember("Pau"));
  const mia = m(await srv.seedMember("Mia"));
  return { srv, pushed, nil, pau, mia };
}

async function call(
  srv: TestServer,
  who: Member,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await srv.http(path, {
    method,
    rawSessionId: who.session,
    ...(body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

async function upload(
  srv: TestServer,
  who: Member,
  base: string,
  name: string,
): Promise<Attachment> {
  const fd = new FormData();
  fd.append("files", new File(["secret bytes"], name, { type: "text/plain" }));
  const res = await srv.http(`${base}/uploads`, {
    method: "POST",
    body: fd,
    rawSessionId: who.session,
  });
  expect({ base, status: res.status }).toEqual({ base, status: 200 });
  return ((await res.json()) as { attachments: Attachment[] }).attachments[0];
}

const roomChat = "/api/rooms/lobby/chat";
const dmChat = (peer: string) => `/api/users/${encodeURIComponent(peer)}/chat`;

async function socketOf(srv: TestServer, who: Member): Promise<TestSocket> {
  const s = await srv.connectWs(who.session);
  sockets.push(s);
  await s.waitFor("full_state");
  return s;
}

describe("Chat.tla gap flags", () => {
  it("DELETE_REMOVES_FILE: a deleted post's file is no longer served, in a room chat and a 1:1 chat", async () => {
    const { srv, pau, mia } = await office();
    // The served status of a file after its post's delete, read by the
    // other member (who reaches the chat), per chat kind.
    const served: Record<string, boolean> = {};
    for (const [kind, writeBase, readBase] of [
      ["room", roomChat, roomChat],
      ["dm", dmChat(mia.id), dmChat(pau.id)],
    ] as const) {
      const file = await upload(srv, pau, writeBase, `${kind}-notes.txt`);
      const posted = await call(srv, pau, "POST", writeBase, {
        text: "see the file",
        attachments: [file],
      });
      expect({ kind, status: posted.status }).toEqual({ kind, status: 201 });
      const id = (posted.body as MembersChatMessage).id;
      const fileUrl = `${readBase}/files/${encodeURIComponent(file.filename)}`;
      // The enabling condition: before the delete, the reader gets the file.
      const before = await srv.http(fileUrl, { rawSessionId: mia.session });
      expect({ kind, status: before.status }).toEqual({ kind, status: 200 });
      expect(await before.text()).toBe("secret bytes");
      const del = await call(srv, pau, "DELETE", `${writeBase}/${id}`);
      expect({ kind, status: del.status }).toEqual({ kind, status: 204 });
      // The post is gone from the page.
      const page = await call(srv, mia, "GET", readBase);
      expect({
        kind,
        listed: (page.body as { messages: MembersChatMessage[] }).messages.some(
          (m) => m.id === id,
        ),
      }).toEqual({ kind, listed: false });
      const after = await srv.http(fileUrl, { rawSessionId: mia.session });
      // The file name is easy to guess: a new post that names it must not
      // bring the file back.
      const repost = await call(srv, mia, "POST", readBase, {
        text: "found it",
        attachments: [file],
      });
      const again = await srv.http(fileUrl, { rawSessionId: mia.session });
      served[kind] =
        after.status === 200 || (repost.status === 201 && again.status === 200);
    }
    // One flag for both chats: they must agree.
    expect(served.room).toBe(served.dm);
    expect(TF(!served.room)).toBe(flag("DELETE_REMOVES_FILE"));
  });

  it("DM_PUSH_NEEDS_LIVE_USER: in a removal's window a peer's 1:1 edit skips the removed member's socket", async () => {
    const { srv, pau, mia } = await office();
    const posted = await call(srv, pau, "POST", dmChat(mia.id), {
      text: "before",
    });
    expect(posted.status).toBe(201);
    const msgId = (posted.body as MembersChatMessage).id;
    const pauWs = await socketOf(srv, pau);
    const miaWs = await socketOf(srv, mia);

    // The removal's first part (office-users-routes.ts): deleteUserById drops
    // the record; the sockets stay open until evictSessionsForUserId, after
    // `await secretsChanged()`.
    expect(deleteUserById(mia.id)).toBe(true);

    // A lobby post in the window: room chat reads canAccess on the record,
    // so the removed member's socket must not get it.
    const lobby = await call(srv, pau, "POST", roomChat, { text: "lobby" });
    expect(lobby.status).toBe(201);
    // The peer's edit of their own message (allowed toward a removed peer).
    const edit = await call(srv, pau, "PATCH", `${dmChat(mia.id)}/${msgId}`, {
      text: "after removal",
    });
    expect(edit.status).toBe(200);
    // The enabling condition: the edit's push went out, to the editor's own
    // socket.
    const own = await pauWs.waitFor("dm_message");
    expect((own.message as MembersChatMessage).content).toBe("after removal");

    // The marker: any frame from the removed member's socket meets the
    // per-message recheck, which finds no record, answers session_expired
    // and closes the socket. Frames reach a socket in order, so once that
    // answer is there, a dm_message for the edit would be there before it.
    // The enabling condition: the socket was open through the edit.
    miaWs.send({ type: "set_focus", agentId: null });
    await miaWs.waitFor("session_expired", 3000);
    const reached = (miaWs.messages as Msg[]).some(
      (m) =>
        m.type === "dm_message" &&
        (m.message as MembersChatMessage | undefined)?.content ===
          "after removal",
    );
    // Room chat stays safe in the same window.
    expect(
      (miaWs.messages as Msg[]).filter((m) => m.type === "room_chat_message"),
    ).toEqual([]);
    expect(TF(!reached)).toBe(flag("DM_PUSH_NEEDS_LIVE_USER"));
  });

  it("DM_PUSH_NEEDS_LIVE_USER: the removal of an owner pushes nothing to the removed owner's open socket", async () => {
    const { srv, nil } = await office();
    // A second owner, so the removal strands nobody.
    const seeded = await srv.seedMember("Ona");
    const ona: Member = {
      session: seeded.rawSessionId,
      name: seeded.username,
      id: getUserByName(seeded.username)!.id,
    };
    expect(setUserRoleById(ona.id, "owner")).toBe(true);
    const nilWs = await socketOf(srv, nil);
    const onaWs = await socketOf(srv, ona);
    const nilMark = nilWs.messages.length;
    const onaMark = onaWs.messages.length;
    // Users-list pushes: users_list goes to all, users_admin_list and
    // removed_members to the owners.
    const listKinds = ["users_list", "users_admin_list", "removed_members"];
    const kindsAfter = (ws: TestSocket, mark: number) =>
      (ws.messages.slice(mark) as Msg[])
        .map((m) => String(m.type))
        .filter((t) => listKinds.includes(t));

    // The removal (office-users-routes.ts) deletes the record, pushes the
    // new lists, and only then, after `await secretsChanged()`, closes the
    // removed owner's sockets.
    const del = await call(
      srv,
      nil,
      "DELETE",
      `/api/users/${encodeURIComponent(ona.name)}`,
    );
    expect(del.status).toBe(204);
    // The enabling conditions: the removal's pushes went out (the other
    // owner gets them), and the removed owner's socket was open until the
    // eviction, which answers session_expired with ws.send.
    await onaWs.waitFor("session_expired", 3000);
    const deadline = Date.now() + 3000;
    while (
      kindsAfter(nilWs, nilMark).sort().join() !== [...listKinds].sort().join()
    ) {
      if (Date.now() > deadline) break;
      await Bun.sleep(10);
    }
    expect(kindsAfter(nilWs, nilMark).sort()).toEqual([...listKinds].sort());

    // Frames reach a socket in order: a push of the removal's lists to the
    // removed owner would be there before session_expired.
    const expiredAt = (onaWs.messages as Msg[]).findIndex(
      (m) => m.type === "session_expired",
    );
    expect(expiredAt).toBeGreaterThanOrEqual(onaMark);
    const reached = kindsAfter(onaWs, onaMark).sort();
    // Without the check every list reaches the removed owner, the owners'
    // lists too; with it, none does.
    expect({ reached, flag: flag("DM_PUSH_NEEDS_LIVE_USER") }).toEqual(
      flag("DM_PUSH_NEEDS_LIVE_USER") === "T"
        ? { reached: [], flag: "T" }
        : { reached: [...listKinds].sort(), flag: "F" },
    );
  });
  it("DM_WEB_PUSH_PACK_CUT: a new 1:1 message's web push skips a recipient whose pack has no 1:1 chats", async () => {
    const { srv, pushed, nil, pau, mia } = await office();
    // A real-shaped subscription key pair (the push itself goes to the stub).
    const keys = {
      p256dh:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    };
    const MIA = "https://web.push.apple.com/mia-phone";
    const NIL = "https://web.push.apple.com/nil-phone";
    for (const [who, endpoint] of [
      [mia, MIA],
      [nil, NIL],
    ] as const) {
      const r = await call(
        srv,
        who,
        "POST",
        `/api/users/${who.name}/push-devices`,
        {
          endpoint,
          keys,
        },
      );
      expect({ endpoint, status: r.status }).toEqual({ endpoint, status: 200 });
    }
    // Mia's iPhone gets the same messages, but only when it asks. With no
    // address, the office never wakes it.
    const secret = "s".repeat(43);
    const secretHash = createHash("sha256").update(secret).digest("base64url");
    const added = await call(srv, mia, "POST", "/api/me/push-phone", {
      secretHash,
    });
    expect(added.status).toBe(200);
    const phoneHears = async () => {
      const res = await srv.http("/phone-news", {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ have: [] }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as PhoneNewsRes).items.map((i) => i.body);
    };
    const waitPushes = async (n: number, label: string) => {
      const end = Date.now() + 3000;
      while (pushed.length < n) {
        if (Date.now() > end) throw new Error(`timed out: ${label}`);
        await Bun.sleep(5);
      }
    };
    // The enabling condition: with no pack, Pau's message pushes to Mia.
    expect(
      (await call(srv, pau, "POST", dmChat(mia.id), { text: "one" })).status,
    ).toBe(201);
    await waitPushes(1, "the push before the pack");
    expect(pushed).toEqual([MIA]);
    expect(await phoneHears()).toEqual(["one"]);

    // Nil gives Mia a pack without the 1:1 chat area.
    const room = srv.agentManager.getRooms()[0].id;
    const access = await call(
      srv,
      nil,
      "PUT",
      `/api/users/${mia.name}/access`,
      {
        allowedRooms: [room],
        pack: { areas: { membersChat: "write" }, agentCeiling: "chat" },
      },
    );
    expect(access.status).toBe(200);
    // The office still has the first message for the iPhone.
    const heard = await phoneHears();
    // Pau's next message to Mia, then a marker: Pau's message to Nil, who
    // has no pack. Once the marker's push is out, a push to Mia that was
    // queued before it has had the same time; a short grace covers the
    // order of the two sends.
    expect(
      (await call(srv, pau, "POST", dmChat(mia.id), { text: "two" })).status,
    ).toBe(201);
    expect(
      (await call(srv, pau, "POST", dmChat(nil.id), { text: "marker" })).status,
    ).toBe(201);
    const end = Date.now() + 3000;
    while (!pushed.includes(NIL)) {
      if (Date.now() > end) throw new Error("timed out: the marker's push");
      await Bun.sleep(5);
    }
    const grace = Date.now() + 300;
    const miaCount = () => pushed.filter((u) => u === MIA).length;
    while (miaCount() < 2 && Date.now() < grace) await Bun.sleep(5);
    const reached = miaCount() >= 2;
    expect(TF(!reached)).toBe(flag("DM_WEB_PUSH_PACK_CUT"));
    heard.push(...(await phoneHears()));
    expect(TF(heard.length === 0)).toBe(flag("DM_WEB_PUSH_PACK_CUT"));
  });
});
