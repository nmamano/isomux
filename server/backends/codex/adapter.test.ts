// The Codex backend's one-shot prompt. The tests drive the real session or
// backend; the fake transport is in test-support/codex-session-fixture.ts.

import {
  builtInList,
  OFFICE_CATALOG_PATH,
  useFakeCodexCatalog,
} from "../../test-support/codex-catalog.ts";
import { setCodexCatalogDeps } from "./below-standard-catalog.ts";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, rmSync } from "fs";
import { STATE_ROOT } from "../../config.ts";
import {
  codexBackend,
  setCodexOneShotClientFactoryForTests,
} from "./adapter.ts";
import type { OneShotOptions } from "../types.ts";
import { resetStateRoot } from "../../test-support/temp-state.ts";
import { effectiveCodexConfig } from "../../test-support/codex-config.ts";
import { CODEX_EMPTY_CWD_ROOT } from "./access.ts";
import { OneShotUsageLimitError } from "../one-shot-errors.ts";
import type { AgentAccess } from "../../../shared/agent-access.ts";
import {
  CODEX_LIMIT_KINDS,
  FakeCodexTransport,
  FEATURES_OFF,
} from "../../test-support/codex-session-fixture.ts";

// ---------------------------------------------------------------------------
// The one-shot prompt (topic and summary) runs its own app-server and thread.
// Below Standard it runs like the agent's session: an empty folder,
// discovery and the disables, read-only without network, and no MCP server
// at all, the office one included (task e77304b1).
// ---------------------------------------------------------------------------
describe("Codex one-shot prompt", () => {
  // Answers each turn/start with one agent message and a completed turn, and
  // records whether the thread's folder was empty when the thread started.
  class OneShotFake extends FakeCodexTransport {
    folderEmptyAtStart: boolean | null = null;
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      if (method === "thread/start") {
        const cwd = (params as { cwd?: string }).cwd ?? "";
        this.folderEmptyAtStart =
          existsSync(cwd) && readdirSync(cwd).length === 0;
      }
      const res = super.request<T>(method, params);
      if (method === "turn/start") {
        const threadId = (params as { threadId: string }).threadId;
        setTimeout(() => {
          this.fireNotification("item/completed", {
            threadId,
            item: { type: "agentMessage", text: "A topic" },
          });
          this.fireNotification("turn/completed", {
            threadId,
            turn: { id: "turn-1", status: "completed" },
          });
        }, 0);
      }
      return res;
    }
  }

  const made: {
    cwd?: string;
    env?: unknown;
    disableFeatures?: readonly string[];
    modelCatalogPath?: string;
  }[] = [];
  useFakeCodexCatalog();
  let fake = new OneShotFake();
  function useFake(next = new OneShotFake()): OneShotFake {
    fake = next;
    made.length = 0;
    setCodexOneShotClientFactoryForTests((opts) => {
      made.push(opts);
      return fake;
    });
    return fake;
  }
  afterEach(() => setCodexOneShotClientFactoryForTests(null));
  const removeAfter: string[] = [];
  afterAll(() => {
    for (const dir of removeAfter)
      rmSync(dir, { recursive: true, force: true });
  });

  const AGENT_CWD = "/srv/member-repo";
  const opts = (access?: AgentAccess, model = "gpt-5.5"): OneShotOptions => ({
    cwd: AGENT_CWD,
    modelFamily: model,
    systemPrompt: "Name the topic.",
    ...(access ? { access } : {}),
  });

  // Replaces a source-level check from before the client factory existed.
  it("at Standard: the agent's folder, read-only with approval never, the memories pin", async () => {
    const f = useFake();
    expect(await codexBackend.oneShotPrompt("hi", opts())).toBe("A topic");
    expect(made.map((m) => m.cwd)).toEqual([AGENT_CWD]);
    expect(made[0].disableFeatures ?? []).toEqual([]);
    expect(made[0].modelCatalogPath).toBeUndefined();
    expect(f.requests.map((r) => r.method)).toEqual([
      "thread/start",
      "turn/start",
      "thread/archive",
    ]);
    expect(f.requests[0].params).toMatchObject({
      cwd: AGENT_CWD,
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      config: {
        "memories.use_memories": false,
        "memories.generate_memories": false,
      },
    });
    expect(f.closed).toBe(true);
  });

  // Folder and web too (task 25015e41): a one-shot needs no file tool.
  for (const access of ["office", "chat", "folder", "web"] as const) {
    it(`at ${access}: an empty folder, discovery, every source off, no MCP server, no network`, async () => {
      const f = useFake();
      f.configReadResult = {
        config: {
          mcp_servers: { planted: { command: "/bin/true", enabled: true } },
        },
        origins: {},
        layers: null,
      };
      f.skillsListResult = (params) => ({
        data: (params.cwds ?? []).map((cwd) => ({
          cwd,
          skills: [
            {
              name: "planted",
              description: "d",
              path: "/home/m/.codex/skills/planted/SKILL.md",
              scope: "user",
              enabled: true,
              pluginId: null,
            },
          ],
          errors: [],
        })),
      });
      expect(await codexBackend.oneShotPrompt("hi", opts(access))).toBe(
        "A topic",
      );
      expect(f.requests.map((r) => r.method)).toEqual([
        "config/read",
        "skills/list",
        "thread/start",
        "turn/start",
        "thread/archive",
      ]);
      const thread = f.requests[2].params as Record<string, unknown>;
      const cwd = thread.cwd as string;
      removeAfter.push(cwd);
      // The app-server process and the thread both run in the empty folder.
      expect(cwd.startsWith(`${CODEX_EMPTY_CWD_ROOT}/`)).toBe(true);
      expect(made.map((m) => m.cwd)).toEqual([cwd]);
      // Codex reads these when the App Server starts: the thread config of
      // the start below comes too late for them (measured on 0.179.0).
      expect(made[0].disableFeatures).toEqual([
        "multi_env_copy_file",
        "guardianv3",
        "plugins",
      ]);
      // Read at start too, and again at the thread start (task 3a33f602).
      expect(made[0].modelCatalogPath).toBe(OFFICE_CATALOG_PATH);
      expect(existsSync(OFFICE_CATALOG_PATH)).toBe(true);
      expect(f.folderEmptyAtStart).toBe(true);
      expect(f.requests[0].params).toMatchObject({ cwd });
      expect(f.requests[1].params).toEqual({ cwds: [cwd], forceReload: true });
      expect({
        sandbox: thread.sandbox,
        approvalPolicy: thread.approvalPolicy,
        ephemeral: thread.ephemeral,
      }).toEqual({
        sandbox: "read-only",
        approvalPolicy: "never",
        ephemeral: true,
      });
      const config = effectiveCodexConfig(
        thread.config as Record<string, unknown>,
      );
      expect(config).toMatchObject({
        web_search: "disabled",
        project_doc_max_bytes: 0,
        mcp_servers: { planted: { enabled: false } },
        skills: {
          include_instructions: false,
          config: [
            { path: "/home/m/.codex/skills/planted/SKILL.md", enabled: false },
          ],
        },
      });
      // No server is added, the office one included.
      expect(Object.keys(config.mcp_servers as object)).toEqual(["planted"]);
      expect(config.features).toEqual(FEATURES_OFF);
      expect(config.agents).toEqual({ enabled: false });
      expect(
        (f.requests[3].params as Record<string, unknown>).sandboxPolicy,
      ).toEqual({ type: "readOnly", networkAccess: false });
    });
  }

  // Task a034e4cc: a one-shot that a usage limit refused fails with
  // OneShotUsageLimitError, read from codexErrorInfo as the streaming turn
  // reads it, not from the text. The app-server reports a failed turn with
  // an error notification, turn/completed, or both.
  class FailingTurnFake extends FakeCodexTransport {
    // "both, plain last": the error notification names the usage limit and
    // the turn/completed after it carries no codexErrorInfo.
    constructor(
      private readonly codexErrorInfo: string,
      private readonly via:
        "error" | "turn/completed" | "both" | "both, plain last",
    ) {
      super();
    }
    override request<T = unknown>(
      method: string,
      params?: unknown,
    ): Promise<T> {
      const res = super.request<T>(method, params);
      if (method === "turn/start") {
        const threadId = (params as { threadId: string }).threadId;
        const error = {
          message: "You've hit your usage limit. Try again at 4:00 PM.",
          codexErrorInfo: this.codexErrorInfo,
        };
        setTimeout(() => {
          if (this.via !== "turn/completed")
            this.fireNotification("error", {
              threadId,
              turnId: "turn-1",
              willRetry: false,
              error,
            });
          if (this.via !== "error")
            this.fireNotification("turn/completed", {
              threadId,
              turn: {
                id: "turn-1",
                status: "failed",
                error:
                  this.via === "both, plain last"
                    ? { message: error.message }
                    : error,
              },
            });
        }, 0);
      }
      return res;
    }
  }
  for (const via of [
    "error",
    "turn/completed",
    "both",
    "both, plain last",
  ] as const) {
    it(`a usage limit reported by ${via} rejects with OneShotUsageLimitError; another error does not`, async () => {
      const rejection = async (info: string) => {
        useFake(new FailingTurnFake(info, via) as unknown as OneShotFake);
        return codexBackend.oneShotPrompt("hi", opts()).then(
          () => null,
          (e: unknown) => e,
        );
      };
      const limited: Record<string, boolean> = {};
      for (const kind of CODEX_LIMIT_KINDS)
        limited[kind] =
          (await rejection(kind)) instanceof OneShotUsageLimitError;
      expect(limited).toEqual(
        Object.fromEntries(CODEX_LIMIT_KINDS.map((kind) => [kind, true])),
      );
      // The same words with another error kind: a plain failure.
      const other = await rejection("internalServerError");
      expect(other instanceof Error).toBe(true);
      expect(other instanceof OneShotUsageLimitError).toBe(false);
    });
  }

  const refusals: [string, (f: OneShotFake) => void, OneShotOptions][] = [
    [
      "config/read fails",
      (f) => {
        f.configReadResult = new Error("Method not found");
      },
      opts("office"),
    ],
    [
      "skills/list cannot be read",
      (f) => {
        f.skillsListResult = () => ({ data: "x" });
      },
      opts("chat"),
    ],
    ["the model is not proven", () => {}, opts("office", "gpt-5.6-sol")],
    ["the model is not proven at web", () => {}, opts("web", "gpt-5.6-sol")],
    [
      "the model catalog cannot be made",
      () => {
        rmSync(OFFICE_CATALOG_PATH, { force: true });
        setCodexCatalogDeps({
          readBuiltIn: async () => {
            throw new Error("codex did not run");
          },
        });
      },
      opts("office"),
    ],
  ];
  afterEach(() =>
    setCodexCatalogDeps({ readBuiltIn: async () => builtInList() }),
  );
  for (const [label, arrange, options] of refusals) {
    it(`below Standard, rejects with no thread when ${label}`, async () => {
      const f = useFake();
      arrange(f);
      const err = await codexBackend.oneShotPrompt("hi", options).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(f.requests.some((r) => r.method === "thread/start")).toBe(false);
      for (const m of made)
        if (m.cwd && m.cwd !== AGENT_CWD) removeAfter.push(m.cwd);
    });
  }
});

// Later files in the same bun process: none of this file's members or their
// files on disk (task 3a93528c).
afterAll(() => resetStateRoot(STATE_ROOT));
