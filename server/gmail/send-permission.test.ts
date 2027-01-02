// Google's permission to send (task 1afcdfba, part 4): when a sign-in asks for
// it, what the mailbox does without it, and what the agent is told. The rest of
// a sign-in is in connection.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GmailSignInReq } from "../../shared/gmail.ts";
import {
  READ_SCOPE,
  SEND_SCOPE,
  type GoogleClient,
} from "../test-support/gmail-fake-api.ts";
import {
  endGmailBenches,
  GmailBench,
  PRIMARY,
  SAM,
} from "../test-support/gmail-fixture.ts";
import { gmailMemberDir, readAccount } from "./store.ts";

afterEach(endGmailBenches);

const ask = (routeId?: string): GmailSignInReq => ({
  replies: { mode: "ask", ...(routeId ? { routeId } : {}) },
});
const keyOf = (client: GoogleClient): GmailSignInReq => ({
  clientId: client.id,
  clientSecret: client.secret,
  keyType: "web",
});

// Google's page for this sign-in, and the permissions it names.
function begin(bench: GmailBench, req: GmailSignInReq = {}) {
  const started = bench.supervisor.signIn(SAM, req);
  if (!started.ok) throw new Error(started.error);
  const { url } = started.res;
  const scopes = new URL(url).searchParams.get("scope")!.split(" ").toSorted();
  const finish = async (
    opts: { withoutSend?: boolean } = {},
    address: string = url,
  ) => {
    const result = await bench.supervisor.finish(
      SAM,
      bench.google.consent(address, opts),
    );
    await bench.settle();
    return result;
  };
  return { url, scopes, finish };
}
const canSend = (bench: GmailBench) => bench.supervisor.status(SAM)?.canSend;
const modes = (bench: GmailBench) =>
  bench.routes.rows(SAM).map((r) => r.replyMode ?? "read");
const BOTH = [READ_SCOPE, SEND_SCOPE].toSorted();

describe("a sign-in asks for the permission to send", () => {
  it("when the member wants it, or when a route needs it, and at no other time", async () => {
    const bench = new GmailBench();
    const key = bench.google.client();
    expect(begin(bench, keyOf(key)).scopes).toEqual([READ_SCOPE]);
    const first = begin(bench, { ...keyOf(key), ...ask() });
    expect(first.scopes).toEqual(BOTH);
    expect((await first.finish()).ok).toBe(true);
    const id = bench.route(PRIMARY, "mail");
    // It is there, but no route uses it.
    expect(begin(bench).scopes).toEqual([READ_SCOPE]);
    expect(bench.routes.update(SAM, id, { replyMode: "ask" }).ok).toBe(true);
    expect(begin(bench).scopes).toEqual(BOTH);
    expect(begin(bench, keyOf(bench.google.client())).scopes).toEqual(BOTH);
    expect(bench.routes.update(SAM, id, { replyMode: "read" }).ok).toBe(true);
    expect(begin(bench).scopes).toEqual([READ_SCOPE]);
  });
});

describe("the mailbox", () => {
  it("knows after a restart what Google gave, and a sign-in for reading alone ends it", async () => {
    const bench = new GmailBench();
    await bench.connect();
    expect(canSend(bench)).toBe(false);
    expect((await begin(bench, ask()).finish()).ok).toBe(true);
    expect(canSend(bench)).toBe(true);
    await bench.restart();
    expect(canSend(bench)).toBe(true);
    expect((await begin(bench).finish()).ok).toBe(true);
    expect(canSend(bench)).toBe(false);
    // A revoke would end the sign-in at work too: it is of the same project.
    expect(bench.google.revoked).toEqual([]);
    const mail = bench.google.mail();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("of an office from before this cannot send until a new sign-in", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const path = join(gmailMemberDir(bench.stateRoot, SAM), "account.json");
    const { scopes: _none, ...old } = JSON.parse(
      readFileSync(path, "utf8"),
    ) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify(old));
    await bench.restart();
    expect([canSend(bench), bench.state()]).toEqual([
      false,
      { state: "connected" },
    ]);
    expect((await begin(bench, ask()).finish()).ok).toBe(true);
    expect(canSend(bench)).toBe(true);
  });

  it("is kept when the member leaves the box for sending empty, and no route changes", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const [{ id }] = bench.routes.rows(SAM);
    expect((await begin(bench, ask(id)).finish({ withoutSend: true })).ok).toBe(
      true,
    );
    expect([canSend(bench), modes(bench)]).toEqual([false, ["read"]]);
    const mail = bench.google.mail();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("is not replaced by a sign-in that can send but not read", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const before = readAccount(bench.stateRoot, SAM);
    const [{ id }] = bench.routes.rows(SAM);
    const sign = begin(bench, ask(id));
    const url = new URL(sign.url);
    url.searchParams.set("scope", SEND_SCOPE);
    expect(await sign.finish({}, url.href)).toEqual({
      ok: false,
      error: "no_access",
    });
    expect(readAccount(bench.stateRoot, SAM)).toEqual(before);
    expect([canSend(bench), modes(bench)]).toEqual([false, ["read"]]);
    expect(bench.google.revoked).toEqual([]);
  });
});

describe("the route that the sign-in was for", () => {
  it("answers once Google gave the permission, and no other route does", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const other = bench.route({ kind: "sender", value: "shop.example" }, "b");
    expect((await begin(bench, ask(other)).finish()).ok).toBe(true);
    expect(modes(bench)).toEqual(["read", "ask"]);
  });

  it("is left alone when it is gone, and so is every route when the sign-in names none", async () => {
    for (const named of [true, false]) {
      const bench = new GmailBench();
      await bench.connect();
      const other = bench.route({ kind: "sender", value: "shop.example" }, "b");
      const sign = begin(bench, ask(named ? other : undefined));
      if (named) bench.routes.remove(SAM, other);
      expect((await sign.finish()).ok).toBe(true);
      expect([named, canSend(bench), modes(bench)]).toEqual([
        named,
        true,
        named ? ["read"] : ["read", "read"],
      ]);
    }
  });
});

it("a delivery says how to answer only on a route that may answer and can", async () => {
  const bench = new GmailBench();
  await bench.connect();
  const [{ id }] = bench.routes.rows(SAM);
  const offers = async () => {
    bench.google.mail({ text: "messaging_reply" });
    await bench.check();
    const [head] = bench.delivered.at(-1)!.text.split("<messaging-data>");
    return head.includes("messaging_reply") && head.includes(id);
  };
  expect(await offers()).toBe(false);
  expect((await begin(bench, ask(id)).finish()).ok).toBe(true);
  expect(await offers()).toBe(true);
  bench.routes.update(SAM, id, { replyMode: "read" });
  expect([canSend(bench), await offers()]).toEqual([true, false]);
  bench.routes.update(SAM, id, { replyMode: "ask" });
  expect((await begin(bench).finish({ withoutSend: true })).ok).toBe(true);
  expect(modes(bench)).toEqual(["ask"]);
  expect(await offers()).toBe(false);
});
