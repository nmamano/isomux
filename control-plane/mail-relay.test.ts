// Hosted Isomux's mail relay, the domain (task 3be8a01f part 6a): what a
// relay key can make the control plane send. Design: internal-docs/
// member-email-sign-in-design.md, "Hosted".
//
// What this freezes:
//   - a key is the office's only credential: an unknown, revoked or
//     malformed key, or a key of a deprovisioned office, sends nothing, and
//     the key is checked before the body;
//   - the body carries fields, never content: one address, a known kind, a
//     token exactly for the link kinds, a supported language, short names,
//     and no other field;
//   - the link comes from the office's own hostname (one label under
//     isomux.app), never from the request;
//   - a name never becomes a link: the sanitizer keeps letters, digits,
//     marks, space and - ' & _ , ( ), and the neutral word stands for a name
//     with nothing left;
//   - 20 mails per office and 50 for the whole relay per UTC day (the free
//     Resend plan's 100 a day are shared with cloud sign-in), counted in the
//     database, a refused send included; a refusal counts nothing; earlier
//     days never count; the relay-wide refusal is logged once a day;
//   - a new key stops the old one; only the account that owns the office
//     makes one; making and revoking are audited, and no raw key is stored;
//   - drift: the relay's copies of normalizeEmail, the language codes, the
//     mail templates (all four languages) and the code of a sign-in mail
//     (emailCodeOf) match the office's; "email" and "invite", the link mails
//     of offices from before task c87cb819, stay for them;
//   - "email-code" carries the code and no link; "invite-code" carries no
//     token and links only to https://<hostname>/ (task c87cb819).
//
// The web route (limiters, Bearer, statuses) is in web-mail-relay.test.ts.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import {
  checkRelayBody,
  issueMailRelayKey,
  makeMailRelayKey,
  MAIL_RELAY_DAILY_CAP,
  MAIL_RELAY_KEY_SHAPE,
  MAIL_RELAY_KINDS,
  MAIL_RELAY_LINK_KINDS,
  MAIL_RELAY_NAME_MAX,
  MAIL_RELAY_TOTAL_DAILY_CAP,
  normalizeRelayEmail,
  relayLink,
  relayEmailCodeOf,
  relayMail,
  renderRelayMail,
  revokeMailRelayKeys,
  sanitizeRelayName,
  type RelayMail,
  type RelayMailRequest,
} from "./mail-relay.ts";
import {
  RELAY_LANGUAGES,
  RELAY_NEUTRAL_NAMES,
} from "./mail-relay-templates.ts";
import {
  openTestStore,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
  testDsn,
} from "./testing/pg.ts";
import { Store } from "./store.ts";
import { PROVISIONER_GRANTS } from "./roles.ts";
import {
  dropLeastPrivilegedRoles,
  leastPrivilegedDsn,
} from "./testing/least-privilege.ts";
import { expectRejection } from "../server/test-support/expect-rejection.ts";
import { emailCodeOf } from "../server/mail/email-code.ts";
import { normalizeEmail } from "../shared/member-email.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";
import { translatorFor } from "../shared/i18n/translate.ts";

const DAY = 86_400_000;
// Noon UTC, so a few seconds either way stay on one day.
let clock = 20_000 * DAY + DAY / 2;
let store: Store;

beforeAll(async () => {
  store = await openTestStore(() => clock);
}, PG_TEST_HOOK_TIMEOUT_MS);

// The relay-wide cap sums every office's count of the day, so each case
// starts with no counts.
beforeEach(async () => {
  await store.sqlRun("delete from mail_relay_days");
}, PG_TEST_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await releaseTestStores();
  await dropLeastPrivilegedRoles();
}, PG_TEST_HOOK_TIMEOUT_MS);

const TOKEN = "A".repeat(20) + "b-c_d" + "9".repeat(18); // 43 base64url
let seq = 0;

/** A live office `<label>.isomux.app` owned by its own account. */
async function office(over: { name?: string } = {}) {
  seq += 1;
  const id = `inst-relay-${seq}-${Math.random().toString(36).slice(2, 8)}`;
  const label = `relay${seq}x${Math.random().toString(36).slice(2, 6)}`;
  const accountId = `acct-${id}`;
  await store.createInstance({
    id,
    run_id: null,
    name: over.name ?? `${label}.isomux.app`,
    plan: "V153",
    region: "EU",
    service_state: "live",
    goal: "handed_off",
    access_window_expires_at: null,
  });
  const now = store.now();
  await store.sqlRun(
    "insert into name_reservations (name, id, account_id, instance_id, plan, coupon_id, version, created_at, updated_at) " +
      "values ($6, $1, $2, $3, 'monthly', null, 1, $4, $5)",
    [`res-${id}`, accountId, id, now, now, label],
  );
  return { id, accountId, host: over.name ?? `${label}.isomux.app` };
}

async function keyFor(o: { id: string; accountId: string }): Promise<string> {
  const made = await makeMailRelayKey(store, o.accountId, o.id);
  if (!made.ok) throw new Error(`no key: ${made.reason}`);
  return made.key;
}

function recorder(answer: boolean | "throw" = true) {
  const mails: RelayMail[] = [];
  const send = async (mail: RelayMail) => {
    mails.push(mail);
    if (answer === "throw") throw new Error("resend down");
    return answer;
  };
  return { mails, send };
}

const body = (over: Record<string, unknown> = {}) => ({
  to: "casey@example.com",
  kind: "email",
  memberName: "Casey",
  officeName: "Acme Labs",
  token: TOKEN,
  language: "en",
  ...over,
});

// The kinds only offices from before task c87cb819 send.
const OLD_LINK_KINDS: readonly string[] = ["email", "invite"];
const ADDRESS_OF = (host: string) => `https://${host}/`;
// The link relayMail puts in a mail of `kind` for acme.isomux.app: the
// office address for invite-code, none for the code mail, the /i/ link for
// the other token kinds. Strings, so the test compiles before the kind
// exists.
function linkFor(kind: string): string | null {
  if (kind === "invite-code") return ADDRESS_OF("acme.isomux.app");
  if (kind === "email-code") return null;
  return (MAIL_RELAY_LINK_KINDS as readonly string[]).includes(kind)
    ? "https://acme.isomux.app/i/" + TOKEN
    : null;
}
// An invite-code body: no token.
function inviteCodeBody(over: Record<string, unknown> = {}) {
  const b: Record<string, unknown> = body({ kind: "invite-code", ...over });
  delete b.token;
  return b;
}

const today = () => Math.floor(clock / DAY);
/** Other offices' counts on `day`, `total` in all, each under the office
 * cap. */
async function fillDay(total: number, day = today()): Promise<void> {
  let left = total;
  for (let i = 0; left > 0; i++) {
    const n = Math.min(left, MAIL_RELAY_DAILY_CAP - 1);
    await store.sqlRun(
      "insert into mail_relay_days (instance_id, day, count) values ($1, $2, $3)",
      [`inst-filler-${day}-${i}`, day, n],
    );
    left -= n;
  }
}
const dayTotal = async (day = today()) =>
  (
    await store.sqlGet<{ n: number }>(
      "select coalesce(sum(count), 0)::int as n from mail_relay_days where day = $1",
      [day],
    )
  )?.n;
const dayRows = (instanceId: string) =>
  store.sqlAll<{ day: number; count: number }>(
    "select day, count from mail_relay_days where instance_id = $1 order by day",
    [instanceId],
  );

// ------------------------------------------------------------------ drift

describe("the relay's copies match the office", () => {
  test("normalizeRelayEmail is the office's normalizeEmail on every input", () => {
    const inputs = [
      "casey@example.com",
      "  Casey@Example.COM ",
      "casey+tag@sub.example.co.uk",
      "casey@exämple.com",
      "casey@xn--exmple-cua.com",
      "a@b",
      "a@b@c.com",
      "Casey <casey@example.com>",
      "a@example.com, b@example.com",
      "a b@example.com",
      "a@exa mple.com",
      "a@example.com\r\nBcc: x@evil.com",
      "@example.com",
      "casey@",
      "",
      "   ",
      "é@example.com",
      "a@example.com:25",
      "a@example.com/path",
      "a@-",
      "a@ex..ample.com",
      "a@%65xample.com",
      `${"a".repeat(250)}@example.com`,
      `${"a".repeat(64)}@${"b".repeat(63)}.com`,
      'a"b@example.com',
      "a;b@example.com",
    ];
    const office = inputs.map((i) => normalizeEmail(i));
    // The fixture holds both outcomes, so equality is not two all-null lists.
    expect(office.filter((v) => v !== null).length).toBeGreaterThan(3);
    expect(office.filter((v) => v === null).length).toBeGreaterThan(10);
    expect(inputs.map((i) => normalizeRelayEmail(i))).toEqual(office);
  });

  test("the relay's languages are the office's supported codes", () => {
    expect([...RELAY_LANGUAGES].sort()).toEqual(
      SUPPORTED_LANGUAGES.map((l) => l.code).sort(),
    );
  });

  test("the relay's code is the office's emailCodeOf (task f483767d)", () => {
    const tokens = [
      TOKEN,
      ...Array.from({ length: 100 }, (_, i) =>
        createHash("sha256").update(`relay token ${i}`).digest("base64url"),
      ),
    ];
    const office = tokens.map((t) => emailCodeOf(t));
    // The enabling condition: a code with a leading zero is in the fixture.
    expect(office.some((c) => c.startsWith("0"))).toBe(true);
    expect(tokens.map((t) => relayEmailCodeOf(t))).toEqual(office);
  });

  test("each kind in each language renders as the office renders it", () => {
    // "email" and "invite" are the link mails of offices from before task
    // c87cb819: the office no longer renders them, so they have no office
    // copy to drift from. The office's sign-in mail is "email-code", its
    // invite "invite-code".
    // Record<string, ...>: the kind list is MAIL_RELAY_KINDS; a kind with no
    // entry here fails the render below.
    const officeKey: Record<string, string> = {
      "email-code": "signIn",
      confirm: "confirm",
      notice: "notice",
      test: "test",
      "invite-code": "invite",
    };
    expect(MAIL_RELAY_KINDS as readonly string[]).toContain("invite-code");
    for (const language of RELAY_LANGUAGES)
      for (const kind of MAIL_RELAY_KINDS) {
        if (OLD_LINK_KINDS.includes(kind)) continue;
        const link = linkFor(kind);
        const req: RelayMailRequest = {
          to: "casey@example.com",
          kind,
          memberName: "Casey",
          officeName: "Acme Labs",
          token: MAIL_RELAY_LINK_KINDS.includes(kind) ? TOKEN : null,
          language,
        };
        const t = translatorFor(language).t as unknown as (
          key: string,
          params: Record<string, string>,
        ) => string;
        const params = {
          office: "Acme Labs",
          member: "Casey",
          link: link ?? "",
          address: "casey@example.com",
          code: emailCodeOf(TOKEN),
        };
        const k = officeKey[kind];
        const mail = renderRelayMail(req, link);
        expect({ language, kind, ...mail }).toEqual({
          language,
          kind,
          to: "casey@example.com",
          fromName: "Acme Labs",
          subject: t(`mail.${k}.subject`, params).replace(/[\r\n]+/g, " "),
          text: t(`mail.${k}.body`, params),
        });
      }
  });
});

describe("the code mail (task f483767d)", () => {
  test("email-code carries the token's code in its subject and alone on its first line, and no link and no token, in every language", async () => {
    const o = await office();
    const key = await keyFor(o);
    const r = recorder();
    const code = emailCodeOf(TOKEN);
    for (const language of RELAY_LANGUAGES)
      expect(
        await relayMail(
          store,
          key,
          body({ kind: "email-code", language }),
          r.send,
        ),
      ).toEqual({ ok: true });
    expect(r.mails.length).toBe(RELAY_LANGUAGES.length);
    for (const [i, mail] of r.mails.entries()) {
      const language = RELAY_LANGUAGES[i];
      expect({ language, has: mail.subject.includes(code) }).toEqual({
        language,
        has: true,
      });
      expect(
        mail.text
          .split("\n")
          .find((l) => l.trim() !== "")
          ?.trim(),
      ).toBe(code);
      expect({ language, links: mail.text.match(/https?:\/\//g) }).toEqual({
        language,
        links: null,
      });
      expect(mail.text + mail.subject).not.toContain(TOKEN);
    }
  });

  test("email, the link-only mail of older offices, still carries its link and no code", () => {
    const link = "https://acme.isomux.app/i/" + TOKEN;
    for (const language of RELAY_LANGUAGES) {
      const mail = renderRelayMail(
        {
          to: "casey@example.com",
          kind: "email",
          memberName: "Casey",
          officeName: "Acme Labs",
          token: TOKEN,
          language,
        },
        link,
      );
      expect(mail.text).toContain(link);
      expect(mail.text + mail.subject).not.toContain(emailCodeOf(TOKEN));
    }
  });

  test("a code in the body is refused: the relay derives it", () => {
    expect(checkRelayBody(body({ kind: "email-code" }))).not.toBeNull();
    expect(
      checkRelayBody(body({ kind: "email-code", code: emailCodeOf(TOKEN) })),
    ).toBeNull();
  });
});

describe("the invite mail (task c87cb819)", () => {
  test("invite-code links only to the office address from its own hostname, in every language", async () => {
    const o = await office();
    const key = await keyFor(o);
    const r = recorder();
    for (const language of RELAY_LANGUAGES)
      expect(
        await relayMail(store, key, inviteCodeBody({ language }), r.send),
      ).toEqual({ ok: true });
    expect(r.mails.length).toBe(RELAY_LANGUAGES.length);
    for (const [i, mail] of r.mails.entries()) {
      const language = RELAY_LANGUAGES[i];
      // A URL ends at a space or at punctuation that follows it.
      const links = (
        mail.text.match(/https?:\/\/[^\s,，、。;:)）]+/g) ?? []
      ).map((l) => l.replace(/[.]+$/, ""));
      expect({ language, links }).toEqual({
        language,
        links: [ADDRESS_OF(o.host)],
      });
      // It names the address to type on the sign-in page: the recipient's.
      expect({ language, names: mail.text.includes(mail.to) }).toEqual({
        language,
        names: true,
      });
    }
  });

  test("invite-code with a token is refused; invite still needs one", () => {
    expect(checkRelayBody(inviteCodeBody())).not.toBeNull();
    expect(checkRelayBody(body({ kind: "invite-code" }))).toBeNull();
    const noToken: Record<string, unknown> = body({ kind: "invite" });
    delete noToken.token;
    expect(checkRelayBody(noToken)).toBeNull();
  });
});

// -------------------------------------------------------------- sanitizer

describe("a name never becomes a link", () => {
  test("a host, a path, an address or a scheme in a name is broken into words", () => {
    expect(sanitizeRelayName("evil.example/login")).toBe("evil example login");
    expect(sanitizeRelayName("J. R. Smith")).toBe("J R Smith");
    for (const raw of [
      "https://evil.example/login",
      "x@evil.example",
      "evil．example",
      "evil。example",
      "evil․example",
      "evil\\example",
      "evil:example",
      "<a href=x>",
      "line\r\nBcc: x",
      "rtl‮override",
      "zero​width",
      "tab\there",
    ]) {
      const out = sanitizeRelayName(raw);
      expect({
        raw,
        out,
        ok: /^[\p{L}\p{M}\p{N} \-'&_,()]*$/u.test(out),
      }).toEqual({ raw, out, ok: true });
      expect(out).not.toMatch(/^ | $| {2}/);
    }
  });

  test("letters, marks and digits of every script, and - ' & _ , ( ), are kept", () => {
    for (const name of [
      "Café Ñandú",
      "O'Brien & Co (EU)",
      "Team_7, Ltd-x",
      "张伟",
      "हिन्दी टीम",
      "Zoë 2",
    ])
      expect(sanitizeRelayName(name)).toBe(name);
  });

  test("spaces collapse, the ends are trimmed, and the name is cut at the limit", () => {
    expect(sanitizeRelayName("  a  ..  b  ")).toBe("a b");
    const long = sanitizeRelayName("x".repeat(MAIL_RELAY_NAME_MAX + 30));
    expect(long.length).toBe(MAIL_RELAY_NAME_MAX);
    expect(sanitizeRelayName("./:@")).toBe("");
  });

  test("in the mail, an odd name shows no host, and only the office link is a link", () => {
    for (const language of RELAY_LANGUAGES)
      for (const kind of MAIL_RELAY_KINDS) {
        const linked = MAIL_RELAY_LINK_KINDS.includes(kind);
        const link = linkFor(kind);
        const mail = renderRelayMail(
          {
            to: "casey@example.com",
            kind,
            memberName: "x@evil.example",
            officeName: "evil.example/login",
            token: linked ? TOKEN : null,
            language,
          },
          link,
        );
        const all = `${mail.fromName}\n${mail.subject}\n${mail.text}`;
        expect(all).not.toContain("evil.example");
        expect(all).not.toContain("/login");
        expect(mail.fromName).toBe("evil example login");
        expect(mail.text.match(/https?:\/\/\S+/g) ?? []).toEqual(
          link ? [link] : [],
        );
      }
  });

  test("a name with nothing left reads as the neutral word of the mail's language; From reads Isomux", () => {
    for (const language of RELAY_LANGUAGES) {
      const words = RELAY_NEUTRAL_NAMES[language];
      expect(words.office.length).toBeGreaterThan(0);
      expect(words.member.length).toBeGreaterThan(0);
      const mail = renderRelayMail(
        {
          to: "casey@example.com",
          kind: "email",
          memberName: "...",
          officeName: "//",
          token: TOKEN,
          language,
        },
        "https://acme.isomux.app/i/" + TOKEN,
      );
      expect(mail.fromName).toBe("Isomux");
      expect(mail.text).toContain(words.office);
      expect(mail.text).toContain(words.member);
      expect(mail.subject).toContain(words.office);
    }
  });
});

// ------------------------------------------------------------- body check

describe("the body carries fields, never content", () => {
  test("each kind is accepted with exactly its fields; to is normalized; language defaults to English", () => {
    for (const kind of MAIL_RELAY_KINDS) {
      const linked = MAIL_RELAY_LINK_KINDS.includes(kind);
      const b: Record<string, unknown> = body({
        kind,
        to: "  Casey@Example.COM ",
      });
      if (!linked) delete b.token;
      expect(checkRelayBody(b)).toEqual({
        to: "casey@example.com",
        kind,
        memberName: "Casey",
        officeName: "Acme Labs",
        token: linked ? TOKEN : null,
        language: "en",
      });
    }
    const noLanguage: Record<string, unknown> = body({ language: undefined });
    delete noLanguage.language;
    expect(checkRelayBody(noLanguage)?.language).toBe("en");
    expect(checkRelayBody(body({ language: "zh" }))?.language).toBe("zh");
    expect(
      checkRelayBody(body({ memberName: "m".repeat(100) })),
    ).not.toBeNull();
  });

  test("every other shape is refused", () => {
    const noToken: Record<string, unknown> = body();
    delete noToken.token;
    const cases: Record<string, unknown> = {
      "not an object": "to=casey@example.com",
      null: null,
      array: [body()],
      "two addresses": body({ to: "a@example.com, b@example.com" }),
      "not an address": body({ to: "casey" }),
      "to not a string": body({ to: 5 }),
      "unknown kind": body({ kind: "signIn" }),
      "kind upper case": body({ kind: "EMAIL" }),
      "link kind with no token": noToken,
      "token on a notice": body({ kind: "notice" }),
      "token on a test": body({ kind: "test" }),
      "short token": body({ token: TOKEN.slice(1) }),
      "long token": body({ token: TOKEN + "a" }),
      "token with a dot": body({ token: TOKEN.slice(1) + "." }),
      "token not a string": body({ token: 7 }),
      "unknown language": body({ language: "fr" }),
      "language upper case": body({ language: "EN" }),
      "long member name": body({ memberName: "m".repeat(101) }),
      "long office name": body({ officeName: "o".repeat(101) }),
      "member name not a string": body({ memberName: 3 }),
      "no office name": body({ officeName: undefined }),
      "a link field": body({ link: "https://evil.example/" }),
      "a host field": body({ host: "evil.example" }),
      "a text field": body({ text: "free content" }),
    };
    for (const [name, b] of Object.entries(cases))
      expect({ name, checked: checkRelayBody(b) }).toEqual({
        name,
        checked: null,
      });
  });
});

describe("the link comes from the office's own hostname", () => {
  test("one label under isomux.app gives the /i/ link; any other host gives none", () => {
    expect(relayLink("acme.isomux.app", TOKEN)).toBe(
      `https://acme.isomux.app/i/${TOKEN}`,
    );
    for (const host of [
      "a.b.isomux.app",
      "isomux.app",
      "acme.isomux.app.evil.example",
      "acme.isomux.app:8443",
      "acme.isomuxXapp",
      "acme/x.isomux.app",
      "evil.example",
      "",
    ])
      expect({ host, link: relayLink(host, TOKEN) }).toEqual({
        host,
        link: null,
      });
  });
});

// ------------------------------------------------------------ relayMail

describe("one relay call", () => {
  test("a good key sends one mail to the address, with the office's own link", async () => {
    const o = await office();
    const key = await keyFor(o);
    const r = recorder();
    expect(
      await relayMail(store, key, body({ kind: "invite" }), r.send),
    ).toEqual({ ok: true });
    expect(r.mails.length).toBe(1);
    expect(r.mails[0].to).toBe("casey@example.com");
    expect(r.mails[0].text.match(/https?:\/\/\S+/g)).toEqual([
      `https://${o.host}/i/${TOKEN}`,
    ]);
    expect(r.mails[0].fromName).toBe("Acme Labs");
  });

  test("an unknown, malformed, revoked or deprovisioned office's key sends nothing; the key is checked before the body", async () => {
    const o = await office();
    const old = await keyFor(o);
    const current = await keyFor(o);
    const gone = await office();
    const goneKey = await keyFor(gone);
    await store.sqlRun(
      "update instances set service_state = 'deprovisioned' where id = $1",
      [gone.id],
    );
    const r = recorder();
    for (const [name, key] of [
      ["unknown", "imr_" + "Z".repeat(43)],
      ["malformed", "not-a-key"],
      ["empty", ""],
      ["revoked by a new key", old],
      ["deprovisioned office", goneKey],
    ] as const) {
      expect({ name, r: await relayMail(store, key, body(), r.send) }).toEqual({
        name,
        r: { ok: false, reason: "bad_key" },
      });
      // A bad body does not change the answer to a bad key.
      expect(await relayMail(store, key, body({ to: "nope" }), r.send)).toEqual(
        { ok: false, reason: "bad_key" },
      );
    }
    expect(r.mails).toEqual([]);
    // The enabling condition: the current key works.
    expect(await relayMail(store, current, body(), r.send)).toEqual({
      ok: true,
    });
  });

  test("a bad body with a good key: bad_request, nothing sent, nothing counted", async () => {
    const o = await office();
    const key = await keyFor(o);
    const r = recorder();
    expect(
      await relayMail(
        store,
        key,
        body({ link: "https://evil.example" }),
        r.send,
      ),
    ).toEqual({ ok: false, reason: "bad_request" });
    expect(r.mails).toEqual([]);
    expect(await dayRows(o.id)).toEqual([]);
  });

  test("an office whose hostname is not one label under isomux.app sends nothing, an invite-code neither", async () => {
    const o = await office({ name: `deep${seq}.test.isomux.app` });
    const key = await keyFor(o);
    const r = recorder();
    const res = await relayMail(store, key, body(), r.send);
    expect(res.ok).toBe(false);
    const invite = await relayMail(store, key, inviteCodeBody(), r.send);
    expect(invite.ok).toBe(false);
    expect(r.mails).toEqual([]);
    // The control: a good office sends the same invite-code.
    const good = await office();
    expect(
      await relayMail(store, await keyFor(good), inviteCodeBody(), r.send),
    ).toEqual({ ok: true });
  });

  test("a failed send answers send_failed and still counts against the day", async () => {
    const o = await office();
    const key = await keyFor(o);
    expect(await relayMail(store, key, body(), recorder(false).send)).toEqual({
      ok: false,
      reason: "send_failed",
    });
    expect(await relayMail(store, key, body(), recorder("throw").send)).toEqual(
      { ok: false, reason: "send_failed" },
    );
    expect(await dayRows(o.id)).toEqual([{ day: today(), count: 2 }]);
  });
});

describe("the daily cap", () => {
  test("the caps leave at least half of the free Resend plan's 100 mails a day", () => {
    expect(MAIL_RELAY_DAILY_CAP).toBe(20);
    expect(MAIL_RELAY_TOTAL_DAILY_CAP).toBe(50);
  });

  test("an office's cap per UTC day: the next one is refused unsent, and the next day starts again", async () => {
    const o = await office();
    const key = await keyFor(o);
    await store.sqlRun(
      "insert into mail_relay_days (instance_id, day, count) values ($1, $2, $3)",
      [o.id, today(), MAIL_RELAY_DAILY_CAP - 1],
    );
    const r = recorder();
    expect(await relayMail(store, key, body(), r.send)).toEqual({ ok: true });
    expect(await relayMail(store, key, body(), r.send)).toEqual({
      ok: false,
      reason: "daily_cap",
    });
    expect(r.mails.length).toBe(1);
    // Another office is not held by this one's cap.
    const other = await office();
    expect(await relayMail(store, await keyFor(other), body(), r.send)).toEqual(
      { ok: true },
    );
    const saved = clock;
    try {
      clock += DAY;
      expect(await relayMail(store, key, body(), r.send)).toEqual({ ok: true });
    } finally {
      clock = saved;
    }
  });

  test("two calls at the last mail of the day: exactly one is sent", async () => {
    const o = await office();
    const key = await keyFor(o);
    await store.sqlRun(
      "insert into mail_relay_days (instance_id, day, count) values ($1, $2, $3)",
      [o.id, today(), MAIL_RELAY_DAILY_CAP - 1],
    );
    const r = recorder();
    const results = await Promise.all([
      relayMail(store, key, body(), r.send),
      relayMail(store, key, body(), r.send),
    ]);
    expect(results.filter((x) => x.ok).length).toBe(1);
    expect(r.mails.length).toBe(1);
  });

  test("at the relay-wide cap, an office under its own cap is refused unsent and nothing is counted; the next day starts again", async () => {
    const o = await office();
    const key = await keyFor(o);
    await fillDay(MAIL_RELAY_TOTAL_DAILY_CAP - 1);
    expect(await dayTotal()).toBe(MAIL_RELAY_TOTAL_DAILY_CAP - 1);
    const r = recorder();
    // The last mail of the day for the whole relay is sent.
    expect(await relayMail(store, key, body(), r.send)).toEqual({ ok: true });
    expect(await dayTotal()).toBe(MAIL_RELAY_TOTAL_DAILY_CAP);
    expect(await relayMail(store, key, body(), r.send)).toEqual({
      ok: false,
      reason: "daily_cap",
    });
    expect(r.mails.length).toBe(1);
    expect(await dayRows(o.id)).toEqual([{ day: today(), count: 1 }]);
    // An office with no mail today gets no row.
    const other = await office();
    expect(await relayMail(store, await keyFor(other), body(), r.send)).toEqual(
      { ok: false, reason: "daily_cap" },
    );
    expect(await dayRows(other.id)).toEqual([]);
    expect(await dayTotal()).toBe(MAIL_RELAY_TOTAL_DAILY_CAP);
    expect(r.mails.length).toBe(1);
    const saved = clock;
    try {
      clock += DAY;
      expect(await relayMail(store, key, body(), r.send)).toEqual({ ok: true });
    } finally {
      clock = saved;
    }
  });

  test("mails of earlier days do not count toward today's relay-wide total", async () => {
    const o = await office();
    const key = await keyFor(o);
    await fillDay(MAIL_RELAY_TOTAL_DAILY_CAP, today() - 1);
    await fillDay(MAIL_RELAY_TOTAL_DAILY_CAP, today() - 3);
    expect(await dayTotal(today() - 1)).toBe(MAIL_RELAY_TOTAL_DAILY_CAP);
    expect(await relayMail(store, key, body(), recorder().send)).toEqual({
      ok: true,
    });
    expect(await dayRows(o.id)).toEqual([{ day: today(), count: 1 }]);
  });

  test("the relay-wide refusal is logged once per UTC day; an office's own cap does not log it", async () => {
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args) => {
      lines.push(args.map(String).join(" "));
    });
    const relayWide = () =>
      lines.filter((l) => l.includes("relay-wide daily cap reached")).length;
    const saved = clock;
    try {
      // Days no other case uses, so the once-a-day state starts clear.
      clock = saved + 100 * DAY;
      const o = await office();
      const key = await keyFor(o);
      const r = recorder();
      await fillDay(MAIL_RELAY_TOTAL_DAILY_CAP);
      expect(await dayTotal()).toBe(MAIL_RELAY_TOTAL_DAILY_CAP);
      for (let i = 0; i < 2; i++)
        expect(await relayMail(store, key, body(), r.send)).toEqual({
          ok: false,
          reason: "daily_cap",
        });
      expect(relayWide()).toBe(1);
      // A relay-wide refusal writes no line per refusal.
      expect(lines.length).toBe(1);

      clock += DAY;
      await fillDay(MAIL_RELAY_TOTAL_DAILY_CAP);
      expect(await dayTotal()).toBe(MAIL_RELAY_TOTAL_DAILY_CAP);
      expect(await relayMail(store, key, body(), r.send)).toEqual({
        ok: false,
        reason: "daily_cap",
      });
      expect(relayWide()).toBe(2);
      expect(lines.length).toBe(2);

      // Under the relay-wide cap, the office at its own cap is refused
      // with its own line only.
      clock += DAY;
      await store.sqlRun(
        "insert into mail_relay_days (instance_id, day, count) values ($1, $2, $3)",
        [o.id, today(), MAIL_RELAY_DAILY_CAP],
      );
      expect(await dayTotal()).toBeLessThan(MAIL_RELAY_TOTAL_DAILY_CAP);
      const before = lines.length;
      expect(await relayMail(store, key, body(), r.send)).toEqual({
        ok: false,
        reason: "daily_cap",
      });
      expect(lines.length).toBe(before + 1);
      expect(relayWide()).toBe(2);
      expect(r.mails.length).toBe(0);
    } finally {
      clock = saved;
      spy.mockRestore();
    }
  });

  test("rows of earlier days do not count toward today's cap, and are kept", async () => {
    const o = await office();
    const key = await keyFor(o);
    for (const back of [5, 2, 1])
      await store.sqlRun(
        "insert into mail_relay_days (instance_id, day, count) values ($1, $2, $3)",
        [o.id, today() - back, MAIL_RELAY_DAILY_CAP],
      );
    expect(await relayMail(store, key, body(), recorder().send)).toEqual({
      ok: true,
    });
    expect(await dayRows(o.id)).toEqual([
      { day: today() - 5, count: MAIL_RELAY_DAILY_CAP },
      { day: today() - 2, count: MAIL_RELAY_DAILY_CAP },
      { day: today() - 1, count: MAIL_RELAY_DAILY_CAP },
      { day: today(), count: 1 },
    ]);
  });
});

// ------------------------------------------------------------------ keys

describe("relay keys", () => {
  test("a key has the shape, only its sha256 is stored, and a new key stops the old one", async () => {
    const o = await office();
    const first = await keyFor(o);
    const second = await keyFor(o);
    expect(first).toMatch(MAIL_RELAY_KEY_SHAPE);
    expect(second).toMatch(MAIL_RELAY_KEY_SHAPE);
    expect(second).not.toBe(first);
    const rows = await store.sqlAll<Record<string, unknown>>(
      "select * from mail_relay_keys where instance_id = $1",
      [o.id],
    );
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(first.slice(4));
    expect(dump).not.toContain(second.slice(4));
    const sha = (k: string) => createHash("sha256").update(k).digest("hex");
    expect(rows.map((row) => row.key_hash).sort()).toEqual(
      [sha(first), sha(second)].sort(),
    );
    expect(rows.filter((row) => row.status === "active")).toEqual([
      expect.objectContaining({ key_hash: sha(second) }),
    ]);
    const r = recorder();
    expect(await relayMail(store, first, body(), r.send)).toEqual({
      ok: false,
      reason: "bad_key",
    });
    expect(await relayMail(store, second, body(), r.send)).toEqual({
      ok: true,
    });
  });

  test("only the account that owns the office makes a key; each is audited without the key", async () => {
    const o = await office();
    const other = await office();
    expect(await makeMailRelayKey(store, other.accountId, o.id)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(
      await makeMailRelayKey(store, o.accountId, "inst-relay-missing"),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      await store.sqlAll(
        "select id from mail_relay_keys where instance_id = $1",
        [o.id],
      ),
    ).toEqual([]);
    const key = await keyFor(o);
    const events = (await store.auditEvents()).filter(
      (row) => row.target === o.id || row.instance_id === o.id,
    );
    expect(events.map((row) => row.action)).toEqual(["mail_relay.key_made"]);
    expect(JSON.stringify(events)).not.toContain(key.slice(4));
  });

  test("the operator revoke stops the office's key and is audited with who did it", async () => {
    const o = await office();
    const key = await keyFor(o);
    expect(await revokeMailRelayKeys(store, o.id, "ops-nil")).toBe(1);
    expect(await revokeMailRelayKeys(store, o.id, "ops-nil")).toBe(0);
    const r = recorder();
    expect(await relayMail(store, key, body(), r.send)).toEqual({
      ok: false,
      reason: "bad_key",
    });
    expect(r.mails).toEqual([]);
    const revoked = (await store.auditEvents()).filter(
      (row) =>
        (row.target === o.id || row.instance_id === o.id) &&
        row.action === "mail_relay.key_revoked",
    );
    expect(revoked.length).toBeGreaterThan(0);
    expect(revoked[0].actor).toBe("ops-nil");
  });
});

// ------------------------------------------------------------ provisioner

describe("the provisioner's key (part 6b)", () => {
  test("as the provisioner role: one transaction issues the key and audits it as run-installer; the daily counts stay out of reach", async () => {
    const dsn = await testDsn();
    const owner = await openTestStoreOn(dsn);
    await owner.createInstance({
      id: "inst-prov-1",
      run_id: null,
      name: "provone.isomux.app",
      plan: "V153",
      region: "EU",
      service_state: "provisioning",
      goal: "live",
      access_window_expires_at: null,
    });
    const prov = await Store.openRuntime(
      await leastPrivilegedDsn({ dsn, grants: PROVISIONER_GRANTS }),
    );
    try {
      const first = await prov.tx(() => issueMailRelayKey(prov, "inst-prov-1"));
      const second = await prov.tx(() =>
        issueMailRelayKey(prov, "inst-prov-1"),
      );
      expect(first).toMatch(MAIL_RELAY_KEY_SHAPE);
      expect(second).not.toBe(first);
      const sha = (k: string) => createHash("sha256").update(k).digest("hex");
      expect(
        await owner.sqlAll(
          "select key_hash, status from mail_relay_keys where instance_id = 'inst-prov-1' order by created_at, status",
        ),
      ).toEqual(
        expect.arrayContaining([
          { key_hash: sha(first), status: "revoked" },
          { key_hash: sha(second), status: "active" },
        ]),
      );
      const audits = (await owner.auditEvents()).filter(
        (row) => row.instance_id === "inst-prov-1",
      );
      expect(audits.map((r) => [r.actor, r.action])).toEqual([
        ["run-installer", "mail_relay.key_made"],
        ["run-installer", "mail_relay.key_made"],
      ]);
      // No grant on the daily counts, and none to delete a key.
      await expectRejection(
        prov.sqlRun(
          "insert into mail_relay_days (instance_id, day, count) values ('inst-prov-1', 1, 1)",
        ),
        /SQLSTATE 42501/,
      );
      await expectRejection(
        prov.sqlRun(
          "delete from mail_relay_keys where instance_id = 'inst-prov-1'",
        ),
        /SQLSTATE 42501/,
      );
    } finally {
      await prov.close();
      await owner.close();
    }
  });
});
