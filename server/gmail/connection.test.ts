// The connection of a mailbox: a sign-in that replaces the old one only when
// all went well, the states that the member sees, and an end after which no
// running check hands over or writes anything. Against the stand-in for
// Google (server/test-support/gmail-fake-api.ts).

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GmailSignInError } from "../../shared/gmail.ts";
import type { FakeCall } from "../test-support/gmail-fake-api.ts";
import { emptyMailbox, googleSays } from "../test-support/gmail-fake-api.ts";
import {
  DAY,
  endGmailBenches,
  GmailBench,
  HOUR,
  MINUTE,
  PRIMARY,
  SAM,
  SECOND,
} from "../test-support/gmail-fixture.ts";
import { gmailMemberDir, readAccount } from "./store.ts";
import { GMAIL_CHECK_MS } from "./supervisor.ts";

afterEach(endGmailBenches);

// Every file of the bench, as one text.
function disk(bench: GmailBench): string {
  return readdirSync(bench.stateRoot, { recursive: true, encoding: "utf8" })
    .map((f) => join(bench.stateRoot, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
}

// Holds the next call with this name; `go` lets it end.
function hold(bench: GmailBench, name: string) {
  let go!: () => void;
  const waits = new Promise<void>((resolve) => (go = resolve));
  let reached = false;
  bench.held = 1;
  bench.google.intercept = (call: FakeCall) => {
    if (call.name !== name || reached) return undefined;
    reached = true;
    return waits;
  };
  return {
    reached: () => reached,
    async go() {
      bench.held = 0;
      go();
      await bench.settle();
    },
  };
}

describe("a sign-in", () => {
  it("asks for reading alone, and stores nothing before Google agreed", async () => {
    const bench = new GmailBench();
    bench.google.mail({ from: "sam@example.com", labels: ["SENT"] });
    const key = bench.google.client();
    const started = bench.supervisor.signIn(SAM, {
      clientId: key.id,
      clientSecret: key.secret,
      keyType: "web",
    });
    if (!started.ok) throw new Error(started.error);
    const url = new URL(started.res.url);
    expect(url.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/gmail.readonly",
    );
    expect(started.res.redirectUri).toBe(
      "https://office.example.com/api/gmail/callback",
    );
    expect(started.res.url).not.toContain(key.secret);
    expect(disk(bench)).toBe("");
    expect(bench.supervisor.status(SAM)).toBeNull();

    const result = await bench.supervisor.finish(
      SAM,
      bench.google.consent(started.res.url),
    );
    await bench.settle();
    expect(result.ok).toBe(true);
    expect(bench.supervisor.status(SAM)).toMatchObject({
      address: "sam@example.com",
      keyType: "web",
    });
    const dir = gmailMemberDir(bench.stateRoot, SAM);
    for (const file of readdirSync(dir))
      expect([file, statSync(join(dir, file)).mode & 0o777]).toEqual([
        file,
        0o600,
      ]);
    const shown = JSON.stringify(bench.supervisor.status(SAM));
    for (const secret of [key.secret, "1//0", "ya29."])
      expect([secret, shown.includes(secret)]).toEqual([secret, false]);
  });

  it("works with no sent email: then there is no address", async () => {
    const bench = new GmailBench();
    await bench.connect();
    expect(bench.supervisor.status(SAM)!.address).toBeUndefined();
    expect(bench.state()).toEqual({ state: "connected" });
  });

  it("takes a Desktop key in an office with no https address, and no web key", async () => {
    const bench = new GmailBench();
    bench.origin = null;
    const key = bench.google.client();
    const req = { clientId: key.id, clientSecret: key.secret };
    expect(bench.supervisor.signIn(SAM, { ...req, keyType: "web" })).toEqual({
      ok: false,
      error: "no_https",
    });
    const result = await bench.signIn(key, "desktop");
    expect(result.ok).toBe(true);
    expect(bench.supervisor.status(SAM)!.keyType).toBe("desktop");
  });

  it("does not start while company sign-in pauses the member, or with no key", () => {
    const bench = new GmailBench();
    expect(bench.supervisor.signIn(SAM, {})).toEqual({
      ok: false,
      error: "no_key",
    });
    const key = bench.google.client();
    bench.paused.add(SAM);
    expect(
      bench.supervisor.signIn(SAM, {
        clientId: key.id,
        clientSecret: key.secret,
        keyType: "web",
      }),
    ).toEqual({ ok: false, error: "paused" });
  });

  it("is the member's own, once, and for 10 minutes", async () => {
    const bench = new GmailBench();
    const key = bench.google.client();
    const start = () => {
      const r = bench.supervisor.signIn(SAM, {
        clientId: key.id,
        clientSecret: key.secret,
        keyType: "web",
      });
      if (!r.ok) throw new Error(r.error);
      return bench.google.consent(r.res.url);
    };
    const expired = { ok: false, error: "expired" } as const;
    const finish = (userId: string, query: URLSearchParams) =>
      bench.supervisor.finish(userId, query);
    expect(
      await finish(SAM, new URLSearchParams({ state: "x", code: "y" })),
    ).toEqual(expired);

    const query = start();
    expect(await finish("u-ned", query)).toEqual(expired);
    expect(bench.supervisor.status("u-ned")).toBeNull();
    // Another member's try does not use it up.
    expect((await finish(SAM, query)).ok).toBe(true);
    expect(await finish(SAM, query)).toEqual(expired);

    const late = start();
    await bench.pass(10 * MINUTE + SECOND);
    expect(await finish(SAM, late)).toEqual(expired);
  });

  it("that fails says why, stores nothing of the new key, and leaves the old mailbox at work", async () => {
    const bench = new GmailBench();
    const old = await bench.connect();
    const cases: [
      what: string,
      error: GmailSignInError,
      arrange: (b: GmailBench) => void,
      consent?: { deny?: boolean; withoutScope?: boolean },
    ][] = [
      ["Cancel", "refused", () => {}, { deny: true }],
      ["no permission", "no_access", () => {}, { withoutScope: true }],
      [
        "a wrong secret",
        "key_refused",
        (b) => {
          b.google.intercept = (c) =>
            c.name === "token"
              ? googleSays.error(401, "invalid_client")
              : undefined;
        },
      ],
      [
        "the admin's rule",
        "admin_policy",
        (b) => {
          b.google.intercept = (c) =>
            c.name === "token"
              ? googleSays.error(400, "admin_policy_enforced")
              : undefined;
        },
      ],
      [
        "no answer",
        "check_failed",
        (b) => {
          b.google.intercept = (c) => {
            if (c.name === "token") throw new TypeError("fetch failed");
            return undefined;
          };
        },
      ],
      [
        "no lasting sign-in",
        "no_access",
        (b) => {
          b.google.intercept = (c) =>
            c.name === "token"
              ? Response.json({
                  access_token: "ya29.short",
                  expires_in: 3599,
                  scope: "https://www.googleapis.com/auth/gmail.readonly",
                  token_type: "Bearer",
                })
              : undefined;
        },
      ],
    ];
    for (const [what, error, arrange, consent] of cases) {
      const key = bench.google.client({ project: "222" });
      const r = bench.supervisor.signIn(SAM, {
        clientId: key.id,
        clientSecret: key.secret,
        keyType: "web",
      });
      if (!r.ok) throw new Error(r.error);
      const query = bench.google.consent(r.res.url, consent);
      arrange(bench);
      expect([what, await bench.supervisor.finish(SAM, query)]).toEqual([
        what,
        { ok: false, error },
      ]);
      bench.google.intercept = null;
      expect([what, readAccount(bench.stateRoot, SAM)!.clientId]).toEqual([
        what,
        old.id,
      ]);
      expect([what, disk(bench).includes(key.secret)]).toEqual([what, false]);
    }
    const mail = bench.google.mail();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("stores nothing for a member who is removed meanwhile", async () => {
    const bench = new GmailBench();
    const key = bench.google.client();
    const r = bench.supervisor.signIn(SAM, {
      clientId: key.id,
      clientSecret: key.secret,
      keyType: "web",
    });
    if (!r.ok) throw new Error(r.error);
    const query = bench.google.consent(r.res.url);
    const token = hold(bench, "token");
    const end = bench.supervisor.finish(SAM, query).then(
      () => "stored",
      () => "threw",
    );
    await bench.settle();
    expect(token.reached()).toBe(true);
    bench.closed = true;
    await token.go();
    expect(await end).toBe("threw");
    expect(disk(bench)).toBe("");
    expect(bench.supervisor.status(SAM)).toBeNull();
  });
});

describe("another sign-in", () => {
  it("with the stored key goes on from the last check, and revokes nothing", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const mail = bench.google.mail();
    bench.now += MINUTE;
    expect((await bench.signIn()).ok).toBe(true);
    await bench.check();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.google.revoked).toEqual([]);
    expect(bench.state()).toEqual({ state: "connected" });
  });

  it("with a new key of the same mailbox goes on, and ends the old sign-in of another project alone", async () => {
    for (const [project, revoked] of [
      ["111", []],
      ["222", ["111"]],
    ] as const) {
      const bench = new GmailBench();
      await bench.connect();
      const seen = bench.google.mail();
      await bench.check();
      // Quiet for longer than a check looks back.
      await bench.pass(HOUR);
      const mail = bench.google.mail();
      bench.now += MINUTE;
      expect((await bench.signIn(bench.google.client({ project }))).ok).toBe(
        true,
      );
      await bench.check();
      await bench.check();
      expect(bench.got()).toEqual([`mail: ${seen.id}`, `mail: ${mail.id}`]);
      expect([project, bench.google.revoked]).toEqual([project, [...revoked]]);
      expect([project, bench.forgotten]).toEqual([project, []]);
      expect(bench.state()).toEqual({ state: "connected" });
    }
  });

  it("with the key of another mailbox starts from now: the log of the old one goes, and its label routes are dead", async () => {
    const bench = new GmailBench();
    const other = emptyMailbox("work@example.com");
    bench.google.boxes.set("work", other);
    bench.google.box.labels.push({ id: "Label_1", name: "Bills" });
    await bench.connect();
    bench.route({ kind: "label", labelId: "Label_1", name: "Bills" }, "bills");
    bench.google.mail();
    await bench.check();
    bench.delivered.length = 0;

    bench.google.mail({ at: bench.now - MINUTE }, other);
    const key = bench.google.client({ project: "222", mailbox: "work" });
    expect((await bench.signIn(key)).ok).toBe(true);
    expect(bench.forgotten).toEqual([SAM]);
    const mail = bench.google.mail({ at: bench.now + SECOND }, other);
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    const dead = Object.fromEntries(
      bench.routes.rows(SAM).map((r) => [r.match.kind, r.dead]),
    );
    expect(dead).toEqual({ tab: undefined, label: "label_gone" });
  });

  it("with the key of another mailbox: a label there with the same id is another label", async () => {
    const bench = new GmailBench();
    const other = emptyMailbox("work@example.com");
    other.labels.push({ id: "Label_1", name: "Salaries" });
    bench.google.boxes.set("work", other);
    bench.google.box.labels.push({ id: "Label_1", name: "Bills" });
    await bench.connect(null);
    const route = bench.route(
      { kind: "label", labelId: "Label_1", name: "Bills" },
      "bills",
    );
    const key = bench.google.client({ project: "222", mailbox: "work" });
    expect((await bench.signIn(key)).ok).toBe(true);
    bench.google.mail({ at: bench.now + SECOND, labels: ["Label_1"] }, other);
    await bench.pass(2 * HOUR);
    expect(bench.got()).toEqual([]);
    expect(bench.routes.rows(SAM)[0].dead).toBe("label_gone");

    // The member picks the label of this mailbox.
    const match = {
      kind: "label",
      labelId: "Label_1",
      name: "Salaries",
    } as const;
    expect(bench.routes.update(SAM, route, { match }).ok).toBe(true);
    const mail = bench.google.mail({ labels: ["Label_1"] }, other);
    await bench.pass(2 * HOUR);
    expect(bench.got()).toEqual([`bills: ${mail.id}`]);
  });

  it("with a key of another Google project starts that project's day", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.mail();
    await bench.check();
    bench.google.requestsToday = 5_000;
    await bench.check();
    expect(bench.state()).toMatchObject({ state: "no_contact" });
    bench.google.requestsToday = 0;
    const key = bench.google.client({ project: "222" });
    expect((await bench.signIn(key)).ok).toBe(true);
    expect(bench.state()).toEqual({ state: "connected" });
  });

  it("stores nothing when a disconnect or a pause came before Google's answer", async () => {
    const ends = {
      disconnect: (b: GmailBench) => b.supervisor.disconnect(SAM),
      pause: (b: GmailBench) => {
        b.paused.add(SAM);
        b.supervisor.pause(SAM);
      },
    };
    for (const [how, end] of Object.entries(ends)) {
      const bench = new GmailBench();
      const key = bench.google.client();
      const begun = bench.supervisor.signIn(SAM, {
        clientId: key.id,
        clientSecret: key.secret,
        keyType: "web",
      });
      if (!begun.ok) throw new Error(begun.error);
      const held = hold(bench, "token");
      const result = bench.supervisor.finish(
        SAM,
        bench.google.consent(begun.res.url),
      );
      await bench.settle();
      expect([how, held.reached()]).toEqual([how, true]);
      end(bench);
      await held.go();
      expect([how, (await result).ok]).toEqual([how, false]);
      expect([how, readAccount(bench.stateRoot, SAM)]).toEqual([how, null]);
      expect([how, bench.google.revoked]).toEqual([how, ["111"]]);
    }
  });

  it("that was begun earlier and ends later changes nothing: the newer one stays", async () => {
    const bench = new GmailBench();
    const slow = bench.google.client({ project: "222" });
    const begun = bench.supervisor.signIn(SAM, {
      clientId: slow.id,
      clientSecret: slow.secret,
      keyType: "web",
    });
    if (!begun.ok) throw new Error(begun.error);
    const held = hold(bench, "token");
    const late = bench.supervisor.finish(
      SAM,
      bench.google.consent(begun.res.url),
    );
    await bench.settle();
    expect(held.reached()).toBe(true);
    const kept = await bench.connect();
    await held.go();
    expect((await late).ok).toBe(false);
    expect(readAccount(bench.stateRoot, SAM)!.clientId).toBe(kept.id);
    expect(bench.google.revoked).toEqual(["222"]);
  });

  it("that cannot be saved leaves the mailbox at work", async () => {
    for (const file of ["account.json", "position.json"] as const) {
      const bench = new GmailBench();
      await bench.connect();
      const saved = bench.failWrites(file);
      await expect(bench.signIn()).rejects.toThrow();
      saved();
      const mail = bench.google.mail();
      await bench.check();
      expect([file, bench.got()]).toEqual([file, [`mail: ${mail.id}`]]);
      expect(bench.google.revoked).toEqual([]);
    }
  });
});

describe("the state", () => {
  const fail = (bench: GmailBench) => {
    bench.google.intercept = () => googleSays.unavailable();
  };

  it("is no_contact after some failed checks, with one page after an hour, and ends with a good check", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const good = bench.supervisor.status(SAM)!.lastCheckAt!;
    fail(bench);
    await bench.check();
    expect(bench.state()).toEqual({ state: "connected" });
    await bench.pass(15 * MINUTE);
    const state = bench.state();
    if (state?.state !== "no_contact") throw new Error(state?.state);
    expect(Math.abs(state.since - good)).toBeLessThanOrEqual(MINUTE);
    expect(bench.pages.length).toBe(0);
    await bench.pass(3 * HOUR);
    expect(bench.pages.length).toBe(1);

    bench.google.intercept = null;
    await bench.check();
    expect(bench.state()).toEqual({ state: "connected" });
    fail(bench);
    await bench.pass(3 * HOUR);
    expect(bench.pages.length).toBe(2);
  });

  it("is dead at once when Google ended the sign-in, with one page and no more calls", async () => {
    for (const [reason, end] of [
      ["signed_out", (b: GmailBench) => b.google.revokeProject("111")],
      [
        "key_deleted",
        (b: GmailBench) => {
          b.google.expireAccess();
          for (const c of b.google.clients.values()) c.deleted = true;
        },
      ],
      [
        "admin_policy",
        (b: GmailBench) => {
          b.google.expireAccess();
          b.google.intercept = (c) =>
            c.name === "renew"
              ? googleSays.error(400, "admin_policy_enforced")
              : undefined;
        },
      ],
    ] as const) {
      const bench = new GmailBench();
      await bench.connect();
      end(bench);
      await bench.check();
      expect(bench.state()).toMatchObject({ state: "dead", reason });
      const calls = bench.google.calls.length;
      await bench.pass(DAY);
      expect([reason, bench.google.calls.length]).toEqual([reason, calls]);
      expect([reason, bench.pages.length]).toEqual([reason, 1]);
      // Also after a restart.
      await bench.restart();
      await bench.check();
      expect(bench.state()).toMatchObject({ state: "dead", reason });
      expect([reason, bench.pages.length]).toEqual([reason, 1]);
    }
  });

  it("goes back to connected with a sign-in, and the emails of the meantime arrive", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.revokeProject("111");
    await bench.check();
    const mail = bench.google.mail();
    await bench.pass(DAY);
    expect((await bench.signIn()).ok).toBe(true);
    await bench.check();
    expect(bench.state()).toEqual({ state: "connected" });
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("goes on at the usual pace when the day's limit ends in failed checks or in a pause", async () => {
    for (const how of ["failed checks", "pause"]) {
      const bench = new GmailBench();
      // The last good check is 8 minutes before midnight in California.
      bench.now = Date.UTC(2027, 0, 6, 7, 47);
      await bench.connect();
      bench.google.requestsToday = 5_000;
      await bench.check();
      expect(bench.state()).toMatchObject({
        state: "no_contact",
        until: Date.UTC(2027, 0, 6, 8),
      });
      fail(bench);
      if (how === "pause") bench.paused.add(SAM);
      const before = bench.google.calls.length;
      // A plan for a time that is past would never let this end.
      await bench.pass(10 * MINUTE);
      if (how === "pause") {
        bench.paused.clear();
        await bench.pass(5 * MINUTE);
      }
      const calls = bench.google.calls.length - before;
      expect([how, calls > 0 && calls < 5]).toEqual([how, true]);
      expect(bench.state()).toMatchObject({ state: "no_contact" });
      expect(bench.state()).not.toHaveProperty("until");
    }
  });

  it("stays connected when only the access token ended", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.expireAccess();
    const mail = bench.google.mail();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.state()).toEqual({ state: "connected" });
  });

  it("is never dead for a 401 alone: a renewal that works makes it a failed check", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.intercept = (call) => {
      if (call.name === "search_threads") bench.google.expireAccess();
      return undefined;
    };
    const renewals = bench.google.count("renew");
    await bench.check();
    expect(bench.google.count("renew") - renewals).toBe(1);
    await bench.pass(20 * MINUTE);
    expect(bench.state()).toMatchObject({ state: "no_contact" });
  });
});

describe("a disk that takes no write", () => {
  it("fails the check; the next good one delivers the email once", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const mail = bench.google.mail();
    const free = bench.failWrites("position.json");
    await bench.pass(20 * MINUTE);
    expect(bench.errors.length).toBeGreaterThan(0);
    expect(bench.state()).toMatchObject({ state: "no_contact" });
    free();
    await bench.check();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(bench.state()).toEqual({ state: "connected" });
  });

  it("does not hide that Google ended the sign-in", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.revokeProject("111");
    bench.failWrites("position.json");
    await bench.check();
    expect(bench.state()).toMatchObject({
      state: "dead",
      reason: "signed_out",
    });
    expect(bench.pages.length).toBe(1);
  });
});

describe("a running check", () => {
  const STEPS = ["search_threads", "get_message", "renew"];

  // A mailbox whose next check waits at this call of Google.
  async function waitingAt(step: string) {
    const bench = new GmailBench();
    await bench.connect();
    bench.google.mail();
    if (step === "renew") bench.google.expireAccess();
    const held = hold(bench, step);
    await bench.check();
    expect([step, held.reached()]).toEqual([step, true]);
    return { bench, held };
  }

  it("hands over and writes nothing after a disconnect", async () => {
    for (const step of STEPS) {
      const { bench, held } = await waitingAt(step);
      bench.supervisor.disconnect(SAM);
      expect(bench.forgotten).toEqual([SAM]);
      const dir = gmailMemberDir(bench.stateRoot, SAM);
      expect([step, existsSync(dir)]).toEqual([step, false]);
      await held.go();
      await bench.pass(HOUR);
      expect([step, bench.got()]).toEqual([step, []]);
      expect([step, bench.refused, bench.missed]).toEqual([step, [], []]);
      expect([step, existsSync(dir)]).toEqual([step, false]);
      expect(bench.supervisor.status(SAM)).toBeNull();
      expect([step, bench.google.revoked]).toEqual([step, ["111"]]);
    }
  });

  it("hands over nothing in a pause; the email comes once after it", async () => {
    for (const step of STEPS) {
      const { bench, held } = await waitingAt(step);
      bench.paused.add(SAM);
      bench.supervisor.pause(SAM);
      await held.go();
      const calls = bench.google.calls.length;
      await bench.pass(HOUR);
      expect([step, bench.got()]).toEqual([step, []]);
      expect([step, bench.google.calls.length]).toEqual([step, calls]);
      bench.google.intercept = null;
      bench.paused.delete(SAM);
      bench.supervisor.resume(SAM);
      await bench.check();
      await bench.check();
      expect([step, bench.delivered.length]).toEqual([step, 1]);
    }
  });

  it("gives an email to its route as it is after the read: a new agent, or none", async () => {
    const changes = {
      moved: (b: GmailBench, id: string) =>
        b.routes.update(SAM, id, { agentId: "trips" }),
      deleted: (b: GmailBench, id: string) => b.routes.remove(SAM, id),
    };
    for (const [how, change] of Object.entries(changes)) {
      const { bench, held } = await waitingAt("get_message");
      const { id } = bench.routes.rows(SAM)[0];
      change(bench, id);
      await held.go();
      await bench.check();
      expect([how, bench.delivered.map((d) => d.agentId)]).toEqual([
        how,
        how === "moved" ? ["trips"] : [],
      ]);
      expect([how, bench.refused.map((r) => [r.routeId, r.reason])]).toEqual([
        how,
        how === "moved" ? [] : [[id, "route_gone"]],
      ]);
    }
  });

  // Company sign-in looks at a member once a minute, so a short pause can end
  // before anybody says pause() or resume().
  it("that meets a pause nobody told it about does not end the checks", async () => {
    const bench = new GmailBench();
    await bench.connect();
    const mail = bench.google.mail();
    bench.paused.add(SAM);
    await bench.check();
    expect(bench.got()).toEqual([]);
    bench.paused.delete(SAM);
    await bench.check();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("does not bring back a connection that a read of the labels found dead", async () => {
    const bench = new GmailBench();
    await bench.connect();
    let answer!: (response: Response) => void;
    bench.held = 1;
    bench.google.intercept = (call) =>
      call.name === "search_threads"
        ? new Promise((resolve) => (answer = resolve))
        : undefined;
    await bench.check();
    bench.google.revokeProject("111");
    await expect(bench.supervisor.labels(SAM)).rejects.toThrow();
    expect(bench.state()).toMatchObject({ state: "dead" });
    const calls = bench.google.calls.length;
    answer(googleSays.noEmail());
    bench.held = 0;
    await bench.pass(HOUR);
    expect(bench.state()).toMatchObject({ state: "dead" });
    expect(bench.google.calls.length).toBe(calls);
    expect(bench.pages.length).toBe(1);
  });

  it("goes on when nobody can be told its status", async () => {
    const bench = new GmailBench();
    bench.onStatus = () => {
      throw new Error("no page");
    };
    await bench.connect();
    const mail = bench.google.mail();
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
  });

  it("hands over no second delivery when the first one ended the connection", async () => {
    const bench = new GmailBench();
    await bench.connect();
    bench.route({ kind: "sender", value: "school.example" }, "trips");
    bench.google.mail();
    bench.google.mail({ from: "a@school.example" });
    bench.onDeliver = () => bench.supervisor.disconnect(SAM);
    await bench.check();
    expect(bench.delivered.length).toBe(1);
    expect(existsSync(gmailMemberDir(bench.stateRoot, SAM))).toBe(false);
  });

  it("does not write over the mailbox that a new key brought", async () => {
    const { bench, held } = await waitingAt("search_threads");
    const other = emptyMailbox("work@example.com");
    bench.google.boxes.set("work", other);
    const key = bench.google.client({ project: "222", mailbox: "work" });
    expect((await bench.signIn(key)).ok).toBe(true);
    await held.go();
    const mail = bench.google.mail({ at: bench.now + SECOND }, other);
    await bench.check();
    expect(bench.got()).toEqual([`mail: ${mail.id}`]);
    expect(readAccount(bench.stateRoot, SAM)!.clientId).toBe(key.id);
  });

  it("is the only one: a slow Google gets no second check beside it", async () => {
    const { bench, held } = await waitingAt("search_threads");
    const calls = bench.google.calls.length;
    await bench.pass(2 * GMAIL_CHECK_MS);
    expect(bench.google.calls.length).toBe(calls);
    await held.go();
    expect(bench.delivered.length).toBe(1);
  });
});

it("a disconnect ends the sign-in at Google also when the log rows cannot go", async () => {
  const bench = new GmailBench();
  await bench.connect();
  bench.onForget = () => {
    throw new Error("no log");
  };
  expect(() => bench.supervisor.disconnect(SAM)).toThrow();
  await bench.settle();
  expect(bench.google.revoked).toEqual(["111"]);
  expect(disk(bench)).toBe("");
});

it("a disconnect ends also when Google does not take the revoke", async () => {
  const bench = new GmailBench();
  await bench.connect();
  bench.google.intercept = (call) =>
    call.name === "revoke" ? googleSays.unavailable() : undefined;
  bench.supervisor.disconnect(SAM);
  await bench.settle();
  expect(bench.google.count("revoke")).toBe(1);
  expect(bench.supervisor.status(SAM)).toBeNull();
  expect(disk(bench)).toBe("");
});

it("no error and no page holds a secret, an address or a word of an email", async () => {
  const bench = new GmailBench();
  const client = await bench.connect();
  bench.google.mail({
    from: "secret-sender@shop.example",
    subject: "secret-subject",
    text: "secret-text",
  });
  const account = readAccount(bench.stateRoot, SAM)!;
  // Google quotes the request and an email in what it answers.
  const quoting = () =>
    new Response(
      `bad ${client.secret} ${account.refreshToken} ya29.x secret-text secret-sender@shop.example`,
      { status: 500 },
    );
  for (const name of ["get_message", "search_threads", "renew"]) {
    if (name === "renew") bench.google.expireAccess();
    bench.google.intercept = (c) => (c.name === name ? quoting() : undefined);
    await bench.pass(90 * MINUTE);
  }
  expect(bench.pages.length).toBeGreaterThan(0);
  const said = [
    ...bench.errors.map((e) =>
      e instanceof Error
        ? `${e.message} ${e.stack} ${String(e.cause)}`
        : String(e),
    ),
    ...bench.pages.map((p) => JSON.stringify(p)),
  ].join("\n");
  expect(bench.errors.length).toBeGreaterThan(0);
  for (const secret of [
    client.secret,
    account.refreshToken,
    "ya29.",
    "secret-",
    "sam@example.com",
  ])
    expect([secret, said.includes(secret)]).toEqual([secret, false]);
});

it("a new route gets no email from before it", async () => {
  const bench = new GmailBench();
  await bench.connect(null);
  bench.google.mail();
  await bench.check();
  expect(bench.supervisor.status(SAM)!.others).toBe(1);
  bench.route(PRIMARY, "mail");
  await bench.check();
  expect(bench.got()).toEqual([]);
});
