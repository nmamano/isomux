// The rings of asks through the real server (task e1479b89): which of an
// office's asks ring whose devices, and what a ring carries. When one rings
// is server/ask-rings.test.ts.
//
// Pins: the asks a member has as their own ring them, also one that rings
// nobody as a page does, but not the cards for lost MCP sign-ins and gone OpenCode models; a paged ask
// keeps its own alarm; one that is seen,
// that waits for its agent, or that is another member's stays silent; the
// default rings once, P0 always, and PATCH pager-settings changes it; a
// permission wait rings who started the turn, and is no finished turn.
//
// Every absence has a fence: a later ask that does ring.
//
// Seam: startTestServer() with a short ring delay and a stub webPushFetch.
// FakeBackend only, no push service.

import { afterEach, describe, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import * as managers from "../office-managers.ts";
import { MCP_SIGN_IN_OFFICE } from "../mcp-sign-in-lost.ts";
import {
  OPENCODE_KEY_OFFICE,
  OPENCODE_MODEL_OFFICE,
} from "../opencode-outages.ts";
import type { PushPayload } from "../web-push-delivery.ts";
import { browserDevice, decrypt } from "./web-push-receiver.ts";

// Long enough for the requests that must land before an ask is due.
const DELAY_MS = 250;

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, label: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

type Device = Awaited<ReturnType<typeof browserDevice>>;

// The pushes of a member up to the one with this tag. Not a count: asks that
// come due in one check make one ring.
async function untilRung(
  who: { payloads: () => Promise<PushPayload[]> },
  tag: string,
): Promise<PushPayload[]> {
  let got: PushPayload[] = [];
  const end = Date.now() + 3000;
  while (!got.some((p) => p.tag === tag)) {
    if (Date.now() > end)
      throw new Error(`no ${tag}, only: ${tagged(got).join(" ")}`);
    await sleep(10);
    got = await who.payloads();
  }
  return got;
}

async function world() {
  const calls: { url: string; body: Uint8Array<ArrayBuffer> }[] = [];
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({ storedSessionState: "durable" }),
    startServer: {
      askRingDelayMs: DELAY_MS,
      webPushFetch: async (url, init) => {
        calls.push({ url, body: init.body as Uint8Array<ArrayBuffer> });
        return new Response(null, { status: 201 });
      },
    },
  });
  server = srv;
  const [room] = srv.agentManager.getRooms();
  const call = async (
    method: string,
    path: string,
    auth: { bearer?: string; rawSessionId?: string },
    json?: unknown,
  ) => {
    const res = await srv.http(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      },
      rawSessionId: auth.rawSessionId,
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  };
  let devices = 0;
  // A member with one device; `rings` reads what it got.
  const withDevice = async (m: { username: string; rawSessionId: string }) => {
    const device: Device = await browserDevice(++devices);
    const auth = { rawSessionId: m.rawSessionId };
    const saved = await call(
      "POST",
      `/api/users/${m.username}/push-devices`,
      auth,
      {
        endpoint: device.input.endpoint,
        keys: { p256dh: device.input.p256dh, auth: device.input.auth },
      },
    );
    expect(saved.status).toBe(200);
    const payloads = (): Promise<PushPayload[]> =>
      Promise.all(
        calls
          .filter((c) => c.url === device.input.endpoint)
          .map((c) => decrypt(c.body, device)),
      );
    return {
      ...m,
      id: getUserByName(m.username)!.id,
      auth,
      payloads,
      count: () => calls.filter((c) => c.url === device.input.endpoint).length,
    };
  };
  const nil = await withDevice(await srv.seedOwner("Nil"));
  const patRaw = await srv.seedMember("Pat");
  updateUserById(getUserByName("Pat")!.id, { allowedRooms: [room.id] });
  const pat = await withDevice(patRaw);
  const asker = await srv.agentManager.spawn(
    "Asker",
    srv.workDir,
    "default",
    undefined,
    undefined,
    room.id,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
    undefined,
    nil.id,
  );
  if (!asker) throw new Error("spawn Asker failed");
  const open = async (json: Record<string, unknown>) => {
    const r = await call(
      "POST",
      `/api/agents/${asker.id}/asks`,
      { bearer: getAgentTokenRaw(asker.id)! },
      json,
    );
    expect(r.status).toBe(201);
    return (r.body as { id: string }).id;
  };
  const askRings = (who: { username: string; auth: object }, value: unknown) =>
    call("PATCH", `/api/users/${who.username}/pager-settings`, who.auth, {
      askRings: value,
    });
  return { srv, room, nil, pat, asker, call, open, askRings };
}

const tagged = (payloads: PushPayload[]) => payloads.map((p) => p.tag ?? "");

describe("the asks of an office", () => {
  it("rings a member for each open ask of theirs that waits for them, and for no other", async () => {
    const w = await world();
    for (const who of [w.nil, w.pat]) {
      const saved = await w.askRings(who, "every");
      expect(saved.status).toBe(200);
      expect((saved.body as { askRings: string }).askRings).toBe("every");
    }
    const pat = { member: w.pat.username };

    const paged = await w.open({ text: "Restart?", page: true, ...pat });
    const seen = await w.open({ text: "Seen?", ...pat });
    expect(
      (
        await w.call("POST", "/api/me/view/inbox-seen", w.pat.auth, {
          keys: [seen],
        })
      ).status,
    ).toBe(204);
    // Pat asks for other words: the ask waits for the agent.
    const rewrite = await w.open({ text: "Unclear?", ...pat });
    expect(
      (await w.call("POST", `/api/asks/${rewrite}/simplify`, w.pat.auth, {}))
        .status,
    ).toBe(204);
    const closed = await w.open({ text: "Closed?", ...pat });
    expect(
      (
        await w.call("POST", `/api/asks/${closed}/reply`, w.pat.auth, {
          text: "Yes",
        })
      ).status,
    ).toBe(204);
    // Answered with "and automate": the ask stays open for the agent's rule.
    const ruled = await w.open({ text: "Which one?", ...pat });
    expect(
      (
        await w.call("POST", `/api/asks/${ruled}/reply`, w.pat.auth, {
          text: "The first",
          automate: "Pick it yourself next time.",
        })
      ).status,
    ).toBe(204);
    // The office cards that never ring (tasks f4c08421 and 454d4d15).
    for (const office of [MCP_SIGN_IN_OFFICE, OPENCODE_MODEL_OFFICE])
      managers
        .officePager(managers.askStore!, office, { ring: false })
        .raise(w.pat.id, "k0", "mail needs a new sign-in", "");
    const officeAsk = (feature: string) =>
      managers
        .askStore!.listAll()
        .find(
          (e) => e.memberUserId === w.pat.id && e.office?.feature === feature,
        )!.id;
    const signIn = officeAsk(MCP_SIGN_IN_OFFICE.feature);
    const goneModel = officeAsk(OPENCODE_MODEL_OFFICE.feature);
    // The pager's ask that rings nobody as a page: it is an ask like others.
    managers
      .officePager(
        managers.askStore!,
        // The other OpenCode card does ring.
        OPENCODE_KEY_OFFICE,
        { ring: false },
      )
      .raise(w.pat.id, "k1", "A key is missing", "Save it.");
    const quiet = officeAsk(OPENCODE_KEY_OFFICE.feature);
    await untilRung(w.pat, `ring:${quiet}`);
    const room = await w.open({ text: "Anyone?", room: true });
    await sleep(20);
    const fence = await w.open({
      text: "Merge it?\nThe checks are green.",
      ...pat,
    });
    const got = await untilRung(w.pat, `ring:${fence}`);
    expect(tagged(got)[0]).toBe(`ask:${paged}:${w.pat.id}`);
    const rung = tagged(got).filter((t) => t.startsWith("ring:"));
    // The room's ask and the last one can come due in one check: one ring.
    expect(rung.filter((t) => t !== `ring:${room}`)).toEqual([
      `ring:${quiet}`,
      `ring:${fence}`,
    ]);
    for (const id of [paged, seen, rewrite, closed, ruled, signIn, goneModel])
      expect(rung).not.toContain(`ring:${id}`);

    const last = got.at(-1)!;
    expect(last.tag).toBe(`ring:${fence}`);
    expect(last.title).toBe("Merge it?");
    expect(last.body).toContain(w.room.name);
    expect(last.body).toContain("Asker");
    expect(last.url).toBe(`/inbox/asks/${fence}`);
    expect(last.open).toContain(`ring:${fence}`);

    // An owner sees Pat's asks as another member's: only the room's ask.
    expect(tagged(await untilRung(w.nil, `ring:${room}`))).toEqual([
      `ring:${room}`,
    ]);
  });

  it("rings once by default, and always for a P0 ask; a setting it does not know is refused", async () => {
    const w = await world();
    for (const value of ["loud", null])
      expect((await w.askRings(w.pat, value)).status).toBe(422);
    const pat = { member: w.pat.username };
    const first = await w.open({ text: "One?", priority: "P1", ...pat });
    await waitUntil(() => w.pat.count() === 1, "the first ring");
    const urgent = await w.open({ text: "Now?", priority: "P0", ...pat });
    await waitUntil(() => w.pat.count() === 2, "the P0 ring");
    expect(tagged(await w.pat.payloads())).toEqual([
      `ring:${first}`,
      `ring:${urgent}`,
    ]);
    // Silenced by the two before it, until the member picks the other way.
    const silent = await w.open({ text: "Two?", priority: "P1", ...pat });
    await sleep(DELAY_MS + 100);
    expect(w.pat.count()).toBe(2);
    expect((await w.askRings(w.pat, "every")).status).toBe(200);
    await waitUntil(() => w.pat.count() === 3, "the silenced ask's ring");
    expect((await w.pat.payloads())[2].tag).toBe(`ring:${silent}`);
  });
});

describe("an agent that waits for a permission answer", () => {
  it("rings who started the turn, and the finished turn pushes only when the turn ends", async () => {
    const w = await world();
    // Both members push this room's finished turns.
    for (const who of [w.nil, w.pat])
      expect(
        (
          await w.call("PUT", "/api/me/view/push-rooms", who.auth, {
            pushRooms: [w.room.id],
          })
        ).status,
      ).toBe(204);
    const say = (text: string) =>
      w.call("POST", `/api/agents/${w.asker.id}/messages`, w.pat.auth, {
        text,
      });
    expect((await say("go on")).status).toBe(200);
    await waitUntil(
      () => w.srv.fakeBackend.sessionForAgent(w.asker.id)?.sent.length === 1,
      "the turn",
    );
    const session = w.srv.fakeBackend.sessionForAgent(w.asker.id)!;
    session.push({
      kind: "approval_request",
      approvalId: "ap-1",
      toolName: "Bash",
      input: { command: "ls" },
    });
    await waitUntil(() => w.pat.count() > 0, "the ring");
    const [ring] = await w.pat.payloads();
    expect(ring.tag).toStartWith("ring:permission:");
    expect(ring.title).toContain("Asker");
    expect(ring.url).toBe("/inbox/asks");

    await say("1");
    await waitUntil(() => session.approvals.length === 1, "approved");
    session.completeTurn({ text: "done" });
    await waitUntil(() => w.pat.count() > 1, "the finished turn");
    expect(tagged(await w.pat.payloads()).slice(1)).toEqual([
      `turn-end:${w.asker.id}`,
    ]);
    expect(w.nil.count()).toBe(0);
  });
});
