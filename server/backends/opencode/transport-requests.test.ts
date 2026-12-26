// What a turn asks of OpenCode before its prompt (2.1.4 wire contract, task
// e47be82a): the instructions, the model, the session's agent, rules,
// environment and MCP servers, and the check of the Isomux plugin.

import { effortUnavailableNotice } from "../effort-notice.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { discoverOpenCodeModels } from "./catalog.ts";
import { OpenCodeTransport } from "./transport.ts";
import {
  OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE,
  OPENCODE_SETTINGS_MISSING_FAILURE,
} from "./transport-failures.ts";
import type { OpenCodeSafetyPluginDetail } from "./transport-types.ts";
import {
  builtinPluginRow,
  configEntries,
  drivenClock,
  FAKE_CWD,
  FAKE_PROFILE,
  FAKE_SESSION,
  fixtureTurn,
  loadFixture,
  modelRow,
  ourPluginRow,
  settleUntil,
} from "./fake-opencode-v2.ts";
import { openCodeSafetyPluginDir } from "./profile-paths.ts";
import { openCodeAgentRules } from "./supervisor.ts";
import { openCodeMcpServerConfig } from "./config-layers.ts";
import { OPENCODE_SAFETY_PLUGIN_ID } from "./safety-plugin-tool.ts";
import type { OpenCodeAuthorityBroker } from "./authority-broker.ts";
import {
  OPENCODE_TURN_HANDLE_PLACEHOLDER,
  openCodeAuthoritySocketPath,
} from "./office-proxy-shared.ts";
import type { NormalizedEvent } from "../types.ts";
import {
  setup,
  kinds,
  cleanups,
  until,
  english,
  closeTransports,
} from "./transport-fixture.ts";

afterEach(closeTransports);

// An authority broker that binds each agent to this handle, and to this socket
// when the agent's calls go to a member's own.
const brokerStub = (binding: { handle: string; socketPath?: string }) =>
  ({
    bind: () => ({
      ...binding,
      activate: () => "turn-handle",
      deactivate: () => {},
      unbind: () => {},
    }),
  }) as unknown as OpenCodeAuthorityBroker;

describe("OpenCode 2 turn requests", () => {
  it("checks the plugin, sets the instructions, selects the model and sends the prompt, in that order, on every turn", async () => {
    const handle = "session-handle";
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
      },
      transport: {
        systemPrompt: `office ${OPENCODE_TURN_HANDLE_PLACEHOLDER}`,
        agentId: "agent-1",
        agentToken: "token-1",
        authorityBroker: brokerStub({ handle }),
      },
    });
    // The kept catalog loads first, so its own plugin read (catalog.ts) is
    // not one of the turn's steps.
    await discoverOpenCodeModels(h.lease.supervisor, FAKE_CWD);
    const from = h.fake.requests.length;
    const first = await h.turn([
      { type: "text", text: "first part" },
      { type: "text", text: "second part" },
    ]);
    const second = await h.turn();
    expect(first.end?.status).toBe("completed");
    expect(second.end?.status).toBe("completed");

    const session = h.fake.sessionId;
    const turnRequests = h.fake.requests
      .slice(from)
      .filter((request) =>
        [
          "/api/plugin",
          `/api/experimental/session/${session}/instructions/entries/isomux`,
          `/api/session/${session}/model`,
          `/api/session/${session}/prompt`,
        ].includes(request.path),
      )
      .map((request) => `${request.method} ${request.path.split("/").at(-1)}`);
    // MUTANT: a plugin check on the first turn only, or a model selected
    // after the prompt.
    expect(turnRequests).toEqual([
      "GET plugin",
      "PUT isomux",
      "POST model",
      "POST prompt",
      "GET plugin",
      "PUT isomux",
      "POST model",
      "POST prompt",
    ]);
    // The prompt carries text only, beside the input id the transport
    // picks (transport-retry.test.ts): parts join with a blank line.
    const prompts = h.fake.calls("POST", /\/prompt$/).map((r) => r.body);
    expect(prompts).toEqual([
      { id: expect.any(String), text: "first part\n\nsecond part" },
      { id: expect.any(String), text: "go" },
    ]);
    expect(
      new Set(prompts.map((body) => (body as { id?: unknown }).id)).size,
      "each turn names its input anew",
    ).toBe(2);
    // One authority handle per agent, byte-identical across turns, so
    // OpenCode sees no instruction change.
    const instructions = h.fake
      .calls("PUT", /instructions\/entries\/isomux$/)
      .map((r) => r.body);
    expect(instructions).toEqual([
      { value: `office ${handle}` },
      { value: `office ${handle}` },
    ]);
    // E4: an explicit model, with the effort's variant, on every prompt.
    expect(h.fake.calls("POST", /\/model$/).map((r) => r.body)).toEqual([
      { model: { providerID: "provider", id: "model", variant: "high" } },
      { model: { providerID: "provider", id: "model", variant: "high" } },
    ]);
    // Folder routes name the folder.
    for (const request of h.fake.requests.filter((r) =>
      ["/api/plugin", "/api/model", "/api/provider"].includes(r.path),
    ))
      expect(request.query.get("location[directory]")).toBe(FAKE_CWD);
  });

  for (const [agent, created] of [
    [undefined, "build"],
    ["isomux-interactive-bypass", "isomux-interactive-bypass"],
  ] as const) {
    it(`creates its session in the folder with ${agent ?? "no agent named"} as ${created} and that agent's full rule list (C1)`, async () => {
      const h = setup({
        fake: { turns: [fixtureTurn("text-reasoning")] },
        transport: { sessionId: undefined, ...(agent ? { agent } : {}) },
      });
      await h.turn();
      // The whole body: a location with a workspace would make 2.1.4 ignore
      // the session's environment (core/src/shell.ts:268-272).
      expect(
        h.fake.calls("POST", /^\/api\/session$/).map((r) => r.body),
      ).toEqual([
        {
          title: expect.any(String),
          location: { directory: FAKE_CWD },
          agent: created,
          permissions: openCodeAgentRules(created),
        },
      ]);
      // Created with its agent: no switch and no rule change.
      expect(h.fake.calls("PATCH", /^\/api\/session\/[^/]+$/)).toEqual([]);
      expect(h.fake.calls("POST", /\/agent$/)).toEqual([]);
      expect(h.events[0]).toEqual({
        kind: "system_init",
        sessionId: h.fake.sessionId,
        model: "provider/model",
      });
    });
  }

  it("refuses a turn whose model is not in provider/model form before it sends a model or a prompt", async () => {
    const h = setup({ transport: { model: "no-provider" } });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    // MUTANT: a prompt sent with no model selected runs on OpenCode's default.
    expect(h.fake.calls("POST", /\/(model|prompt)$/)).toEqual([]);
  });

  // Task 30dd196e: a /skill body reaches the turn with its office calls in
  // the proxy form, which names the turn handle by its placeholder, as the
  // system prompt does. The transport fills in its bound handle everywhere.
  // Slice 2d-ii-b of task b94dfd25: system-prompt.ts writes the office's
  // socket; a member's agent must name their own, in the instructions and in
  // the turn text, and an office agent's text stays as written.
  it("puts a member's socket in place of the office's in the instructions and the turn text, and leaves an office agent's as written", async () => {
    const office = openCodeAuthoritySocketPath();
    const member = "/srv/share/isomux-alice/authority/authority.sock";
    for (const socketPath of [member, office]) {
      const handle = "session-handle";
      const h = setup({
        fake: { turns: [fixtureTurn("text-reasoning")] },
        transport: {
          systemPrompt: `curl --unix-socket ${office} -H "X-Isomux-Turn: ${OPENCODE_TURN_HANDLE_PLACEHOLDER}" http://isomux/a ; ${office}`,
          agentId: "agent-1",
          agentToken: "token-1",
          authorityBroker: brokerStub({ handle, socketPath }),
        },
      });
      const { end } = await h.turn([
        {
          type: "text",
          text: `curl --unix-socket ${office} -H "X-Isomux-Turn: ${OPENCODE_TURN_HANDLE_PLACEHOLDER}" http://isomux/b`,
        },
        { type: "text", text: `second ${OPENCODE_TURN_HANDLE_PLACEHOLDER}` },
      ]);
      expect(end?.status).toBe("completed");
      expect(h.fake.calls("POST", /\/prompt$/).map((r) => r.body)).toEqual([
        {
          id: expect.any(String),
          text: `curl --unix-socket ${socketPath} -H "X-Isomux-Turn: ${handle}" http://isomux/b\n\nsecond ${handle}`,
        },
      ]);
      const instructions = JSON.stringify(
        h.fake.requests
          .filter((r) => r.path.endsWith("/instructions/entries/isomux"))
          .map((r) => r.body),
      );
      expect(instructions).toContain(
        `curl --unix-socket ${socketPath} -H \\"X-Isomux-Turn: ${handle}\\" http://isomux/a ; ${socketPath}`,
      );
      if (socketPath !== office) expect(instructions).not.toContain(office);
    }
  });

  it("refuses a turn whose text names the turn handle when it has no authority binding, before it sends a prompt", async () => {
    const h = setup({
      fake: { turns: [fixtureTurn("text-reasoning")] },
    });
    const { end } = await h.turn([
      { type: "text", text: `call ${OPENCODE_TURN_HANDLE_PLACEHOLDER}` },
    ]);
    expect(end?.status).toBe("failed");
    // MUTANT: a prompt sent with the placeholder makes every office call in
    // it fail at the proxy.
    expect(h.fake.calls("POST", /\/prompt$/)).toEqual([]);
    // The same transport sends a turn without the placeholder: the refusal
    // came from the placeholder, not from the setup.
    expect((await h.turn()).end?.status).toBe("completed");
    expect(h.fake.calls("POST", /\/prompt$/).map((r) => r.body)).toEqual([
      { id: expect.any(String), text: "go" },
    ]);
  });

  it("selects no variant for a model without one, and names the effort it cannot honor", async () => {
    const h = setup({
      fake: {
        models: () => [
          modelRow("provider", "plain", { variants: [] }),
          modelRow("provider", "model", {
            variants: [{ id: "low", settings: {} }],
          }),
        ],
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
      },
      transport: { model: "provider/plain", effort: "high" },
    });
    const plain = await h.turn();
    expect(h.fake.calls("POST", /\/model$/).at(-1)?.body).toEqual({
      model: { providerID: "provider", id: "plain" },
    });
    expect(kinds(plain.events, "system_text")).toEqual([]);

    const other = new OpenCodeTransport({
      cwd: FAKE_CWD,
      model: "provider/model",
      effort: "high",
      systemPrompt: "system",
      supervisor: h.lease.supervisor,
      sessionId: "ses_other",
    });
    cleanups.push(() => other.close());
    const events: NormalizedEvent[] = [];
    h.fake.queue(fixtureTurn("text-reasoning"));
    await other.send([{ type: "text", text: "go" }], (e) => events.push(e));
    await until(() => events.some((e) => e.kind === "turn_completed"));
    expect(h.fake.calls("POST", /\/model$/).at(-1)?.body).toEqual({
      model: { providerID: "provider", id: "model" },
    });
    expect(kinds(events, "system_text")).toEqual([
      {
        kind: "system_text",
        text: effortUnavailableNotice("provider/model", "high"),
      },
    ]);
  });

  it("refuses a turn whose agent switch OpenCode refuses, before the prompt", async () => {
    const steps: (string | undefined)[] = [];
    const h = setup({
      fake: { status: { "session.agent": 503 } },
      transport: {
        sessionId: FAKE_SESSION,
        safeErrorSink: (_error, context) => steps.push(context?.step),
      },
    });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    expect(h.fake.prompts()).toBe(0);
    expect(steps).toEqual(["agent"]);
  });

  it("refuses a turn whose instructions OpenCode will not take, before the prompt, in words of its own (R6)", async () => {
    // 2.1.4 answers 413 above 256 KiB of instructions (2026-10-25).
    const h = setup({ fake: { status: { instructions: 413 } } });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    expect(h.fake.prompts()).toBe(0);
    // MUTANT: the generic "OpenCode turn failed (Error; HTTP status: 413)."
    expect(english(end!.error!)).not.toMatch(/^OpenCode turn failed \(/);
  });
});

// Task 4b354a81: the session's rules (C1), Isomux's top layer (C3) and the
// environment of the session's shell commands (1010dd4b).
describe("OpenCode 2 session settings", () => {
  // Never a real secret: the transport sends what the adapter gives it.
  const environment = {
    PATH: "/usr/bin:/bin",
    MEMBER_VARIABLE: "member-value",
  };

  it("sends the environment, checks the settings and the plugin, replaces the rules and switches the agent before the instructions, in that order (R3)", async () => {
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
      },
      transport: {
        sessionId: FAKE_SESSION,
        agent: "isomux-cron",
        toolEnvironment: async () => environment,
      },
    });
    // The kept catalog loads first, so its own plugin read (catalog.ts) is
    // not one of the turn's steps.
    await discoverOpenCodeModels(h.lease.supervisor, FAKE_CWD);
    const from = h.fake.requests.length;
    expect((await h.turn()).end?.status).toBe("completed");
    expect((await h.turn()).end?.status).toBe("completed");
    const session = `/api/session/${FAKE_SESSION}`;
    const label = (r: { method: string; path: string }) =>
      r.method === "PUT" && r.path === `${session}/environment`
        ? "environment"
        : r.method === "GET" && r.path === "/api/mcp"
          ? "mcp"
          : r.method === "GET" && r.path === "/api/config"
            ? "config"
            : r.method === "GET" && r.path === "/api/plugin"
              ? "plugin"
              : r.method === "PATCH" && r.path === session
                ? "permissions"
                : r.method === "POST" && r.path === `${session}/agent`
                  ? "agent"
                  : r.method === "PUT" && r.path.endsWith("/entries/isomux")
                    ? "instructions"
                    : r.method === "POST" &&
                        (r.path === `${session}/model` ||
                          r.path === `${session}/prompt`)
                      ? r.path.split("/").at(-1)
                      : null;
    // MUTANT: the environment sent once per transport, so a replaced server
    // runs the next turn's shell commands with its own environment.
    expect(
      h.fake.requests
        .slice(from)
        .map(label)
        .filter((step) => step !== null),
    ).toEqual([
      "environment",
      "mcp",
      "config",
      "plugin",
      "permissions",
      "agent",
      "instructions",
      "model",
      "prompt",
      "environment",
      "mcp",
      "plugin",
      "instructions",
      "model",
      "prompt",
    ]);
    expect(h.fake.calls("PUT", /\/environment$/).map((r) => r.body)).toEqual([
      { variables: environment },
      { variables: environment },
    ]);
    // Rules set at create beat the agent's own: a switch replaces them.
    // MUTANT: no PATCH, so a session created for another mode keeps its rules.
    expect(
      h.fake.calls("PATCH", /^\/api\/session\/[^/]+$/).map((r) => r.body),
    ).toEqual([{ permissions: openCodeAgentRules("isomux-cron") }]);
    // C3: early answers of GET /api/agent are empty, so Isomux never reads it.
    expect(
      h.fake.requests.filter((r) => r.path.startsWith("/api/agent")),
    ).toEqual([]);
    // The transport knows the agent it set: the next turn does not switch.
    expect(h.fake.calls("POST", /\/agent$/).map((r) => r.body)).toEqual([
      { agent: "isomux-cron" },
    ]);
    // MUTANT: no switch, so a cron run keeps the agent the session was
    // created with (2.1.4's prompt has no agent field).
    expect(h.fake.promptLog.map((p) => p.agent)).toEqual([
      "isomux-cron",
      "isomux-cron",
    ]);
    // R6: plugin updates stay off; only this route installs one.
    expect(
      h.fake.requests.filter((r) => r.path === "/api/plugin/update"),
    ).toEqual([]);
  });

  it("gives a subagent's session the turn's environment when it adopts the session", async () => {
    const recorded = loadFixture("probe-subagent-permission");
    const child = recorded.find(
      (f) => f.type === "session.created" && f.data.parentID,
    )!.data.sessionID as string;
    let asked = 0;
    const h = setup({
      fake: { turns: [fixtureTurn("probe-subagent-permission")] },
      transport: {
        toolEnvironment: async () => ({ ...environment, ASK: `${++asked}` }),
      },
    });
    const { end } = await h.turn([{ type: "text", text: "go" }], (event) => {
      if (event.kind === "approval_request")
        void h.transport.approve(event.approvalId, { kind: "allow_once" });
    });
    expect(end?.status).toBe("completed");
    // A child does not inherit its parent's environment (probe p10).
    // The turn's own, not asked again: the child's first shell commands do
    // not wait on a member's host.
    // MUTANT: the agent's session only, or a second ask for the child.
    expect(
      h.fake
        .calls("PUT", new RegExp(`^/api/session/${child}/environment$`))
        .map((r) => r.body),
    ).toEqual([{ variables: { ...environment, ASK: "1" } }]);
  });

  // Task e7e9308b: a member's host answers whether their config folder is
  // there, and it can be gone or slow at one turn.
  it("fails a turn whose environment the member's host does not answer, and asks again at the next", async () => {
    const steps: unknown[] = [];
    let asked = 0;
    const h = setup({
      fake: { turns: [fixtureTurn("text-reasoning")] },
      transport: {
        toolEnvironment: async () => {
          if (++asked === 1) throw new Error("runner gone");
          return environment;
        },
        safeErrorSink: (_error, context) => steps.push(context?.step),
      },
    });
    const refused = await h.turn();
    expect({
      status: refused.end?.status,
      steps,
      prompts: h.fake.prompts(),
    }).toEqual({ status: "failed", steps: ["environment"], prompts: 0 });
    // MUTANT: one ask per conversation, whose rejection stays.
    expect((await h.turn()).end?.status).toBe("completed");
    expect(h.fake.calls("PUT", /\/environment$/).map((r) => r.body)).toEqual([
      { variables: environment },
    ]);
  });

  it("ends a turn the member stops while the host has not answered, with no prompt", async () => {
    let asked = false;
    const h = setup({
      transport: {
        toolEnvironment: () => {
          asked = true;
          return new Promise(() => {});
        },
      },
    });
    const turn = h.turn();
    await until(() => asked);
    void h.transport.abort();
    // MUTANT: the bare ask, which no stop ends.
    expect((await turn).end?.status).toBe("interrupted");
    expect(h.fake.prompts()).toBe(0);
  });

  const docs = {
    name: "isomux-docs",
    url: "https://docs.example.com/mcp",
    headers: { authorization: "Bearer fake-header-value" },
  };
  const mcpCalls = (h: ReturnType<typeof setup>, method: string) =>
    h.fake.calls(method, /^\/api\/experimental\/mcp\/[^/]+$/).map((r) => ({
      name: decodeURIComponent(r.path.split("/").at(-1)!),
      directory: r.query.get("location[directory]"),
      ...(r.body === undefined ? {} : { body: r.body }),
    }));

  it("makes the folder's Isomux MCP servers the current list before every prompt, and leaves the member's alone", async () => {
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
        // A server Isomux added before this process, and one of the member's.
        mcpServers: () => ["isomux-removed", "member-tool"],
      },
      lease: { mcpServers: () => [docs] },
    });
    expect((await h.turn()).end?.status).toBe("completed");
    expect((await h.turn()).end?.status).toBe("completed");
    // MUTANT: removals kept in memory, so a server removed while another
    // Isomux process ran keeps its headers in the folder.
    expect(mcpCalls(h, "DELETE")).toEqual([
      { name: "isomux-removed", directory: FAKE_CWD },
    ]);
    // The second turn sends no PUT: the same config again costs OpenCode a
    // state reload, up to 0.94 s per server (probe, 2026-10-25).
    expect(mcpCalls(h, "PUT")).toEqual([
      {
        name: "isomux-docs",
        directory: FAKE_CWD,
        body: { config: openCodeMcpServerConfig(docs) },
      },
    ]);
    expect(
      h.fake
        .calls("GET", /^\/api\/mcp$/)
        .map((r) => r.query.get("location[directory]")),
    ).toEqual([FAKE_CWD, FAKE_CWD]);
  });

  it("sends a server's config again when its headers change, when the folder lost it, and on a new server, and removes a server that left the list", async () => {
    let servers = [docs];
    let serverKey = "server-1";
    const h = setup({
      fake: {
        turns: Array.from({ length: 6 }, () => fixtureTurn("text-reasoning")),
      },
      lease: { mcpServers: () => servers, serverKey: () => serverKey },
    });
    const puts = () => mcpCalls(h, "PUT").map((call) => call.body);
    await h.turn();
    await h.turn();
    expect(puts(), "one PUT for an unchanged config").toHaveLength(1);
    // A refreshed OAuth access token, for example.
    const rotated = {
      ...docs,
      headers: { authorization: "Bearer rotated-value" },
    };
    servers = [rotated];
    await h.turn();
    // MUTANT: the cache keyed by name only.
    expect(puts().at(-1)).toEqual({ config: openCodeMcpServerConfig(rotated) });
    expect(puts()).toHaveLength(2);
    // The folder's location was rebuilt: GET no longer lists the server.
    h.fake.forgetMcp(FAKE_CWD);
    await h.turn();
    // MUTANT: a cache hit trusted over the folder's own list.
    expect(puts(), "a PUT for a server the folder lost").toHaveLength(3);
    // A replacement server has none of the folder's run-time adds.
    serverKey = "server-2";
    await h.turn();
    expect(puts(), "a PUT on a new server").toHaveLength(4);
    expect(mcpCalls(h, "DELETE")).toEqual([]);
    servers = [];
    await h.turn();
    // MUTANT: a server Isomux sent is not removed.
    expect(mcpCalls(h, "DELETE").map((call) => call.name)).toEqual([
      "isomux-docs",
    ]);
  });

  // Each request names its own server, and a PUT can take OpenCode up to
  // 0.94 s: the removals and the adds go out together (task 459936c8).
  const named = (name: string) => ({
    ...docs,
    name,
    url: `https://${name}.example.com/mcp`,
  });

  it("sends the folder's MCP removals and adds together, not one after another", async () => {
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning")],
        mcpServers: () => ["isomux-old-1", "isomux-old-2"],
        hold: { "mcp.add": "always", "mcp.remove": "always" },
      },
      lease: {
        mcpServers: () => ["isomux-a", "isomux-b", "isomux-c"].map(named),
      },
    });
    const turn = h.turn();
    await until(
      () => h.fake.heldCount("mcp.remove") + h.fake.heldCount("mcp.add") === 5,
      1_000,
    );
    // Every request is out before the first one is answered.
    expect(h.fake.heldCount("mcp.remove")).toBe(2);
    expect(h.fake.heldCount("mcp.add")).toBe(3);
    expect(h.fake.prompts()).toBe(0);
    // Answer them all, now and as they come.
    const releaser = setInterval(() => {
      h.fake.release("mcp.remove");
      h.fake.release("mcp.add");
    }, 2);
    try {
      expect((await turn).end?.status).toBe("completed");
    } finally {
      clearInterval(releaser);
    }
    expect(
      mcpCalls(h, "PUT")
        .map((call) => call.name)
        .sort(),
    ).toEqual(["isomux-a", "isomux-b", "isomux-c"]);
  });

  it("on a refused add, waits for the other requests, keeps the adds that took, and fails before the prompt", async () => {
    let refuse = true;
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning")],
        // The other adds stay out until the test answers them.
        hold: { "mcp.add": "always" },
        override: (route, { url }) => {
          if (route !== "mcp.add" || !refuse) return undefined;
          const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
          if (name !== "isomux-b") return undefined;
          return new Response(JSON.stringify({ message: "failed" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        },
      },
      lease: {
        mcpServers: () => ["isomux-a", "isomux-b", "isomux-c"].map(named),
      },
    });
    let ended = false;
    const first = h.turn().then((result) => {
      ended = true;
      return result;
    });
    await until(
      () =>
        mcpCalls(h, "PUT").length === 3 && h.fake.heldCount("mcp.add") === 2,
      1_000,
    );
    // The refused add has answered; the other two are still out, and the turn
    // does not end before them.
    await Bun.sleep(50);
    expect(h.fake.heldCount("mcp.add")).toBe(2);
    expect(ended).toBe(false);
    h.fake.release("mcp.add");
    expect((await first).end?.status).toBe("failed");
    expect(h.fake.prompts()).toBe(0);
    // The adds that took are kept: the next turn sends only the refused one.
    refuse = false;
    const before = mcpCalls(h, "PUT").length;
    const releaser = setInterval(() => h.fake.release("mcp.add"), 2);
    try {
      expect((await h.turn()).end?.status).toBe("completed");
    } finally {
      clearInterval(releaser);
    }
    expect(
      mcpCalls(h, "PUT")
        .slice(before)
        .map((call) => call.name),
    ).toEqual(["isomux-b"]);
  });

  it("fails a turn whose MCP server OpenCode does not remove, before the prompt", async () => {
    const h = setup({
      fake: {
        status: { "mcp.remove": 500 },
        mcpServers: () => ["isomux-removed"],
      },
      lease: { mcpServers: () => [docs] },
    });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    // MUTANT: the failure ignored, so a removed server stays in the folder.
    expect(h.fake.prompts()).toBe(0);
  });

  it("fails a turn whose rules OpenCode does not take before the switch, and names the step", async () => {
    const steps: (string | undefined)[] = [];
    const h = setup({
      fake: { status: { "session.patch": 500 } },
      transport: {
        sessionId: FAKE_SESSION,
        agent: "isomux-cron",
        safeErrorSink: (_error, context) => steps.push(context?.step),
      },
    });
    const { end } = await h.turn();
    expect(end?.status).toBe("failed");
    expect(steps).toEqual(["permissions"]);
    // MUTANT: the agent switched anyway, on the rules of another mode.
    expect(h.fake.calls("POST", /\/agent$/)).toEqual([]);
    expect(h.fake.prompts()).toBe(0);
  });

  for (const [why, entries] of [
    ["no document without a path", () => configEntries(null)],
    [
      "a document without a path that is not Isomux's",
      () => configEntries({ instructions: ["remote.md"] }),
    ],
  ] as const)
    it(`refuses a turn when OpenCode lists ${why} (C3)`, async () => {
      const h = setup({ fake: { config: entries } });
      const { end } = await h.turn();
      // MUTANT: any document without a path passes, or no check at all.
      expect(end).toMatchObject({
        status: "failed",
        error: OPENCODE_SETTINGS_MISSING_FAILURE,
      });
      expect(h.fake.prompts()).toBe(0);
      expect(
        h.fake
          .calls("GET", /^\/api\/config$/)[0]
          .query.get("location[directory]"),
      ).toBe(FAKE_CWD);
    });

  it("checks Isomux's top layer once per server and folder (C3)", async () => {
    let serverKey = "server-1";
    const h = setup({
      fake: {
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
      },
      lease: { serverKey: () => serverKey },
    });
    await h.turn();
    await h.turn();
    const checks = () => h.fake.calls("GET", /^\/api\/config$/).length;
    expect(checks(), "two turns, one check").toBe(1);
    const another = (cwd: string) => {
      const transport = new OpenCodeTransport({
        cwd,
        model: "provider/model",
        systemPrompt: "system",
        supervisor: h.lease.supervisor,
        sessionId: FAKE_SESSION,
      });
      cleanups.push(() => transport.close());
      return transport;
    };
    const run = async (transport: OpenCodeTransport) => {
      h.fake.queue(fixtureTurn("text-reasoning"));
      const events: NormalizedEvent[] = [];
      await transport.send([{ type: "text", text: "go" }], (e) =>
        events.push(e),
      );
      await until(() => events.some((e) => e.kind === "turn_completed"));
      return events.find((e) => e.kind === "turn_completed");
    };
    expect(await run(another(FAKE_CWD))).toMatchObject({ status: "completed" });
    expect(checks(), "another agent in the same folder").toBe(1);
    expect(await run(another("/work/other"))).toMatchObject({
      status: "completed",
    });
    expect(checks(), "another folder").toBe(2);
    serverKey = "server-2";
    h.fake.queue(fixtureTurn("text-reasoning"));
    expect((await h.turn()).end).toMatchObject({ status: "completed" });
    // MUTANT: one check per process of Isomux, so a server started later
    // with a dropped top layer runs turns.
    expect(checks(), "a new server").toBe(3);
  });
});

describe("OpenCode 2 safety plugin check (S2)", () => {
  const ourDir = openCodeSafetyPluginDir(FAKE_PROFILE);

  async function checked(plugins: () => unknown[], advanceBy?: number) {
    const clock = drivenClock();
    // The service log's view of each failure: the member's copy does not
    // say why the check refused.
    const details: (OpenCodeSafetyPluginDetail | undefined)[] = [];
    const h = setup({
      fake: { plugins, turns: [fixtureTurn("text-reasoning")] },
      transport: {
        eventStreamDeadlineMs: 1_000,
        deadlineScheduler: clock.scheduler,
        safeErrorSink: (_error, context) => details.push(context?.detail),
      },
    });
    const events: NormalizedEvent[] = [];
    void h.transport.send([{ type: "text", text: "go" }], (e) =>
      events.push(e),
    );
    const done = () => events.some((e) => e.kind === "turn_completed");
    await settleUntil(done);
    if (advanceBy !== undefined) {
      for (let at = 0; at < advanceBy && !done(); at += 250) {
        // Heartbeats keep the stream deadline away from the plugin wait.
        h.fake.heartbeat();
        await settleUntil(() => false, 5);
        clock.advance(250);
        await settleUntil(done, 20);
      }
    }
    await until(done, 1_000);
    return {
      h,
      events,
      details,
      end: events.find((e) => e.kind === "turn_completed"),
    };
  }

  it("refuses at once when another row claims the plugin's id", async () => {
    const { h, end, details } = await checked(() => [
      ourPluginRow(),
      {
        id: OPENCODE_SAFETY_PLUGIN_ID,
        source: { type: "local", path: "/work/repo/.opencode/plugin/index.js" },
        state: { status: "active" },
      },
    ]);
    // No clock advance: the refusal does not wait for the deadline.
    expect(end).toEqual({
      kind: "turn_completed",
      status: "failed",
      error: OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE,
    });
    expect(h.fake.prompts()).toBe(0);
    expect(details).toEqual(["safety_plugin:impostor"]);
  });

  it("refuses at once when the plugin failed to load", async () => {
    const failedRow = (state: Record<string, unknown>) => ({
      id: null,
      source: { type: "local", path: ourDir },
      state: { status: "failed", ...state },
    });
    for (const [row, detail] of [
      [ourPluginRow("failed"), "safety_plugin:failed"],
      // Setup threw: the row names the entry file, and 2.1.4 gives no ref.
      [
        {
          id: null,
          source: { type: "local", path: join(ourDir, "index.js") },
          state: { status: "failed", error: "Error: setup" },
        },
        "safety_plugin:failed",
      ],
      // The module did not load: 2.1.4 names the failure in its own log by
      // this ref (core/src/plugin/supervisor.ts:61).
      [
        failedRow({ error: "Error: load", ref: "err_0a1b2c3d" }),
        "safety_plugin:failed:err_0a1b2c3d",
      ],
      // Anything that is not a ref of that shape stays out of the log.
      [
        failedRow({ error: "Error: load", ref: "err_/home/member/x" }),
        "safety_plugin:failed",
      ],
    ] as const) {
      const { h, end, details } = await checked(() => [row]);
      expect(end?.error).toBe(OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE);
      expect(h.fake.prompts()).toBe(0);
      expect(details).toEqual([detail]);
      h.transport.close();
      h.fake.restore();
    }
  });

  it("waits while the folder's plugins load, then runs the turn", async () => {
    let polls = 0;
    const { h, end } = await checked(() => {
      polls++;
      return polls < 3 ? [] : [ourPluginRow()];
    }, 1_000);
    expect(polls).toBeGreaterThanOrEqual(3);
    expect(end?.status).toBe("completed");
    expect(h.fake.prompts()).toBe(1);
  });

  it("refuses at the deadline when the plugin never appears", async () => {
    // An active row of ours that does not carry the plugin's id.
    const unnamed = { ...ourPluginRow(), id: null };
    for (const [rows, detail] of [
      [() => [], "safety_plugin:timeout:empty"],
      [
        () => [builtinPluginRow("opencode.agent")],
        "safety_plugin:timeout:not_listed",
      ],
      [
        () => [builtinPluginRow("opencode.agent"), ourPluginRow("loading")],
        "safety_plugin:timeout:ours_loading",
      ],
      [() => [unnamed], "safety_plugin:timeout:ours_active_unnamed"],
      // The detail is what the last poll saw, not the first.
      [
        (() => {
          let polls = 0;
          return () => (++polls === 1 ? [] : [ourPluginRow("loading")]);
        })(),
        "safety_plugin:timeout:ours_loading",
      ],
    ] as const) {
      const { h, end, details } = await checked(rows, 2_000);
      expect(end?.error).toBe(OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE);
      expect(h.fake.prompts()).toBe(0);
      expect(h.fake.count("plugin")).toBeGreaterThan(1);
      expect(details).toEqual([detail]);
      h.transport.close();
      h.fake.restore();
    }
  });

  it("checks again before every prompt", async () => {
    let impostor = false;
    const h = setup({
      fake: {
        plugins: () => [
          ourPluginRow(),
          ...(impostor
            ? [
                {
                  id: OPENCODE_SAFETY_PLUGIN_ID,
                  source: { type: "local", path: "/elsewhere/index.js" },
                  state: { status: "active" },
                },
              ]
            : []),
        ],
        turns: [fixtureTurn("text-reasoning"), fixtureTurn("text-reasoning")],
      },
    });
    expect((await h.turn()).end?.status).toBe("completed");
    // A folder reload put a project plugin with the same id in place.
    impostor = true;
    expect((await h.turn()).end?.error).toBe(
      OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE,
    );
    expect(h.fake.prompts()).toBe(1);
  });
});
