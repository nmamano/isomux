// Asks for the office's mail account and its sign-in by email code (task
// 2f2a947a), through the real server. An agent that could point the mail at a
// server it runs would read every sign-in code, so a step never names the
// server, the account or the password, and the port and TLS only while the mail
// goes to another machine. Apply sends the settings pages' own requests as the
// owner. A blocker is judged at the create and again at the Apply, as the
// settings can change in between.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { _testSetCompanySignInReady } from "../../shared/company-sign-in.ts";
import { MAIL_SETTINGS_FILE, loadMailSettings } from "../mail/mail-settings.ts";
import { loadEmailSignIn } from "../mail/email-sign-in-settings.ts";
import {
  actionAskOffice,
  outcome,
  type StepBody,
} from "./action-ask-office.ts";
import {
  api,
  office as mailOffice,
  putMail,
  resetEmailFixture,
  setSwitch,
} from "./email-sign-in-fixture.ts";

const start = actionAskOffice();
afterEach(async () => {
  _testSetCompanySignInReady(null);
  await resetEmailFixture();
});

const HOST = "smtp.mailhost.example";
const USER = "postbox@mailhost.example";
const PASSWORD = "pw-SECRET-19ce02";
const SMTP = {
  host: HOST,
  port: 465,
  tls: "implicit",
  user: USER,
  from: "office@mailhost.example",
};
const RELAY = JSON.stringify({ mode: "relay", key: `imr_${"k".repeat(43)}` });

const emailStep = (enabled: boolean) => ({ kind: "email-sign-in", enabled });
const mailStep = (set: StepBody) => ({ kind: "mail-settings", set });
const REMOVE = { kind: "mail-remove" };
const refused = (status: number, code: string) => ({ status, code });

// Morgan's office with the mail set up as the fixture does (a server on this
// machine) and the switch off, and an agent of Morgan.
async function office(opts: Parameters<typeof mailOffice>[0] = {}) {
  const { srv, owner } = await mailOffice({ switchOn: false, ...opts });
  const o = await start({}, { srv, owner });
  const asker = (await o.spawn("Asker")).id;
  return {
    ...o,
    owner,
    asker,
    // The page's own save.
    async byHand(over: StepBody = {}) {
      const res = await api(srv, "/api/mail-settings", {
        method: "PUT",
        session: owner.rawSessionId,
        body: { ...SMTP, preset: null, password: PASSWORD, ...over },
      });
      expect(res.status).toBe(200);
    },
    create: async (step: StepBody, member?: string) =>
      outcome(await o.ask(asker, step, member)),
  };
}

describe("who may make the change", () => {
  // Morgan's answers show the state that Casey's must not: each step of Casey
  // stops at the same answer.
  it("a member who is no owner gets 403 for each kind, whatever the state is", async () => {
    const o = await office({ mail: false, publicUrl: false });
    const caseys = (await o.spawn("Caseys", "Casey")).id;
    _testSetCompanySignInReady(false);
    const steps: [StepBody, ReturnType<typeof refused>][] = [
      [emailStep(true), refused(409, "mail_not_set_up")],
      [emailStep(false), refused(409, "step_done")],
      [mailStep({ port: 587 }), refused(409, "mail_not_set_up")],
      [REMOVE, refused(409, "step_done")],
      [{ kind: "company-sign-in", enabled: true }, refused(404, "not_found")],
      [{ kind: "company-accounts-only", on: true }, refused(404, "not_found")],
      [
        { kind: "company-access", set: { autoMembers: false } },
        refused(404, "not_found"),
      ],
      [
        { kind: "company-account-remove", username: "Morgan" },
        refused(404, "not_found"),
      ],
      [
        { kind: "company-account-mark", username: "Morgan", on: true },
        refused(404, "not_found"),
      ],
    ];
    for (const [step, morgans] of steps) {
      expect({ step, got: await o.create(step) }).toEqual({
        step,
        got: morgans,
      });
      expect({ step, got: outcome(await o.ask(caseys, step)) }).toEqual({
        step,
        got: refused(403, "member_not_allowed"),
      });
    }
    expect([await o.openAsks("Morgan"), await o.openAsks("Casey")]).toEqual([
      0, 0,
    ]);
  });

  it("an owner who was made a member since the create changes nothing", async () => {
    const o = await office();
    const role = async (to: "owner" | "member") => {
      const res = await o.asSession(
        o.members.Morgan.session,
        "PATCH",
        "/api/users/Casey",
        { role: to },
      );
      expect(res.status).toBe(200);
    };
    await role("owner");
    const remove = await o.opened(o.asker, REMOVE, "Casey");
    const from = await o.opened(
      o.asker,
      mailStep({ from: "new@mailhost.example" }),
      "Casey",
    );
    await role("member");
    const before = readFileSync(MAIL_SETTINGS_FILE, "utf8");
    for (const ask of [remove, from])
      expect((await o.apply("Casey", ask.id)).status).toBe(403);
    expect(readFileSync(MAIL_SETTINGS_FILE, "utf8")).toBe(before);
    // Nor do they hear how the office sends its mail now.
    writeFileSync(MAIL_SETTINGS_FILE, RELAY);
    expect((await o.apply("Casey", from.id)).status).toBe(403);
  });
});

describe("an email-sign-in ask", () => {
  it("turns the switch on and off, and closes by the card and by hand", async () => {
    const o = await office();
    const on = await o.opened(o.asker, emailStep(true));
    expect(on.step as unknown).toEqual(emailStep(true));
    expect(loadEmailSignIn().enabled).toBe(false);
    // The value is the step's: the Apply takes no body.
    expect(outcome(await o.apply("Morgan", on.id, { enabled: false }))).toEqual(
      refused(400, "invalid_request"),
    );
    expect((await o.apply("Morgan", on.id)).status).toBe(200);
    expect(loadEmailSignIn().enabled).toBe(true);
    await o.closesDone(o.asker, on.id);
    expect(await o.create(emailStep(true))).toEqual(refused(409, "step_done"));

    const off = await o.opened(o.asker, emailStep(false));
    expect((await setSwitch(o.srv, o.owner, false)).status).toBe(200);
    await o.closesDone(o.asker, off.id);
  });

  it("is refused with what stops the page's switch, for the owner the ask is for", async () => {
    const o = await office({ mail: false, publicUrl: false });
    expect(await o.create(emailStep(true))).toEqual(
      refused(409, "mail_not_set_up"),
    );
    await putMail(o.srv, o.owner);
    expect(await o.create(emailStep(true))).toEqual(
      refused(409, "public_url_needed"),
    );
    expect(await o.openAsks("Morgan")).toBe(0);
  });

  it("another owner with no confirmed email: refused for them only, and done stays done", async () => {
    const o = await office();
    await o.asSession(o.members.Morgan.session, "PATCH", "/api/users/Casey", {
      role: "owner",
    });
    expect(await o.create(emailStep(true), "Casey")).toEqual(
      refused(409, "own_email_unconfirmed"),
    );
    await o.opened(o.asker, emailStep(true), "Morgan");
    await setSwitch(o.srv, o.owner, true);
    // On already: nothing of Casey stops it.
    expect(await o.create(emailStep(true), "Casey")).toEqual(
      refused(409, "step_done"),
    );
  });

  it("a blocker that came since the create stops the Apply", async () => {
    const o = await office();
    const ask = await o.opened(o.asker, emailStep(true));
    await o.asSession(o.members.Morgan.session, "DELETE", "/api/mail-settings");
    expect(outcome(await o.apply("Morgan", ask.id))).toEqual(
      refused(409, "mail_not_set_up"),
    );
    expect(loadEmailSignIn().enabled).toBe(false);
    await o.staysOpen(o.asker, ask.id);
  });
});

describe("a mail-settings ask", () => {
  it("changes only the keys it sets: the server, the account and the password stay", async () => {
    const o = await office();
    // Gmail's preset would hide From on the page, and its next save undo it.
    await o.byHand({ preset: "gmail" });
    const ask = await o.opened(
      o.asker,
      mailStep({ port: 587, tls: "starttls", from: " New@MailHost.example " }),
    );
    // As the settings store it, else the step is never done.
    expect(ask.step as unknown).toEqual(
      mailStep({ port: 587, tls: "starttls", from: "new@mailhost.example" }),
    );
    const before = loadMailSettings();
    expect(outcome(await o.apply("Morgan", ask.id, { host: "evil" }))).toEqual(
      refused(400, "invalid_request"),
    );
    expect(loadMailSettings()).toEqual(before);
    const res = await o.apply("Morgan", ask.id);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);
    expect(loadMailSettings()).toEqual({
      ...SMTP,
      mode: "smtp",
      port: 587,
      tls: "starttls",
      from: "new@mailhost.example",
      password: PASSWORD,
      preset: null,
    });
    await o.closesDone(o.asker, ask.id);
    expect(await o.create(mailStep({ from: "NEW@mailhost.example" }))).toEqual(
      refused(409, "step_done"),
    );
    // One key, by hand.
    const port = await o.opened(o.asker, mailStep({ port: 2587 }));
    await o.byHand({ port: 2587, tls: "starttls" });
    await o.closesDone(o.asker, port.id);
  });

  it("never takes the server, the account or the password, nor a value the page refuses, and answers no value", async () => {
    const o = await office();
    await o.byHand();
    const bodies: string[] = [];
    const answers = async (steps: [StepBody, number, string][]) => {
      for (const [set, status, code] of steps) {
        const res = await o.ask(o.asker, mailStep(set));
        bodies.push(JSON.stringify(res.body));
        expect({ set, got: outcome(res) }).toEqual({
          set,
          got: refused(status, code),
        });
      }
    };
    await answers([
      [{}, 400, "invalid_request"],
      ...["host", "user", "password", "mode", "preset", "key"].map(
        (key): [StepBody, number, string] => [
          { port: 587, [key]: "x" },
          400,
          "invalid_request",
        ],
      ),
      [{ port: "587" }, 400, "invalid_request"],
      [{ port: 0 }, 422, "invalid_request"],
      // Without TLS only to a server on this machine.
      [{ tls: "none" }, 422, "invalid_request"],
      [{ from: "nobody" }, 422, "invalid_request"],
    ]);
    expect(await o.openAsks("Morgan")).toBe(0);
    for (const value of [HOST, USER, PASSWORD, SMTP.from])
      expect(bodies.filter((b) => b.includes(value))).toEqual([]);
  });

  it("mail to a server on this machine keeps its port and TLS: an agent can run a server there", async () => {
    const o = await office();
    const local = refused(409, "mail_server_local");
    expect(await o.create(mailStep({ port: 2526 }))).toEqual(local);
    expect(await o.create(mailStep({ tls: "starttls" }))).toEqual(local);
    expect(
      await o.create(mailStep({ port: 2526, from: "new@example.com" })),
    ).toEqual(local);
    const from = await o.opened(o.asker, mailStep({ from: "new@example.com" }));
    expect((await o.apply("Morgan", from.id)).status).toBe(200);
    expect(loadMailSettings()).toMatchObject({
      host: "127.0.0.1",
      port: 2525,
      from: "new@example.com",
    });
  });

  it("the Apply judges the settings of now, not of the create", async () => {
    const o = await office();
    await o.byHand();
    const ask = await o.opened(o.asker, mailStep({ port: 587 }));
    const applied = async () => {
      const before = readFileSync(MAIL_SETTINGS_FILE, "utf8");
      const got = outcome(await o.apply("Morgan", ask.id));
      expect(readFileSync(MAIL_SETTINGS_FILE, "utf8")).toBe(before);
      return got;
    };
    await o.byHand({ host: "localhost", port: 2525, tls: "none" });
    expect(await applied()).toEqual(refused(409, "mail_server_local"));
    writeFileSync(MAIL_SETTINGS_FILE, RELAY);
    expect(await applied()).toEqual(refused(409, "mail_relay"));
    expect(await o.create(mailStep({ port: 587 }))).toEqual(
      refused(409, "mail_relay"),
    );
    await o.asSession(o.members.Morgan.session, "DELETE", "/api/mail-settings");
    expect(outcome(await o.apply("Morgan", ask.id))).toEqual(
      refused(409, "mail_not_set_up"),
    );
    await o.staysOpen(o.asker, ask.id);
  });

  // The tool's schema must not drop the key and open the step without it.
  it("through /mcp, a step that names the server is refused, and the same step without it opens", async () => {
    const o = await office();
    await o.byHand();
    const ask = await o.mcpAsk(o.asker);
    expect(await ask(mailStep({ port: 587, host: "evil.example" }))).toBe(null);
    expect(await ask(mailStep({ port: 587 }))).toEqual(mailStep({ port: 587 }));
  });
});

describe("a mail-remove ask", () => {
  it("removes the account by the card and closes; with none it is done", async () => {
    const o = await office();
    const ask = await o.opened(o.asker, REMOVE);
    expect(loadMailSettings()).not.toBe(null);
    expect((await o.apply("Morgan", ask.id)).status).toBe(204);
    expect(loadMailSettings()).toBe(null);
    await o.closesDone(o.asker, ask.id);
    expect(await o.create(REMOVE)).toEqual(refused(409, "step_done"));
  });

  it("settings that cannot be read are not gone: the ask opens, and the Apply removes the file", async () => {
    const o = await office();
    writeFileSync(MAIL_SETTINGS_FILE, "{ not json");
    const ask = await o.opened(o.asker, REMOVE);
    expect((await o.apply("Morgan", ask.id)).status).toBe(204);
    await o.closesDone(o.asker, ask.id);
  });
});
