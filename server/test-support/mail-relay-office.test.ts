// The office side of Hosted Isomux's mail relay (task 3be8a01f part 6a): a
// Hosted office with no mail account of its own pastes a relay key in
// Settings -> Mail, and its mails go to the relay as fields, never as a mail.
//
// What this freezes:
//   - only a Hosted office may save a relay key; the key has the relay's
//     shape; no read shows it, and it is the only thing in the file;
//   - each relay call is one POST with the key as Bearer, no redirect
//     followed, and a body of exactly {to, kind, memberName, officeName,
//     token?, language?}: the /i/ token of a link kind (the real one: it
//     signs in), never a link, never the key;
//   - the wall's sign-in mail is kind email-code, sent once whatever the
//     relay answers (no link-only fallback, task c87cb819); the owner's
//     invite is kind invite-code with no token;
//   - the answers: 200 sends; 400, 401 and 429 each have their line; a 3xx,
//     a 5xx, a network error or a body that never ends is "did not answer",
//     inside the deadline; the key is in no error;
//   - a file from before part 6 (no mode) is still an SMTP account; a switch
//     from the relay to SMTP needs the password typed.
//
// Seam: setMailRelayForTest (url, fetch, deadline). The relay itself is in
// control-plane/mail-relay.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "fs";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import {
  MIN,
  api,
  acceptForm,
  capture,
  code,
  fx,
  isLive,
  pendingMember,
  resetEmailFixture,
  sent,
  setEmail,
  setSwitch,
  wallAndWait,
  wallRowLive,
} from "./email-sign-in-fixture.ts";
import { listInvites } from "../auth.ts";
import {
  RELAY_ERRORS,
  mailLastError,
  setMailRelayForTest,
  setOnMailFailureStreak,
  type RelayBody,
} from "../mail/mail-send.ts";
import { emailCodeOf } from "../mail/email-code.ts";
import { _testSetEmailLinkClock } from "../mail/email-sign-in-limits.ts";
import { MAIL_SETTINGS_FILE } from "../mail/mail-settings.ts";
import { getMemberEmail } from "../mail/member-emails.ts";
import { getUserByName } from "../users.ts";

afterEach(async () => {
  setMailRelayForTest(null);
  await resetEmailFixture();
});

const HOSTED = "https://acme.isomux.app";
const SELF = "https://office.example.test";
const RELAY_URL = "https://relay.example.test/api/mail/v1/send";
const KEY = "imr_" + "k".repeat(20) + "-_" + "7".repeat(21);
const SMTP = {
  host: "127.0.0.1",
  port: 2525,
  tls: "none",
  user: "office@example.com",
  password: "pw-SECRET-7f3a91",
  from: "office@example.com",
};

interface Call {
  url: string;
  method: string;
  redirect: string | undefined;
  authorization: string | null;
  body: Record<string, unknown>;
  raw: string;
}

// The relay as the office sees it: each call recorded, each answer from
// `respond` (a Response, or a thrown error for no answer).
function fakeRelay(
  respond: () => Response | Promise<Response> = () =>
    Response.json({ ok: true }),
  timeoutMs?: number,
) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof init?.body === "string" ? init.body : "";
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      redirect: init?.redirect,
      authorization: headers.get("authorization"),
      body: JSON.parse(raw || "{}"),
      raw,
    });
    return respond();
  }) as typeof fetch;
  setMailRelayForTest({ url: RELAY_URL, fetchImpl, timeoutMs });
  return calls;
}

async function officeAt(
  origin: string,
): Promise<{ srv: TestServer; owner: SeededIdentity }> {
  let srv = (fx.server = await startTestServer());
  const owner = await srv.seedOwner("Morgan");
  const r = await api(srv, "/api/office/access", {
    method: "PUT",
    session: owner.rawSessionId,
    body: { externalAccess: true, publicOrigin: origin },
  });
  if (r.status !== 200) throw new Error(`access PUT: ${r.status}`);
  srv = fx.server = await srv.restart();
  capture();
  return { srv, owner };
}

const putMail = (srv: TestServer, owner: SeededIdentity, body: unknown) =>
  api(srv, "/api/mail-settings", {
    method: "PUT",
    session: owner.rawSessionId,
    body,
  });
const getMail = (srv: TestServer, owner: SeededIdentity) =>
  api(srv, "/api/mail-settings", { session: owner.rawSessionId });
const testMail = (srv: TestServer, owner: SeededIdentity) =>
  api(srv, "/api/mail-settings/test", {
    method: "POST",
    session: owner.rawSessionId,
  });

// A Hosted office on the relay with Morgan's own address confirmed through
// it: the confirm mail's token, accepted in Morgan's browser.
async function relayOffice() {
  const { srv, owner } = await officeAt(HOSTED);
  const calls = fakeRelay();
  expect((await putMail(srv, owner, { mode: "relay", key: KEY })).status).toBe(
    200,
  );
  await setEmail(srv, owner, "Morgan", "morgan@example.com");
  const confirm = calls.find((c) => c.body.kind === "confirm");
  expect(confirm).toBeDefined();
  await acceptForm(srv, String(confirm!.body.token), owner.rawSessionId);
  expect(
    getMemberEmail(getUserByName("Morgan")!.id)?.confirmedAt ?? null,
  ).not.toBeNull();
  calls.length = 0;
  return { srv, owner, calls };
}

describe("saving a relay key", () => {
  it("a Hosted office saves a key; no read shows it, and the file holds only the mode and the key", async () => {
    const { srv, owner } = await officeAt(HOSTED);
    expect((await getMail(srv, owner)).body.relayAvailable).toBe(true);
    const saved = await putMail(srv, owner, {
      mode: "relay",
      key: `  ${KEY} `,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      configured: true,
      mode: "relay",
      keySet: true,
      passwordSet: false,
    });
    const read = await getMail(srv, owner);
    expect(read.body).toMatchObject({ mode: "relay", keySet: true });
    expect(
      JSON.stringify(saved.body) + JSON.stringify(read.body),
    ).not.toContain(KEY.slice(4));
    expect(JSON.parse(readFileSync(MAIL_SETTINGS_FILE, "utf8"))).toEqual({
      mode: "relay",
      key: KEY,
    });
    expect(statSync(MAIL_SETTINGS_FILE).mode & 0o777).toBe(0o600);
    // A save with no key keeps the stored one.
    expect((await putMail(srv, owner, { mode: "relay" })).status).toBe(200);
    expect(JSON.parse(readFileSync(MAIL_SETTINGS_FILE, "utf8")).key).toBe(KEY);
  });

  it("a key not of the relay's shape is refused, and nothing is saved", async () => {
    const { srv, owner } = await officeAt(HOSTED);
    for (const key of [
      KEY.slice(0, 30),
      KEY + "x",
      KEY.replace("imr_", "imx_"),
      `${KEY.slice(0, 20)} ${KEY.slice(21)}`,
      "",
    ])
      expect({
        key,
        status: (await putMail(srv, owner, { mode: "relay", key })).status,
      }).toEqual({ key, status: 422 });
    expect((await getMail(srv, owner)).body.configured).toBe(false);
  });

  it("a self-hosted office is not offered the relay and cannot save a key", async () => {
    const { srv, owner } = await officeAt(SELF);
    expect((await getMail(srv, owner)).body.relayAvailable).toBe(false);
    const r = await putMail(srv, owner, { mode: "relay", key: KEY });
    expect(r.status).toBe(422);
    expect((await getMail(srv, owner)).body.configured).toBe(false);
  });
});

describe("a relay call", () => {
  it("the confirm mail: one POST with the key as Bearer, no redirect, exactly the fields, and the real token", async () => {
    const { srv, owner } = await officeAt(HOSTED);
    const calls = fakeRelay();
    expect(
      (await putMail(srv, owner, { mode: "relay", key: KEY })).status,
    ).toBe(200);
    await setEmail(srv, owner, "Morgan", "morgan@example.com");
    expect(calls.length).toBe(1);
    const c = calls[0];
    expect({
      url: c.url,
      method: c.method,
      redirect: c.redirect,
      authorization: c.authorization,
    }).toEqual({
      url: RELAY_URL,
      method: "POST",
      redirect: "manual",
      authorization: `Bearer ${KEY}`,
    });
    const body = c.body as unknown as RelayBody;
    expect(Object.keys(body).sort()).toEqual(
      ["kind", "language", "memberName", "officeName", "to", "token"].filter(
        (k) => k in body,
      ),
    );
    expect(body).toMatchObject({
      to: "morgan@example.com",
      kind: "confirm",
      memberName: "Morgan",
    });
    expect(typeof body.officeName).toBe("string");
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Never a link, never the key, and nothing went to SMTP.
    expect(c.raw).not.toContain("/i/");
    expect(c.raw).not.toContain("http");
    expect(c.raw).not.toContain(KEY.slice(4));
    expect(sent).toEqual([]);
    // The token is the confirm link's: accepting it confirms the address.
    expect(isLive(body.token!)).toBe(true);
    await acceptForm(srv, body.token!, owner.rawSessionId);
    expect(
      getMemberEmail(getUserByName("Morgan")!.id)?.confirmedAt ?? null,
    ).not.toBeNull();
  });

  it("the test mail has no token; the wall's sign-in mail is kind email-code with a live token and no code", async () => {
    const { srv, owner, calls } = await relayOffice();
    const t = await testMail(srv, owner);
    expect(t.status).toBe(200);
    expect(calls.length).toBe(1);
    expect(calls[0].body.kind).toBe("test");
    expect("token" in calls[0].body).toBe(false);
    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    calls.length = 0;
    await wallAndWait(srv, "morgan@example.com");
    expect(calls.map((c) => c.body.kind)).toEqual(["email-code"]);
    expect(wallRowLive(String(calls[0].body.token))).toBe(true);
    expect(calls[0].raw).not.toContain("http");
    // The relay derives the code from the token (task f483767d): the body
    // carries the same fields as before, never the code.
    expect(Object.keys(calls[0].body).sort()).toEqual(
      ["kind", "language", "memberName", "officeName", "to", "token"].filter(
        (k) => k in calls[0].body,
      ),
    );
    expect(calls[0].raw).not.toContain(
      emailCodeOf(String(calls[0].body.token)),
    );
  });
});

describe("a refused code mail (task c87cb819: no link-only fallback)", () => {
  it("a mail the relay refuses counts as one failure each: the owners' page comes at the third mail", async () => {
    const { srv, owner } = await relayOffice();
    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    let pages = 0;
    setOnMailFailureStreak(() => pages++);
    try {
      const calls = fakeRelay(() =>
        Response.json({ error: "bad_request" }, { status: 400 }),
      );
      const pagesAfter: number[] = [];
      for (let i = 0; i < 3; i++) {
        _testSetEmailLinkClock(() => Date.now() + (i + 1) * 61 * MIN);
        await wallAndWait(srv, "morgan@example.com");
        pagesAfter.push(pages);
      }
      expect(calls.map((c) => c.body.kind)).toEqual([
        "email-code",
        "email-code",
        "email-code",
      ]);
      expect(pagesAfter).toEqual([0, 0, 1]);
      expect(mailLastError()?.message).toBe(RELAY_ERRORS.refused);
    } finally {
      setOnMailFailureStreak(() => {});
    }
  });

  it("no second call on 400, 401, 429, a 5xx or no answer", async () => {
    const { srv, owner } = await relayOffice();
    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    const answers: [string, () => Response][] = [
      ["400", () => Response.json({ error: "bad_request" }, { status: 400 })],
      ["401", () => Response.json({ error: "bad_key" }, { status: 401 })],
      ["429", () => Response.json({ error: "daily_cap" }, { status: 429 })],
      ["503", () => Response.json({}, { status: 503 })],
      [
        "network",
        () => {
          throw new TypeError("fetch failed");
        },
      ],
    ];
    let i = 0;
    for (const [name, respond] of answers) {
      const calls = fakeRelay(respond);
      _testSetEmailLinkClock(() => Date.now() + ++i * 61 * MIN);
      await wallAndWait(srv, "morgan@example.com");
      expect({ name, kinds: calls.map((c) => c.body.kind) }).toEqual({
        name,
        kinds: ["email-code"],
      });
    }
  });
});

describe("the owner's invite on the relay (task c87cb819)", () => {
  it("is kind invite-code with no token and no link, and mints nothing", async () => {
    const { srv, owner, calls } = await relayOffice();
    expect((await setSwitch(srv, owner, true)).status).toBe(200);
    await pendingMember(srv, owner, "Neo", "neo@example.com");
    calls.length = 0;
    const before = listInvites();
    const r = await api(srv, "/api/users/Neo/email/sign-in-link", {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect(r.status).toBe(200);
    expect(calls.map((c) => c.body.kind)).toEqual(["invite-code"]);
    expect(Object.keys(calls[0].body).sort()).toEqual(
      ["kind", "language", "memberName", "officeName", "to"].filter(
        (k) => k in calls[0].body,
      ),
    );
    expect(calls[0].body).toMatchObject({
      to: "neo@example.com",
      memberName: "Neo",
    });
    expect(calls[0].raw).not.toContain("http");
    expect(calls[0].raw).not.toContain("/i/");
    expect(listInvites()).toEqual(before);
    expect(sent).toEqual([]);
  });
});

describe("the relay's answers", () => {
  it("400, 401, 429 each have their line; a 3xx, a 5xx and a network error do not answer; the key is in no error", async () => {
    const { srv, owner } = await relayOffice();
    const cases: [string, () => Response, string][] = [
      [
        "400",
        () => Response.json({ error: "bad_request" }, { status: 400 }),
        RELAY_ERRORS.refused,
      ],
      [
        "401",
        () => Response.json({ error: "bad_key" }, { status: 401 }),
        RELAY_ERRORS.badKey,
      ],
      [
        "429",
        () => Response.json({ error: "daily_cap" }, { status: 429 }),
        RELAY_ERRORS.dailyCap,
      ],
      [
        "302",
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://evil.example/" },
          }),
        RELAY_ERRORS.noAnswer,
      ],
      [
        "503",
        () => Response.json({ error: "not_configured" }, { status: 503 }),
        RELAY_ERRORS.noAnswer,
      ],
      [
        "network",
        () => {
          throw new TypeError(`fetch failed for Bearer ${KEY}`);
        },
        RELAY_ERRORS.noAnswer,
      ],
    ];
    for (const [name, respond, line] of cases) {
      fakeRelay(respond);
      const r = await testMail(srv, owner);
      const read = await getMail(srv, owner);
      expect({
        name,
        status: r.status,
        code: code(r),
        lastError: (read.body.lastError as { message?: string } | null)
          ?.message,
      }).toEqual({ name, status: 502, code: "mail_failed", lastError: line });
      expect(JSON.stringify(r.body) + JSON.stringify(read.body)).not.toContain(
        KEY.slice(4),
      );
    }
    // The control: a 200 sends, and clears the last error.
    fakeRelay();
    expect((await testMail(srv, owner)).status).toBe(200);
    expect((await getMail(srv, owner)).body.lastError).toBeNull();
  });

  it("a relay that answers the headers but never the body does not answer, inside the deadline", async () => {
    const { srv, owner } = await relayOffice();
    fakeRelay(
      () =>
        new Response(
          new ReadableStream({
            start() {
              // Never enqueues, never closes.
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      300,
    );
    const started = Date.now();
    const r = await testMail(srv, owner);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r.status).toBe(502);
    expect(
      ((await getMail(srv, owner)).body.lastError as { message: string })
        .message,
    ).toBe(RELAY_ERRORS.noAnswer);
  });
});

describe("SMTP beside the relay", () => {
  it("a file from before part 6 (no mode) is still an SMTP account, with its link from the Public URL", async () => {
    const { srv, owner } = await officeAt(HOSTED);
    const calls = fakeRelay();
    expect((await putMail(srv, owner, SMTP)).status).toBe(200);
    const { mode: _mode, ...old } = JSON.parse(
      readFileSync(MAIL_SETTINGS_FILE, "utf8"),
    );
    writeFileSync(MAIL_SETTINGS_FILE, JSON.stringify(old), { mode: 0o600 });
    expect((await getMail(srv, owner)).body).toMatchObject({
      configured: true,
      mode: "smtp",
      host: "127.0.0.1",
      passwordSet: true,
    });
    await setEmail(srv, owner, "Morgan", "morgan@example.com");
    expect(calls).toEqual([]);
    expect(sent.map((m) => m.kind)).toEqual(["confirm"]);
    expect(sent[0].vars.link?.startsWith(`${HOSTED}/i/`)).toBe(true);
    expect(sent[0].text).toContain(sent[0].vars.link!);
  });

  it("relay to SMTP needs the password typed; SMTP to relay drops the password from the file", async () => {
    const { srv, owner } = await officeAt(HOSTED);
    expect((await putMail(srv, owner, SMTP)).status).toBe(200);
    expect(
      (await putMail(srv, owner, { mode: "relay", key: KEY })).status,
    ).toBe(200);
    expect(readFileSync(MAIL_SETTINGS_FILE, "utf8")).not.toContain(
      SMTP.password,
    );
    const { password: _pw, ...noPassword } = SMTP;
    expect((await putMail(srv, owner, noPassword)).status).toBe(422);
    expect((await getMail(srv, owner)).body.mode).toBe("relay");
    expect((await putMail(srv, owner, SMTP)).status).toBe(200);
    expect((await getMail(srv, owner)).body).toMatchObject({
      mode: "smtp",
      keySet: false,
    });
    expect(readFileSync(MAIL_SETTINGS_FILE, "utf8")).not.toContain(
      KEY.slice(4),
    );
  });
});
