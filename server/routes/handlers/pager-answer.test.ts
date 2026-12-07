// A page (a paged ask with an agent) and a member's answer on its way (task
// 41d23a98). The pager is a second writer of the ask: a raise with the same
// key re-raises the open page (new text), and a resolve closes it. While a
// member's answer is being delivered, the raise opens a new page instead, so
// the answer closes the text it answered and the new text waits for its own
// answer; and a resolve is 409 ask_busy, so the answer is not taken after
// the page was withdrawn. The delivery is held open here, which the office's
// own delivery gives no step for (see server/routes/handlers/asks.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { askHandlers, type AsksDeps } from "./asks.ts";
import { pagerHandlers } from "./pager.ts";
import { createAskStore } from "../../asks.ts";
import { createAskHistory } from "../../ask-history.ts";
import { openOfficeDatabase } from "../../audit-store.ts";
import type { RouteHandlerContext } from "../executor.ts";
import { type Identity } from "../../identity/index.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import {
  userCapabilities,
  agentCapabilities,
  appCapabilities,
} from "../../policy/capabilities.ts";

const dirs: string[] = [];
const dbs: { close(): void }[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const member: Identity = {
  scope: "user",
  userId: "u1",
  role: "member",
  capabilities: userCapabilities(),
};
const agent: Identity = {
  scope: "agent",
  userId: "u1",
  agentId: "a1",
  role: "member",
  capabilities: agentCapabilities(false),
};
const app: Identity = {
  scope: "app",
  userId: "u1",
  role: "member",
  appName: "board",
  capabilities: appCapabilities(null),
};

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "isomux-pager-answer-"));
  dirs.push(dir);
  const db = openOfficeDatabase(join(dir, "office.sqlite"));
  dbs.push(db);
  const history = createAskHistory(db);
  const store = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
    history,
    audienceIds: (entry) => (entry.memberUserId ? [entry.memberUserId] : []),
  });
  // Each delivery: the prompt the agent reads with it, and its settle.
  const read: string[] = [];
  const held: Array<(result: UserSendAcceptance) => void> = [];
  const deps: AsksDeps = {
    store,
    history,
    agent: () => ({ roomId: "r1", managerUserId: "u1" }),
    app: () => ({ createdAt: 1, ownerUserId: "u1", targetAgentId: "a1" }),
    memberByName: () => null,
    memberName: () => "pat",
    memberCanSeeRoom: () => true,
    memberRoomHidden: () => false,
    roomMemberIds: () => [],
    isOfficeOwner: () => false,
    canReadAgentLogs: () => false,
    steps: {
      check: () => {
        throw new Error("unused");
      },
      isStepDone: () => {
        throw new Error("unused");
      },
    },
    affordances: {
      checkCommand: () => ({ ok: true }) as never,
      probeEditFile: async () => null,
      probeReadFile: async () => null,
      copyReadFile: async () => null,
      serveInPlace: async () => null,
    },
    filePath: () => null,
    contentTypeFor: () => "application/octet-stream",
    untrustedFileHeaders: () => ({}),
    deliver: (_identity, entry) => {
      read.push(entry.prompt);
      return new Promise((resolve) => held.push(resolve));
    },
  };
  const asks = askHandlers(deps);
  const pager = pagerHandlers({
    asks: store,
    history,
    audience: {
      isOfficeOwner: () => false,
      agentRoomId: () => "r1",
      canSeeRoom: () => true,
      roomHidden: () => false,
      roomMemberIds: () => ["u1"],
      agentManagerId: () => "u1",
    },
    compat: {
      agent: () => ({ name: "Scout", roomId: "r1" }),
      app: () => ({ registrationGen: 1, roomId: "r1" }),
      memberName: () => "pat",
    },
    accessibleRoomIds: () => new Set(["r1"]),
    agentSource: () => ({ managerUserId: "u1" }),
    appSource: () => ({
      createdAt: 1,
      ownerUserId: "u1",
      targetAgentId: "a1",
    }),
  });
  const ctx = (
    identity: Identity,
    params: Record<string, string>,
    body: unknown,
  ): RouteHandlerContext => ({
    identity,
    params,
    body,
    rawBody: "",
    query: new URLSearchParams(),
    req: new Request("http://localhost/"),
    ...(identity.scope === "agent" ? { agentId: identity.agentId } : {}),
  });
  type Result = Awaited<ReturnType<(typeof pager)[string]>>;
  const show = (r: Result) =>
    r.kind === "error"
      ? `${r.status} ${r.code}`
      : r.kind === "json"
        ? `json ${r.status ?? 200}`
        : r.kind;
  // A raise: its outcome and the page id it names.
  const raise = async (
    identity: Identity,
    fields: { title: string; key: string },
  ) => {
    const r = await pager[
      identity.scope === "app" ? "pager.appRaise" : "pager.raise"
    ](ctx(identity, {}, fields));
    return {
      outcome: show(r),
      pageId: r.kind === "json" ? (r.body as { id: string }).id : null,
    };
  };
  const reply = async (askId: string, text: string) =>
    show(await asks["asks.reply"](ctx(member, { askId }, { text })));
  const resolve = async (identity: Identity, pageId: string) =>
    show(await pager["pager.resolve"](ctx(identity, { id: pageId }, {})));
  const appResolve = async (body: Record<string, unknown>) =>
    show(await pager["pager.appResolve"](ctx(app, {}, body)));
  // The ask behind a page, open or closed: its prompt and how it closed.
  const page = (pageId: string) => {
    const open = store.findPaged(pageId);
    if (open) return { prompt: open.prompt, closed: null };
    const record = history.getByPageId(pageId);
    return record
      ? { prompt: record.entry.prompt, closed: record.closure.outcome }
      : null;
  };
  return { store, read, held, raise, reply, resolve, appResolve, page };
}

describe("a page whose member's answer is on its way (task 41d23a98)", () => {
  for (const [label, identity] of [
    ["an agent's raise", agent],
    ["an app's raise", app],
  ] as const)
    it(`${label} with the same key opens a new page; the answer closes the old one with the text it answered`, async () => {
      const t = rig();
      const first = await t.raise(identity, {
        title: "Disk full",
        key: "disk",
      });
      expect(first.outcome).toBe("json 201");
      const askId = t.store.findPaged(first.pageId!)!.id;
      const answer = t.reply(askId, "Cleaning up");
      await Promise.resolve();
      // The enabling state: the answer is being delivered.
      expect(t.read).toEqual(["Disk full"]);

      const again = await t.raise(identity, {
        title: "Disk full again",
        key: "disk",
      });
      expect(again.outcome).toBe("json 201");
      expect(again.pageId).not.toBe(first.pageId);
      expect(t.page(first.pageId!)).toEqual({
        prompt: "Disk full",
        closed: null,
      });

      t.held[0]({ ok: true });
      expect(await answer).toBe("noContent");
      expect({
        old: t.page(first.pageId!),
        fresh: t.page(again.pageId!),
        read: t.read,
      }).toEqual({
        old: { prompt: "Disk full", closed: "replied" },
        fresh: { prompt: "Disk full again", closed: null },
        read: ["Disk full"],
      });
    });

  it("a raise with the same key while no answer is on its way still re-raises the open page", async () => {
    const t = rig();
    const first = await t.raise(agent, { title: "Disk full", key: "disk" });
    const again = await t.raise(agent, {
      title: "Disk full again",
      key: "disk",
    });
    expect([again.outcome, again.pageId]).toEqual(["json 200", first.pageId]);
    expect(t.page(first.pageId!)).toEqual({
      prompt: "Disk full again",
      closed: null,
    });
  });

  for (const [label, close] of [
    ["the agent's resolve", "agent"],
    ["the member's resolve", "member"],
    ["the app's resolve by id", "appId"],
    ["the app's resolve by key", "appKey"],
  ] as const)
    it(`${label} is 409 ask_busy; the answer then closes the page as replied`, async () => {
      const t = rig();
      const raiser = close === "agent" || close === "member" ? agent : app;
      const first = await t.raise(raiser, { title: "Disk full", key: "disk" });
      const pageId = first.pageId!;
      const askId = t.store.findPaged(pageId)!.id;
      const answer = t.reply(askId, "Cleaning up");
      await Promise.resolve();
      expect(t.read).toEqual(["Disk full"]);

      const refused =
        close === "agent"
          ? await t.resolve(agent, pageId)
          : close === "member"
            ? await t.resolve(member, pageId)
            : await t.appResolve(
                close === "appId" ? { id: pageId } : { key: "disk" },
              );
      expect(refused).toBe("409 ask_busy");
      expect(t.page(pageId)).toEqual({ prompt: "Disk full", closed: null });

      t.held[0]({ ok: true });
      expect(await answer).toBe("noContent");
      expect(t.page(pageId)).toEqual({
        prompt: "Disk full",
        closed: "replied",
      });
    });
});
