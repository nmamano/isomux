// The Inbox card for lost sign-ins to MCP servers (task f4c08421) on the real
// server: the OAuth client on a stub authorization server, the member's
// socket and GET /api/asks, and the records in the state folder over a cold
// boot. The rules of the card are in server/mcp-sign-in-lost.test.ts.

import { afterEach, expect, it } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { ringsNobody } from "../asks.ts";
import { createMcpOAuth } from "../mcp-oauth.ts";
import { resetOAuthTokens } from "../mcp-oauth-tokens.ts";
import { createMcpServerSources } from "../mcp-servers.ts";
import * as managers from "../office-managers.ts";
import { MCP_SIGN_IN_LOST_FILE } from "../office-mcp-sign-in-lost.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { LEAK, MCP_URL, stubRig } from "./mcp-oauth-stub.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
  resetOAuthTokens();
});

async function office() {
  const rig = stubRig();
  server = await startTestServer({
    startServer: { connectionTestFetch: rig.fetch },
  });
  const owner = await server.seedOwner("Nil");
  const kim = await server.seedMember("Kim");
  const call = async (
    who: { rawSessionId: string },
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const res = await server!.http(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      rawSessionId: who.rawSessionId,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(res.status).toBeLessThan(300);
    return res.text();
  };
  // A sign-in as the card starts it. Where the browser lands.
  const signIn = async (
    who: { rawSessionId: string },
    base: string,
    askId?: string,
  ) => {
    const { authorizationUrl } = JSON.parse(
      await call(who, "POST", `${base}/mail/sign-in`, askId ? { askId } : {}),
    ) as { authorizationUrl: string };
    const { code, state } = rig.authorize(authorizationUrl);
    return call(
      who,
      "GET",
      `/api/mcp-oauth/callback?code=${code}&state=${state}`,
    );
  };
  const add = async (who: { rawSessionId: string }, base: string) => {
    await call(who, "POST", base, {
      name: "mail",
      url: MCP_URL,
      secret: null,
      oauth: {},
    });
    await signIn(who, base);
  };
  // The office's own refresh pass: the harness runs no timers. `later` is how
  // far its clock is ahead, so that a live token is due.
  const refresh = (later = 0) => {
    const { servers, secrets } = createMcpServerSources();
    return createMcpOAuth({
      servers,
      secrets,
      fetch: rig.fetch,
      redirectUri: () => "https://office.example.test/api/mcp-oauth/callback",
      now: () => Date.now() + later,
    }).refreshDue();
  };
  const cards = async (who: { rawSessionId: string }) =>
    (JSON.parse(await call(who, "GET", "/api/asks")) as AskMemberWire[]).filter(
      (ask) => ask.office?.feature === "mcp-sign-in",
    );
  return { rig, owner, kim, call, signIn, add, refresh, cards };
}

const OFFICE = "/api/office/mcp-servers";
const HOUR = 3600_000;

it("a refused refresh brings the card with its servers, a sign-in from it closes it, and a dismissed one stays away after a restart", async () => {
  const o = await office();
  const own = `/api/users/${o.kim.username}/mcp-servers`;
  await o.add(o.kim, own);
  expect(await o.cards(o.kim)).toEqual([]);

  const socket = await server!.connectWs(o.kim.rawSessionId);
  o.rig.refuseRefresh = true;
  await o.refresh(HOUR);
  const SERVERS = [{ name: "mail", scope: "personal" as const }];
  // The push, not only the next read, has what the buttons need.
  const push = (await socket.waitFor("ask_upserted")) as unknown as {
    entry: AskMemberWire;
  };
  expect(push.entry.mcpSignIns).toEqual(SERVERS);
  const [card, ...more] = await o.cards(o.kim);
  expect(more.length).toBe(0);
  expect(card).toMatchObject({
    id: push.entry.id,
    mcpSignIns: SERVERS,
    // For a client from before the buttons.
    link: "/integrations/mcp",
  });
  // Its name is code, as in the list of several.
  expect(card.prompt).toContain("`mail`");
  expect(ringsNobody(managers.askStore!.get(card.id)!)).toBe(true);
  expect(await o.cards(o.owner)).toEqual([]);

  o.rig.refuseRefresh = false;
  expect(await o.signIn(o.kim, own, card.id)).toContain(
    `/inbox/asks/${card.id}?mcpSignIn=ok`,
  );
  expect(await o.cards(o.kim)).toEqual([]);

  // Lost again, and dismissed.
  o.rig.refuseRefresh = true;
  await o.refresh(HOUR);
  const [second] = await o.cards(o.kim);
  await o.call(o.kim, "POST", `/api/asks/${second.id}/dismiss`, {});
  expect(statSync(MCP_SIGN_IN_LOST_FILE).mode & 0o777).toBe(0o600);
  const saved = readFileSync(MCP_SIGN_IN_LOST_FILE, "utf8");
  expect(saved).toContain("mail");
  expect(saved).not.toContain(LEAK);
  expect(saved).not.toContain(MCP_URL);
  server = await server!.restart({ beforeBoot: resetOAuthTokens });
  await o.refresh();
  expect(await o.cards(o.kim)).toEqual([]);
  // The refusal did come: the row says so.
  const { servers } = JSON.parse(await o.call(o.kim, "GET", own)) as {
    servers: { oauth: { signInNeeded: boolean } }[];
  };
  expect(servers.map((s) => s.oauth.signInNeeded)).toEqual([true]);
});

it("an office server's card goes to the owner, and goes when the server is removed", async () => {
  const o = await office();
  await o.add(o.owner, OFFICE);
  o.rig.refuseRefresh = true;
  await o.refresh(HOUR);
  const [card] = await o.cards(o.owner);
  expect(card.mcpSignIns).toEqual([{ name: "mail", scope: "office" }]);
  expect(await o.cards(o.kim)).toEqual([]);
  await o.call(o.owner, "DELETE", `${OFFICE}/mail`);
  expect(await o.cards(o.owner)).toEqual([]);
});

it("a server that gave no refresh token brings no card, also after a restart", async () => {
  const o = await office();
  o.rig.noRefreshToken = true;
  await o.add(o.owner, OFFICE);
  await o.refresh(2 * HOUR);
  server = await server!.restart({ beforeBoot: resetOAuthTokens });
  await o.refresh();
  // Its row offers the sign-in.
  const { servers } = JSON.parse(await o.call(o.owner, "GET", OFFICE)) as {
    servers: { oauth: { signInNeeded: boolean } }[];
  };
  expect(servers.map((s) => s.oauth.signInNeeded)).toEqual([true]);
  expect(await o.cards(o.owner)).toEqual([]);
});
