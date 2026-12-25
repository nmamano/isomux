// Phase 3a slice 3a.3a - agent self-affordances on the unified REST surface
// (opIds agents.readFile / diff / editFile / terminalCommand).
//
// The agent-scope analogue of the cron RUN-affordances: AGENT bearer
// (`self:affordance` + agentParamMustEqualTokenAgent), so an agent acts ONLY on
// its OWN chat. What this freezes:
//   - AGENT-bearer happy paths surface the file-view / edit-request /
//     terminal-command / diff card into the agent's chat as a normal `log_entry`.
//   - That log_entry rides the NORMAL room-ACL projection (routeAgentEvent), NOT
//     a raw broadcast: a member without access to the agent's room never sees it.
//   - The central idempotency layer applies to these side-effecting log emitters.
//   - Cross-agent / unknown `:id` is 403 (token binds the agent), a USER cookie is
//     403 (no self:affordance), and no identity is 401.
//   - The legacy loopback /agents/:id/* affordance paths were DELETED in the
//     loopback-bypass removal milestone; that they now fail closed is covered by
//     routes-affordances.test.ts. These /api routes are the sole surface.
//
// Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { ExtensionBrowserSessions } from "../browser-extension-session.ts";
import { writeFileSync, chmodSync, readFileSync } from "fs";
import { basename, isAbsolute, join } from "path";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import type { AgentInfo, LogEntry } from "../../shared/types.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(
  pred: () => boolean,
  timeoutMs = 2000,
  label = "cond",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(10);
  }
}

async function spawnAgent(
  srv: TestServer,
  name: string,
  roomId: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

interface Res {
  status: number;
  body: {
    ok?: boolean;
    error?: { code?: string; dialogs?: unknown };
    [k: string]: unknown;
  };
}
async function affordance(
  srv: TestServer,
  agentId: string,
  action: string,
  body: unknown,
  opts: {
    bearer?: string;
    rawSessionId?: string;
    idempotencyKey?: string;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.bearer) headers["Authorization"] = `Bearer ${opts.bearer}`;
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  const res = await srv.http(`/api/agents/${agentId}/${action}`, {
    method: "POST",
    headers,
    rawSessionId: opts.rawSessionId,
    body: JSON.stringify(body),
  });
  let parsed: Res["body"] = {};
  try {
    parsed = (await res.json()) as Res["body"];
  } catch {
    parsed = {};
  }
  return { status: res.status, body: parsed };
}

function countLog(
  sock: TestSocket,
  agentId: string,
  kind: LogEntry["kind"],
  contains?: string,
): number {
  return sock.messages.filter((m) => {
    const msg = m as { type?: string; entry?: LogEntry };
    return (
      msg.type === "log_entry" &&
      msg.entry?.agentId === agentId &&
      msg.entry?.kind === kind &&
      (contains === undefined || msg.entry.content.includes(contains))
    );
  }).length;
}

describe("routes/agent-affordances REST: AGENT bearer happy paths + room-ACL projection", () => {
  it("read-file: 200 + a file-view log_entry that rides room-ACL - owner sees it, a no-access member does NOT", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mallory"); // fresh member: allowedRooms []
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id);
    if (!token) throw new Error("agent token not minted on spawn");
    writeFileSync(join(srv.workDir, "report.txt"), "hi there");

    const ownerSock = await srv.connectWs(owner.rawSessionId);
    const memberSock = await srv.connectWs(member.rawSessionId);

    const r = await affordance(
      srv,
      agent.id,
      "read-file",
      { path: "report.txt" },
      { bearer: token },
    );
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);

    // Owner (room access by owner-rule) receives the affordance log_entry...
    await waitUntil(
      () => countLog(ownerSock, agent.id, "file-view") >= 1,
      2000,
      "owner sees file-view",
    );
    // ...and the restricted member does NOT (proves room-ACL projection, not a
    // raw broadcast). ping/pong barrier: any broadcast would have been ws.send'd
    // before this ping, so pong implies it already arrived if it were going to.
    memberSock.send({ type: "ping" });
    await memberSock.waitFor("pong");
    expect(countLog(memberSock, agent.id, "file-view")).toBe(0);
  });

  it("edit-file existing -> 200 + edit-request log_entry", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    writeFileSync(join(srv.workDir, "edit-me.txt"), "content");
    const sock = await srv.connectWs(owner.rawSessionId);
    const r = await affordance(
      srv,
      agent.id,
      "edit-file",
      { path: "edit-me.txt" },
      { bearer: token },
    );
    expect(r.status).toBe(200);
    await waitUntil(
      () => countLog(sock, agent.id, "edit-request") >= 1,
      2000,
      "edit-request",
    );
  });

  it("terminal-command single-line -> 200 + terminal-command log_entry", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const sock = await srv.connectWs(owner.rawSessionId);
    const r = await affordance(
      srv,
      agent.id,
      "terminal-command",
      { command: "bun test" },
      { bearer: token },
    );
    expect(r.status).toBe(200);
    await waitUntil(
      () => countLog(sock, agent.id, "terminal-command") >= 1,
      2000,
      "terminal-command",
    );
  });

  it("diff non-repo cwd -> 200 + the not-a-repository system log_entry", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    // The agent cwd is the throwaway temp stateRoot, not a git repo.
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const sock = await srv.connectWs(owner.rawSessionId);
    const r = await affordance(srv, agent.id, "diff", {}, { bearer: token });
    expect(r.status).toBe(200);
    await waitUntil(
      () =>
        countLog(
          sock,
          agent.id,
          "system",
          translatorFor("en").t("systemEntries.diffNotRepo", {
            path: srv.workDir,
          }),
        ) >= 1,
      2000,
      "diff non-repo system entry",
    );
  });
});

describe("routes/agent-affordances REST: validation + manager-error mapping", () => {
  it("read-file missing path -> 400", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const r = await affordance(
      srv,
      agent.id,
      "read-file",
      {},
      { bearer: token },
    );
    expect(r.status).toBe(400);
  });

  it("terminal-command missing command -> 400; multiline -> 400 (mapped from the manager result)", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    expect(
      (
        await affordance(
          srv,
          agent.id,
          "terminal-command",
          {},
          { bearer: token },
        )
      ).status,
    ).toBe(400);
    // Multiline is rejected by the MANAGER (single-line check); the handler maps
    // that 400 1:1 - proving it doesn't only catch the missing-command case.
    const multi = await affordance(
      srv,
      agent.id,
      "terminal-command",
      { command: "echo a\necho b" },
      { bearer: token },
    );
    expect(multi.status).toBe(400);
  });
});

describe("routes/agent-affordances REST: preview-url (task dcfd5a97)", () => {
  // A fake shell-script "browser" (via ISOMUX_PREVIEW_BROWSER) writes a valid
  // PNG to the --screenshot path, so the FULL production path - handler →
  // manager → preview-capture spawn → savePersistedFile → file-view log_entry -
  // runs without Chrome. Deeper engine coverage (timeouts, kills, validation
  // matrix) lives in preview-capture.test.ts.
  function fakeBrowserScript(srv: TestServer): string {
    const p = join(srv.stateRoot, "fake-browser.sh");
    writeFileSync(
      p,
      `#!/bin/sh
out=""
for a in "$@"; do case "$a" in --screenshot=*) out="\${a#--screenshot=}";; esac; done
printf '\\211PNG\\r\\n\\032\\n' > "$out"
printf 'IHDRfakepixels' >> "$out"
printf '\\0\\0\\0\\0IEND\\256B\\140\\202' >> "$out"
`,
    );
    chmodSync(p, 0o755);
    return p;
  }

  it("happy path: 200 + file-view log_entry whose content is the sanitized URL caption", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const sock = await srv.connectWs(owner.rawSessionId);

    // Local target for the pre-flight reachability fetch.
    const target = Bun.serve({
      port: 0,
      fetch: () => new Response("<h1>hi</h1>"),
    });
    const prevEnv = process.env.ISOMUX_PREVIEW_BROWSER;
    process.env.ISOMUX_PREVIEW_BROWSER = fakeBrowserScript(srv);
    try {
      const url = `http://127.0.0.1:${target.port}/dash?secret=X`;
      const r = await affordance(
        srv,
        agent.id,
        "preview-url",
        { url, viewport: { width: 800, height: 600 }, wait: 250 },
        { bearer: token },
      );
      expect(r.status).toBe(200);
      // Task 3837820d: the response names the saved PNG, as a screenshot's does.
      expect(r.body).toEqual({ ok: true, path: expect.any(String) });
      const path = r.body.path as string;
      expect(isAbsolute(path)).toBe(true);
      expect(readFileSync(path).subarray(0, 4).toString("latin1")).toBe(
        "\x89PNG",
      );
      // Caption = origin + pathname, query stripped.
      const caption = `http://127.0.0.1:${target.port}/dash`;
      await waitUntil(
        () => countLog(sock, agent.id, "file-view", caption) >= 1,
        2000,
        "preview file-view with caption",
      );
      const card = sock.messages
        .map((m) => (m as { entry?: LogEntry }).entry)
        .find((e) => e?.kind === "file-view" && e.content === caption);
      expect(card?.attachments?.map((a) => a.filename)).toEqual([
        basename(path),
      ]);
    } finally {
      if (prevEnv === undefined) delete process.env.ISOMUX_PREVIEW_BROWSER;
      else process.env.ISOMUX_PREVIEW_BROWSER = prevEnv;
      await target.stop(true);
    }
  });

  it("an authenticated agent can preview the office host through the same capture path", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const agent = await spawnAgent(
      srv,
      "Worker",
      srv.agentManager.getRooms()[0].id,
    );
    const previous = process.env.ISOMUX_PREVIEW_BROWSER;
    process.env.ISOMUX_PREVIEW_BROWSER = fakeBrowserScript(srv);
    try {
      const result = await affordance(
        srv,
        agent.id,
        "preview-url",
        { url: srv.baseUrl + "/" },
        { bearer: getAgentTokenRaw(agent.id)! },
      );
      expect(result.status).toBe(200);
      expect(result.body.ok).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ISOMUX_PREVIEW_BROWSER;
      else process.env.ISOMUX_PREVIEW_BROWSER = previous;
    }
  });

  it("missing url -> 400; embedded credentials -> 400 invalid_request", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;

    const missing = await affordance(
      srv,
      agent.id,
      "preview-url",
      {},
      { bearer: token },
    );
    expect(missing.status).toBe(400);

    // Syntax-only validation (the local/private-only host policy was dropped
    // in task fb02f521): embedded credentials are rejected BEFORE any network
    // work, so this stays hermetic.
    const withCreds = await affordance(
      srv,
      agent.id,
      "preview-url",
      { url: "http://user:pw@127.0.0.1:3000/" },
      { bearer: token },
    );
    expect(withCreds.status).toBe(400);
    expect(withCreds.body.error?.code).toBe("invalid_request");
  });
});

describe("routes/agent-affordances REST: browser (task 9b174a6a)", () => {
  // The route, its gate, and its validation. These stop before a real Chrome;
  // browser-actions.test.ts and browser-extension-session*.test.ts cover the
  // action engine.

  it("rejects a missing or unknown action -> 400", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;

    const missing = await affordance(
      srv,
      agent.id,
      "browser",
      {},
      {
        bearer: token,
      },
    );
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe("invalid_request");

    const unknown = await affordance(
      srv,
      agent.id,
      "browser",
      { action: "evaluate" },
      { bearer: token },
    );
    expect(unknown.status).toBe(400);
    expect(unknown.body.error?.code).toBe("invalid_request");
  });

  it("the close action succeeds when the agent holds no context", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const r = await affordance(
      srv,
      agent.id,
      "browser",
      { action: "close" },
      { bearer: token },
    );
    expect(r.status).toBe(200);
    expect(r.body.closed).toBe(true);
  });

  it("requires Chrome pairing even when server Chromium is configured -> 500", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const prevEnv = process.env.ISOMUX_PREVIEW_BROWSER;
    process.env.ISOMUX_PREVIEW_BROWSER = join(srv.stateRoot, "no-such-browser");
    try {
      const r = await affordance(
        srv,
        agent.id,
        "browser",
        { action: "goto", url: "http://127.0.0.1:3000/" },
        { bearer: token },
      );
      expect(r.status).toBe(500);
      expect(r.body.error?.code).toBe("browser_not_paired");
    } finally {
      if (prevEnv === undefined) delete process.env.ISOMUX_PREVIEW_BROWSER;
      else process.env.ISOMUX_PREVIEW_BROWSER = prevEnv;
    }
  });

  it("a failed action keeps the dialogs it opened in the error body", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const dialogs = [{ type: "confirm", message: "Proceed?", accepted: true }];
    const run = spyOn(
      ExtensionBrowserSessions.prototype,
      "run",
    ).mockResolvedValue({
      ok: false,
      status: 500,
      code: "action_timeout",
      error: "fixture timeout",
      dialogs,
    });
    try {
      const r = await affordance(
        srv,
        agent.id,
        "browser",
        { action: "click", selector: "#b", dialog: "accept" },
        { bearer: token },
      );
      expect(run).toHaveBeenCalledTimes(1);
      expect(r.status).toBe(500);
      expect(r.body.error?.code).toBe("action_timeout");
      expect(r.body.error?.dialogs).toEqual(dialogs);
    } finally {
      run.mockRestore();
    }
  });

  // Task 3837820d: a screenshot answers with the path of the saved PNG, so the
  // agent can put it in an ask's readFiles without searching its logs.
  it("a screenshot returns the saved file's path, which an ask accepts in readFiles", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const sock = await srv.connectWs(owner.rawSessionId);
    const first = Buffer.from("first screenshot bytes");
    const second = Buffer.from("second screenshot bytes");
    const page = { url: "https://example.com/a", title: "A" };
    const run = spyOn(ExtensionBrowserSessions.prototype, "run");
    const screenshot = async (png: Buffer) => {
      run.mockResolvedValueOnce({
        ok: true,
        ...page,
        png,
        filename: "a.png",
        caption: page.url,
      });
      const r = await affordance(
        srv,
        agent.id,
        "browser",
        { action: "screenshot" },
        { bearer: token },
      );
      expect(r.status).toBe(200);
      return r.body;
    };
    // The attachment names of the agent's file-view cards, in order.
    const cards = () =>
      sock.messages.flatMap((m) => {
        const msg = m as { type?: string; entry?: LogEntry };
        return msg.type === "log_entry" &&
          msg.entry?.agentId === agent.id &&
          msg.entry.kind === "file-view"
          ? (msg.entry.attachments ?? []).map((a) => a.filename)
          : [];
      });
    try {
      const a = await screenshot(first);
      // The bytes stay out of the response; the path replaces them.
      expect(a).toEqual({ ok: true, ...page, path: expect.any(String) });
      const pathA = a.path as string;
      expect(isAbsolute(pathA)).toBe(true);
      expect(readFileSync(pathA).equals(first)).toBe(true);
      await waitUntil(() => cards().length === 1, 2000, "first card");
      expect(cards()).toEqual([basename(pathA)]);

      // Same name, other bytes: the store saves a new file under a new name,
      // and the path names that file, not the one the name first meant.
      const b = await screenshot(second);
      const pathB = b.path as string;
      expect(pathB).not.toBe(pathA);
      expect(readFileSync(pathB).equals(second)).toBe(true);
      expect(readFileSync(pathA).equals(first)).toBe(true);
      await waitUntil(() => cards().length === 2, 2000, "second card");
      expect(cards()[1]).toBe(basename(pathB));

      // The point of the path: an ask takes it as a file to show the member.
      const ask = await srv.http(`/api/agents/${agent.id}/asks`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: "Does the page look right?",
          member: owner.username,
          readFiles: [pathB],
        }),
      });
      expect(ask.status).toBe(201);
      const entry = (await ask.json()) as {
        readFiles?: { originalName: string; size: number }[];
      };
      expect(entry.readFiles).toEqual([
        expect.objectContaining({
          originalName: basename(pathB),
          size: second.length,
        }),
      ]);

      // Only a screenshot saves a file, so only a screenshot has a path.
      run.mockResolvedValueOnce({ ok: true, ...page, text: "body text" });
      const text = await affordance(
        srv,
        agent.id,
        "browser",
        { action: "text" },
        { bearer: token },
      );
      expect(text.status).toBe(200);
      expect(text.body).toEqual({ ok: true, ...page, text: "body text" });
    } finally {
      run.mockRestore();
    }
  });
});

describe("routes/agent-affordances REST: authz", () => {
  // A user cookie (no self:affordance) and no identity are the capability
  // table (routes-table.test.ts) and the wall (routes-auth.test.ts).
  it("an agent token cannot drive a DIFFERENT agent's affordances -> 403 forbidden", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const a = await spawnAgent(srv, "Alice", room.id);
    const b = await spawnAgent(srv, "Bob", room.id);
    const aToken = getAgentTokenRaw(a.id)!;
    for (const [action, body] of [
      ["read-file", { path: "x" }],
      ["edit-file", { path: "x" }],
      ["diff", {}],
      ["terminal-command", { command: "ls" }],
      ["end-call", {}],
      ["preview-url", { url: "http://127.0.0.1:3000/" }],
      ["browser", { action: "snapshot" }],
    ] as const) {
      const r = await affordance(srv, b.id, action, body, { bearer: aToken });
      expect({ action, status: r.status, code: r.body.error?.code }).toEqual({
        action,
        status: 403,
        code: "forbidden",
      });
    }
  });
});

// Task 043bf145: `open: true` asks the clients that have the chat on screen to
// open the card's panel. It is an event, not state: only the live frame carries
// it, so a reload or a reconnect's replay never opens anything again.
describe("routes/agent-affordances REST: open (task 043bf145)", () => {
  type Frame = { type?: string; entry?: LogEntry; open?: unknown };
  function frames(
    sock: TestSocket,
    agentId: string,
    kind: LogEntry["kind"],
  ): Frame[] {
    return (sock.messages as Frame[]).filter(
      (m) =>
        m.type === "log_entry" &&
        m.entry?.agentId === agentId &&
        m.entry?.kind === kind,
    );
  }

  for (const route of [
    {
      action: "edit-file",
      kind: "edit-request",
      body: (n: number) => ({ path: `open-${n}.txt` }),
    },
    {
      action: "terminal-command",
      kind: "terminal-command",
      body: (n: number) => ({ command: `echo ${n}` }),
    },
  ] as const) {
    it(`${route.action}: only the live frame of an open:true request carries open; the entry and a reconnect's replay never do`, async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const room = srv.agentManager.getRooms()[0];
      const agent = await spawnAgent(srv, "Worker", room.id);
      const token = getAgentTokenRaw(agent.id)!;
      for (const n of [1, 2, 3])
        writeFileSync(join(srv.workDir, `open-${n}.txt`), "x");
      const live = await srv.connectWs(owner.rawSessionId);

      // No open, open:false, open:true - in that order.
      for (const [n, extra] of [
        [1, {}],
        [2, { open: false }],
        [3, { open: true }],
      ] as const) {
        const r = await affordance(
          srv,
          agent.id,
          route.action,
          { ...route.body(n), ...extra },
          { bearer: token },
        );
        expect(r.status).toBe(200);
      }
      await waitUntil(
        () => frames(live, agent.id, route.kind).length >= 3,
        2000,
        "three live cards",
      );
      const seen = frames(live, agent.id, route.kind);
      expect(seen.map((f) => f.open)).toStrictEqual([
        undefined,
        undefined,
        true,
      ]);
      for (const f of seen) expect(f.entry && "open" in f.entry).toBe(false);

      // A second client connects after the cards: its replay has all three
      // cards, none of them asking to open.
      const later = await srv.connectWs(owner.rawSessionId);
      await later.waitFor("log_replay_complete");
      const replayed = frames(later, agent.id, route.kind);
      expect(replayed.map((f) => f.entry?.id)).toEqual(
        seen.map((f) => f.entry?.id),
      );
      expect(replayed.map((f) => f.open)).toStrictEqual([
        undefined,
        undefined,
        undefined,
      ]);
      for (const f of replayed)
        expect(f.entry && "open" in f.entry).toBe(false);
    });

    it(`${route.action}: a present non-boolean open -> 400 invalid_request and no card`, async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const room = srv.agentManager.getRooms()[0];
      const agent = await spawnAgent(srv, "Worker", room.id);
      const token = getAgentTokenRaw(agent.id)!;
      writeFileSync(join(srv.workDir, "open-1.txt"), "x");
      const sock = await srv.connectWs(owner.rawSessionId);
      for (const open of ["true", 1, null]) {
        const r = await affordance(
          srv,
          agent.id,
          route.action,
          { ...route.body(1), open },
          { bearer: token },
        );
        expect({ open, status: r.status, code: r.body.error?.code }).toEqual({
          open,
          status: 400,
          code: "invalid_request",
        });
      }
      sock.send({ type: "ping" });
      await sock.waitFor("pong");
      expect(frames(sock, agent.id, route.kind)).toEqual([]);
    });
  }

  it("edit-file open:true on a path it refuses writes the system line without open", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;
    const sock = await srv.connectWs(owner.rawSessionId);
    const r = await affordance(
      srv,
      agent.id,
      "edit-file",
      { path: "no-such-file.txt", open: true },
      { bearer: token },
    );
    expect(r.status).toBe(200);
    await waitUntil(
      () =>
        frames(sock, agent.id, "system").some((f) =>
          f.entry?.content.includes("no-such-file.txt"),
        ),
      2000,
      "refusal system line",
    );
    const refusal = frames(sock, agent.id, "system").filter((f) =>
      f.entry?.content.includes("no-such-file.txt"),
    );
    expect(refusal.map((f) => f.open)).toStrictEqual([undefined]);
  });
});
