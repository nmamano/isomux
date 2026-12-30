// The office's mail account and sending (task 3be8a01f, part 2).
//
// What this freezes:
//   - plaintext SMTP only to a loopback host, decided on the parsed address,
//     never on a string prefix ("127.attacker.example" is a remote host);
//   - nodemailer options per TLS mode: certificate always verified, STARTTLS
//     required on starttls, short connection/greeting/socket timeouts (the
//     owner's routes wait on the send, and the office cuts a request at 120 s);
//   - the settings file and the mail dir are owner-only on disk, the password
//     never comes back on a read, a save without a password keeps it, and the
//     mail dir is one of the credential dirs the file routes and hooks refuse;
//   - a failed send never throws, its error is one short line without the
//     password, and 3 failures in a row call the owners' page once;
//   - one real send through nodemailer to an SMTP stub on 127.0.0.1.
//
// Seam: startTestServer() for a clean STATE_ROOT. Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { createServer, type Server, type Socket } from "net";
import { statSync, existsSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  isLoopbackSmtpHost,
  loadMailSettings,
  saveMailSettings,
  clearMailSettings,
  toMailSettingsWire,
  MAIL_SETTINGS_FILE,
  type MailSettings,
  type SmtpMailSettings,
} from "../mail/mail-settings.ts";
import { MAIL_DIR } from "../mail/member-emails.ts";
import {
  buildTransportOptions,
  sendMail,
  mailLastError,
  setOnMailFailureStreak,
  setMailTransportForTest,
} from "../mail/mail-send.ts";
import { isCredentialStorePath } from "../credential-store-paths.ts";
import { STATE_ROOT } from "../config.ts";
import type { MailSettingsReq } from "../../shared/contract-shapes.ts";

const PASSWORD = "pw-SECRET-7f3a91";

let server: TestServer | null = null;
afterEach(async () => {
  try {
    setMailTransportForTest(null);
    setOnMailFailureStreak(() => {});
  } catch {
    // The stub throws; nothing to undo then.
  }
  await server?.stop();
  server = null;
});

function req(over: Partial<MailSettingsReq> = {}): MailSettingsReq {
  return {
    host: "smtp.example.com",
    port: 465,
    tls: "implicit",
    user: "office@example.com",
    password: PASSWORD,
    from: "office@example.com",
    ...over,
  };
}

function settings(over: Partial<SmtpMailSettings> = {}): SmtpMailSettings {
  return {
    mode: "smtp",
    host: "smtp.example.com",
    port: 465,
    tls: "implicit",
    user: "office@example.com",
    password: PASSWORD,
    from: "office@example.com",
    preset: null,
    ...over,
  };
}

// The stored SMTP password (part 6: the settings are smtp or relay).
function storedPassword(): string | undefined {
  const s = loadMailSettings();
  return s?.mode === "smtp" ? s.password : undefined;
}

function saveOk(r: MailSettingsReq): MailSettings {
  const saved = saveMailSettings(r);
  if (!saved.ok) throw new Error(`save refused: ${saved.message}`);
  return saved.settings;
}

describe("mail: plaintext only to a loopback host", () => {
  it.each([
    ["127.0.0.1", true],
    ["127.1.2.3", true],
    ["::1", true],
    ["localhost", true],
    ["LOCALHOST", true],
    ["127.attacker.example", false],
    ["127.0.0.1.attacker.example", false],
    ["localhost.attacker.example", false],
    ["10.0.0.5", false],
    ["::ffff:10.0.0.5", false],
    ["smtp.example.com", false],
    ["", false],
  ])("isLoopbackSmtpHost(%p) is %p", (host, want) => {
    expect(isLoopbackSmtpHost(host)).toBe(want);
  });

  it("a save with TLS off is refused for a remote host and accepted for loopback", async () => {
    server = await startTestServer();
    for (const host of ["smtp.example.com", "127.attacker.example"]) {
      const r = saveMailSettings(req({ host, port: 25, tls: "none" }));
      expect({ host, ok: r.ok }).toEqual({ host, ok: false });
    }
    expect(loadMailSettings()).toBeNull();
    for (const host of ["127.0.0.1", "::1", "localhost"]) {
      const r = saveMailSettings(req({ host, port: 25, tls: "none" }));
      expect({ host, ok: r.ok }).toEqual({ host, ok: true });
    }
    // TLS on: any host.
    expect(saveMailSettings(req({ tls: "starttls", port: 587 })).ok).toBe(true);
  });

  it("a save without host, port, user or From is refused", async () => {
    server = await startTestServer();
    for (const bad of [
      { host: "" },
      { port: 0 },
      { port: 70000 },
      { user: "" },
      { from: "" },
      { from: "not an address" },
    ] as Partial<MailSettingsReq>[]) {
      expect({ bad, ok: saveMailSettings(req(bad)).ok }).toEqual({
        bad,
        ok: false,
      });
    }
    expect(loadMailSettings()).toBeNull();
  });
});

describe("mail: nodemailer options", () => {
  function timeoutsOk(o: Record<string, unknown>) {
    for (const key of [
      "connectionTimeout",
      "greetingTimeout",
      "socketTimeout",
    ]) {
      const v = o[key];
      expect({
        key,
        ok: typeof v === "number" && v > 0 && v <= 20_000,
      }).toEqual({ key, ok: true });
    }
  }

  it("implicit TLS: secure, certificate verified, short timeouts, the account's login", () => {
    const o = buildTransportOptions(settings());
    expect(o).toMatchObject({
      host: "smtp.example.com",
      port: 465,
      secure: true,
      auth: { user: "office@example.com", pass: PASSWORD },
    });
    expect(
      (o.tls as { rejectUnauthorized?: unknown })?.rejectUnauthorized,
    ).toBe(true);
    timeoutsOk(o);
  });

  it("STARTTLS: not secure at connect, TLS required before login, certificate verified", () => {
    const o = buildTransportOptions(
      settings({ host: "smtp.mail.me.com", port: 587, tls: "starttls" }),
    );
    expect(o).toMatchObject({ port: 587, secure: false, requireTLS: true });
    expect(
      (o.tls as { rejectUnauthorized?: unknown })?.rejectUnauthorized,
    ).toBe(true);
    expect(o.ignoreTLS).not.toBe(true);
    timeoutsOk(o);
  });

  it("TLS off (loopback relay): no TLS required, short timeouts", () => {
    const o = buildTransportOptions(
      settings({ host: "127.0.0.1", port: 25, tls: "none" }),
    );
    expect(o).toMatchObject({ host: "127.0.0.1", port: 25, secure: false });
    expect(o.requireTLS).not.toBe(true);
    timeoutsOk(o);
  });
});

describe("mail: the settings file", () => {
  it("is owner-only on disk, never shows the password, and keeps it on a save without one", async () => {
    server = await startTestServer();
    saveOk(req());
    expect(statSync(MAIL_SETTINGS_FILE).mode & 0o777).toBe(0o600);
    expect(statSync(MAIL_DIR).mode & 0o777).toBe(0o700);

    const wire = toMailSettingsWire(loadMailSettings());
    expect(wire).toMatchObject({
      configured: true,
      host: "smtp.example.com",
      passwordSet: true,
    });
    expect(JSON.stringify(wire)).not.toContain(PASSWORD);

    // A save with no password, or an empty one, keeps the stored one.
    saveOk(req({ password: undefined, port: 587, tls: "starttls" }));
    expect(storedPassword()).toBe(PASSWORD);
    saveOk(req({ password: "" }));
    expect(storedPassword()).toBe(PASSWORD);
    saveOk(req({ password: "new-pass-2" }));
    expect(storedPassword()).toBe("new-pass-2");

    // A cold load reads the file, not a cache.
    server = await server.restart();
    expect(storedPassword()).toBe("new-pass-2");
    expect(statSync(MAIL_SETTINGS_FILE).mode & 0o777).toBe(0o600);

    clearMailSettings();
    expect(loadMailSettings()).toBeNull();
    expect(existsSync(MAIL_SETTINGS_FILE)).toBe(false);
    expect(toMailSettingsWire(null)).toMatchObject({
      configured: false,
      passwordSet: false,
    });
  });

  it("the mail dir is a credential dir for the file routes and the hooks", () => {
    expect(
      isCredentialStorePath(join(STATE_ROOT, "mail", "settings.json")),
    ).toBe(true);
    expect(
      isCredentialStorePath(join(STATE_ROOT, "mail", "member-emails.json")),
    ).toBe(true);
  });
});

describe("mail: a failed send", () => {
  it("returns an error instead of throwing, as one short line without the password", async () => {
    server = await startTestServer();
    saveOk(req());
    setMailTransportForTest(async () => {
      throw new Error(
        `535 auth failed for office@example.com/${PASSWORD}\r\nX-Injected: 1\n` +
          "y".repeat(5000),
      );
    });
    const r = await sendMail("test", "owner@example.com", {
      memberName: "Morgan",
      officeName: "Acme",
    });
    expect(r.ok).toBe(false);
    const err = r.ok ? "" : r.error;
    const last = mailLastError();
    expect(last).not.toBeNull();
    for (const text of [err, last!.message]) {
      expect(text).not.toContain(PASSWORD);
      expect(/[\r\n]/.test(text)).toBe(false);
      expect(text.length).toBeLessThanOrEqual(1000);
      // Still says something: the SMTP code reaches the owner.
      expect(text).toContain("535");
    }
  });

  it("with no mail set up, fails without calling the transport", async () => {
    server = await startTestServer();
    let calls = 0;
    setMailTransportForTest(async () => {
      calls++;
    });
    const r = await sendMail("test", "owner@example.com", {
      memberName: "Morgan",
      officeName: "Acme",
    });
    expect(r.ok).toBe(false);
    expect(calls).toBe(0);
  });

  it("3 failures in a row call the owners' page once; a success starts the count again", async () => {
    server = await startTestServer();
    saveOk(req());
    const pages: string[] = [];
    setOnMailFailureStreak((m) => pages.push(m));
    let fail = true;
    setMailTransportForTest(async () => {
      if (fail) throw new Error("421 try later");
    });
    const send = () =>
      sendMail("test", "owner@example.com", {
        memberName: "Morgan",
        officeName: "Acme",
      });

    await send();
    await send();
    expect(pages.length).toBe(0);
    await send();
    expect(pages.length).toBe(1);
    await send();
    await send();
    expect(pages.length).toBe(1);

    fail = false;
    expect((await send()).ok).toBe(true);
    fail = true;
    await send();
    await send();
    expect(pages.length).toBe(1);
    await send();
    expect(pages.length).toBe(2);
  });
});

// A minimal SMTP server: no TLS, offers AUTH PLAIN, records what it got.
function smtpStub(): Promise<{
  port: number;
  got: { auth: string | null; from: string[]; rcpt: string[]; data: string };
  close: () => void;
}> {
  const got = {
    auth: null as string | null,
    from: [] as string[],
    rcpt: [] as string[],
    data: "",
  };
  const sockets = new Set<Socket>();
  const srv: Server = createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    let buf = "";
    let inData = false;
    sock.write("220 stub ESMTP\r\n");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          got.data += buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          sock.write("250 queued\r\n");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith("EHLO") || cmd.startsWith("HELO"))
          sock.write("250-stub\r\n250-AUTH PLAIN\r\n250 OK\r\n");
        else if (cmd.startsWith("AUTH PLAIN")) {
          got.auth = line.slice("AUTH PLAIN ".length);
          sock.write("235 ok\r\n");
        } else if (cmd.startsWith("MAIL FROM")) {
          got.from.push(line);
          sock.write("250 ok\r\n");
        } else if (cmd.startsWith("RCPT TO")) {
          got.rcpt.push(line);
          sock.write("250 ok\r\n");
        } else if (cmd === "DATA") {
          inData = true;
          sock.write("354 go\r\n");
        } else if (cmd === "QUIT") {
          sock.write("221 bye\r\n");
          sock.end();
        } else if (cmd === "RSET" || cmd === "NOOP") sock.write("250 ok\r\n");
        else sock.write("502 no\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        got,
        close: () => {
          for (const s of sockets) s.destroy();
          srv.close();
        },
      });
    });
  });
}

describe("mail: a real send through nodemailer", () => {
  it("reaches a loopback SMTP server with the login, one recipient and a plain-text body", async () => {
    server = await startTestServer();
    const stub = await smtpStub();
    try {
      saveOk(req({ host: "127.0.0.1", port: stub.port, tls: "none" }));
      setMailTransportForTest(null);
      const r = await sendMail("test", "owner@example.com", {
        memberName: "Morgan",
        // A name with every character that would split a From header.
        officeName: 'Smith, "Jones" @ Co',
      });
      expect(r).toEqual({ ok: true });
      expect(stub.got.from).toEqual(["MAIL FROM:<office@example.com>"]);
      expect(stub.got.rcpt).toEqual(["RCPT TO:<owner@example.com>"]);
      const login = Buffer.from(stub.got.auth ?? "", "base64").toString("utf8");
      expect(login).toBe(`\0office@example.com\0${PASSWORD}`);
      const headers = stub.got.data.split("\r\n\r\n")[0].toLowerCase();
      expect(headers).toContain("to: owner@example.com");
      expect(headers.split("\r\n")).toContain(
        'from: "smith, \\"jones\\" @ co" <office@example.com>',
      );
      expect(headers).toMatch(/content-type: text\/plain/);
      expect(headers).not.toContain("text/html");
      expect(mailLastError()).toBeNull();
    } finally {
      stub.close();
    }
  });

  // normalizeEmail accepts a local part that is not a dot-atom (RFC 5321), so
  // such an address is stored in offices. SMTP takes it only in quotes.
  it.each([".first", "two..dots", "last."])(
    "sends from and to an address with the local part %p, in quotes",
    async (local) => {
      server = await startTestServer();
      const stub = await smtpStub();
      try {
        saveOk(
          req({
            host: "127.0.0.1",
            port: stub.port,
            tls: "none",
            from: `${local}@office.example`,
          }),
        );
        setMailTransportForTest(null);
        const vars = { memberName: "Morgan", officeName: "Acme" };
        const fromIt = await sendMail("test", "owner@example.com", vars);
        saveOk(req({ host: "127.0.0.1", port: stub.port, tls: "none" }));
        const toIt = await sendMail("test", `${local}@member.example`, vars);
        expect({
          fromIt,
          toIt,
          from: stub.got.from,
          rcpt: stub.got.rcpt,
        }).toEqual({
          fromIt: { ok: true },
          toIt: { ok: true },
          from: [
            `MAIL FROM:<"${local}"@office.example>`,
            "MAIL FROM:<office@example.com>",
          ],
          rcpt: [
            "RCPT TO:<owner@example.com>",
            `RCPT TO:<"${local}"@member.example>`,
          ],
        });
      } finally {
        stub.close();
      }
    },
  );
});
