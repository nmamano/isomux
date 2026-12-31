// The office that the member's own settings steps run in (task e45ae707),
// through the real server: Morgan owns it, Casey is a member with its first
// room, and an agent of either asks. Shared by the routes-action-asks-*
// files.
//
// Call actionAskOffice() at the top of a test file: it stops the server after
// each test. An office that another fixture started goes in as `on`, and that
// fixture stops it.

import { afterEach, expect } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  startTestServer,
  type SeededIdentity,
  type StartTestServerOpts,
  type TestServer,
} from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import type { AgentInfo, AskEntry } from "../../shared/types.ts";

export interface Res {
  status: number;
  body: unknown;
}
export type StepBody = Record<string, unknown>;
// An office of another fixture: its owner Morgan, and the session of a member
// Casey when it has one.
export interface StartedOffice {
  srv: TestServer;
  owner: SeededIdentity;
  casey?: string;
}

const codeOf = (res: Res) =>
  (res.body as { error?: { code?: string } } | null)?.error?.code;
export const outcome = (res: Res) => ({
  status: res.status,
  code: codeOf(res),
});

async function read(res: Response): Promise<Res> {
  return { status: res.status, body: await res.json().catch(() => null) };
}

export function actionAskOffice() {
  let server: TestServer | null = null;
  const folders: string[] = [];
  const clients: Client[] = [];
  afterEach(async () => {
    for (const client of clients.splice(0))
      await client.close().catch(() => {});
    await server?.stop();
    server = null;
    for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
  });

  return async function office(
    opts: StartTestServerOpts = {},
    on?: StartedOffice,
  ) {
    const srv = on?.srv ?? (server = await startTestServer(opts));
    const morgan = on?.owner ?? (await srv.seedOwner("Morgan"));
    const casey = on?.casey
      ? { username: "Casey", rawSessionId: on.casey }
      : await srv.seedMember("Casey");
    const room = srv.agentManager.getRooms()[0].id;

    const asSession = async (
      session: string,
      method: string,
      path: string,
      body?: unknown,
    ): Promise<Res> =>
      read(
        await srv.http(path, {
          method,
          headers:
            body === undefined ? {} : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          rawSessionId: session,
        }),
      );
    const asAgent = async (
      agentId: string,
      method: string,
      path: string,
      body?: unknown,
    ): Promise<Res> =>
      read(
        await srv.http(path, {
          method,
          headers: {
            Authorization: `Bearer ${getAgentTokenRaw(agentId)}`,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );

    const members = {
      Morgan: {
        name: morgan.username,
        id: getUserByName(morgan.username)!.id,
        session: morgan.rawSessionId,
      },
      Casey: {
        name: casey.username,
        id: getUserByName(casey.username)!.id,
        session: casey.rawSessionId,
      },
    };
    const access = await asSession(
      members.Morgan.session,
      "PUT",
      `/api/users/${members.Casey.name}/access`,
      { allowedRooms: [room] },
    );
    expect(access.status).toBe(200);

    async function spawn(
      name: string,
      manager: "Morgan" | "Casey" = "Morgan",
      roomId: string = room,
    ): Promise<AgentInfo> {
      const cwd = mkdtempSync(join(tmpdir(), "own-settings-ask-"));
      folders.push(cwd);
      const agent = await srv.agentManager.spawn(
        name,
        cwd,
        "default",
        undefined,
        undefined,
        roomId,
        undefined,
        undefined,
        undefined,
        members[manager].name,
        "claude",
        undefined,
        members[manager].id,
      );
      if (!agent) throw new Error(`spawn failed: ${name}`);
      return agent;
    }

    // The asking agent's POST /asks; `member` names a member by username.
    const ask = (
      askerId: string,
      step: StepBody,
      member?: string,
    ): Promise<Res> =>
      asAgent(askerId, "POST", `/api/agents/${askerId}/asks`, {
        text: "Please change this.",
        step,
        ...(member ? { member } : {}),
      });
    async function opened(
      askerId: string,
      step: StepBody,
      member?: string,
    ): Promise<AskEntry> {
      const res = await ask(askerId, step, member);
      expect(outcome(res)).toEqual({ status: 201, code: undefined });
      return res.body as AskEntry;
    }
    const apply = (
      who: keyof typeof members,
      askId: string,
      body?: unknown,
    ): Promise<Res> =>
      asSession(
        members[who].session,
        "POST",
        `/api/asks/${askId}/action`,
        body,
      );

    async function askStatus(askerId: string, askId: string): Promise<string> {
      const res = await asAgent(
        askerId,
        "GET",
        `/api/agents/${askerId}/asks/${askId}`,
      );
      if (res.status !== 200) return String(res.status);
      return (
        (res.body as { closed?: { outcome: string } }).closed?.outcome ?? "open"
      );
    }
    async function closesDone(askerId: string, askId: string): Promise<void> {
      const deadline = Date.now() + 2000;
      let status = await askStatus(askerId, askId);
      while (status === "open" && Date.now() < deadline) {
        await Bun.sleep(10);
        status = await askStatus(askerId, askId);
      }
      expect(status).toBe("done");
    }
    // A reconcile that would close it runs on a hook, so give it a moment.
    async function staysOpen(askerId: string, askId: string): Promise<void> {
      await Bun.sleep(50);
      expect(await askStatus(askerId, askId)).toBe("open");
    }
    const openAsks = async (who: keyof typeof members): Promise<number> => {
      const res = await asSession(members[who].session, "GET", "/api/asks");
      return (res.body as unknown[]).length;
    };

    // The step lines in the agent's chat, as JSON.
    const stepLines = (agentId: string): string[] =>
      srv.agentManager
        .getAgentLogs(agentId)
        .filter((e) => e.kind === "system")
        .map((e) => JSON.stringify(e))
        .filter((json) => /systemEntries\.stepAsk\.\w+/.test(json));

    // open_ask from /mcp, which takes an agent below Standard: the stored
    // step, or null when it was refused.
    async function mcpAsk(agentId: string) {
      const lowered = await asSession(
        members.Morgan.session,
        "PUT",
        `/api/agents/${agentId}/access`,
        { access: "office" },
      );
      expect(lowered.status).toBe(200);
      const client = new Client({ name: "own-settings-ask", version: "0.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${srv.baseUrl}/mcp`), {
          requestInit: {
            headers: { Authorization: `Bearer ${getAgentTokenRaw(agentId)}` },
          },
        }),
      );
      clients.push(client);
      return async (step: StepBody): Promise<unknown> => {
        const res = (await client.callTool({
          name: "open_ask",
          arguments: { prompt: "Please change this.", step },
        })) as { isError?: boolean; content?: Array<{ text?: string }> };
        if (res.isError) return null;
        return (JSON.parse(res.content?.[0]?.text ?? "{}") as AskEntry).step;
      };
    }

    return {
      srv,
      room,
      members,
      asSession,
      asAgent,
      spawn,
      ask,
      opened,
      apply,
      askStatus,
      closesDone,
      staysOpen,
      openAsks,
      stepLines,
      mcpAsk,
    };
  };
}
export type ActionAskOffice = Awaited<
  ReturnType<ReturnType<typeof actionAskOffice>>
>;
