// The rows of refused deliveries and the daily limit of a hook's notice (task
// 5a0898d5), with a fake clock and a temp folder. The ingress stages that
// count are in ingress.test.ts, who hears it in ../webhook-notice.test.ts,
// and the whole path in ../test-support/webhook-notices.test.ts.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  NOTICE_GAP_MS,
  REFUSALS_BEFORE_NOTICE,
  createWebhookRefusals,
  type WebhookRefusals,
} from "./refusals.ts";
import { atomicWriteFileSync } from "../persistence.ts";
import type { WebhookRecord } from "../../shared/types.ts";

let root: string;
let dir: string;
let t: number;
let errors: ReturnType<typeof spyOn>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "webhook-refusals-"));
  dir = join(root, "webhooks");
  t = 1_800_000_000_000;
  errors = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

const hookOf = (id: string): WebhookRecord => ({
  id,
  name: `name-${id}`,
  scheme: "github-hmac-sha256",
  signatureHeader: null,
  eventHeader: null,
  deliveryHeader: null,
  rules: [],
  target: { kind: "agent", agentId: "agent-1" },
  enabled: true,
  userId: "user-1",
  username: "alice",
  createdBy: "alice",
  createdAt: 1,
});
const HOOK = hookOf("wh_00000000000000aa");
const OTHER = hookOf("wh_00000000000000bb");

// One office. boot() is a new process over the same folder.
function rig() {
  const r = {
    told: [] as { hookId: string; reason: string }[],
    closed: [] as { userId: string; hookId: string }[],
    writes: 0,
    // Whose ask the next tells open; null: the agent takes the notice.
    askOf: null as string | null,
    failWrites: false,
    onTell: () => {},
    onClose: () => {},
    boot(): WebhookRefusals {
      return createWebhookRefusals({
        dir,
        now: () => t,
        writeFile: (path, data) => {
          r.writes++;
          if (r.failWrites) throw new Error("disk full");
          atomicWriteFileSync(path, data);
        },
        tell: (record, reason) => {
          r.told.push({ hookId: record.id, reason });
          r.onTell();
          return r.askOf;
        },
        closeAsk: (userId, hookId) => {
          r.closed.push({ userId, hookId });
          r.onClose();
        },
      });
    },
  };
  return r;
}

function refuse(refusals: WebhookRefusals, times: number, hook = HOOK): void {
  for (let i = 0; i < times; i++) refusals.refused(hook, "bad_signature");
}
const toNotice = (refusals: WebhookRefusals, hook = HOOK) =>
  refuse(refusals, REFUSALS_BEFORE_NOTICE, hook);

describe("a row of refused deliveries", () => {
  it("tells once, at the third in a row, with the reason of that one", () => {
    const r = rig();
    const refusals = r.boot();
    refuse(refusals, REFUSALS_BEFORE_NOTICE - 1);
    expect(r.told).toEqual([]);
    refusals.refused(HOOK, "secret_missing");
    expect(r.told).toEqual([{ hookId: HOOK.id, reason: "secret_missing" }]);
  });

  it("an accepted delivery ends the row, and each hook has its own", () => {
    const r = rig();
    const refusals = r.boot();
    refuse(refusals, REFUSALS_BEFORE_NOTICE - 1);
    refusals.settled(HOOK.id);
    refuse(refusals, REFUSALS_BEFORE_NOTICE - 1);
    refuse(refusals, REFUSALS_BEFORE_NOTICE - 1, OTHER);
    expect(r.told).toEqual([]);
    refuse(refusals, 1, OTHER);
    expect(r.told.map((n) => n.hookId)).toEqual([OTHER.id]);
  });

  it("goes on after a restart, and so does the daily limit", () => {
    const r = rig();
    refuse(r.boot(), REFUSALS_BEFORE_NOTICE - 1);
    refuse(r.boot(), 1);
    expect(r.told).toHaveLength(1);
    toNotice(r.boot());
    expect(r.told).toHaveLength(1);
  });
});

describe("at most one notice a day", () => {
  it("counts the refusals inside the day, writes nothing past the third, and tells at the first one after it", () => {
    const r = rig();
    const refusals = r.boot();
    toNotice(refusals);
    t += NOTICE_GAP_MS - 1;
    toNotice(refusals);
    const writes = r.writes;
    refuse(refusals, 20);
    expect(r.writes).toBe(writes);
    expect(r.told).toHaveLength(1);
    t += 1;
    refuse(refusals, 1);
    expect(r.told).toHaveLength(2);
    // The second notice starts a new day and a new row.
    t += NOTICE_GAP_MS;
    refuse(refusals, REFUSALS_BEFORE_NOTICE - 1);
    expect(r.told).toHaveLength(2);
    refuse(refusals, 1);
    expect(r.told).toHaveLength(3);
  });

  it("an accepted delivery does not lift it", () => {
    const r = rig();
    const refusals = r.boot();
    toNotice(refusals);
    // One refusal, so that the accepted delivery has a row to end.
    refuse(refusals, 1);
    refusals.settled(HOOK.id);
    toNotice(refusals);
    expect(r.told).toHaveLength(1);
    t += NOTICE_GAP_MS;
    refuse(refusals, 1);
    expect(r.told).toHaveLength(2);
  });

  it("is on disk before anybody is told, so a crash there does not tell again", () => {
    const r = rig();
    let toldByNext = -1;
    r.onTell = () => {
      r.onTell = () => {};
      const before = r.told.length;
      toNotice(r.boot());
      toldByNext = r.told.length - before;
    };
    toNotice(r.boot());
    expect(toldByNext).toBe(0);
  });

  it("holds when the disk is full, and when the tell throws", () => {
    const full = rig();
    full.failWrites = true;
    const a = full.boot();
    toNotice(a);
    toNotice(a);
    expect(full.writes).toBeGreaterThan(0);
    expect(full.told).toHaveLength(1);

    const throwing = rig();
    throwing.onTell = () => {
      throw new Error("no office");
    };
    const b = throwing.boot();
    toNotice(b, OTHER);
    toNotice(b, OTHER);
    expect(throwing.told).toHaveLength(1);
    // Both kinds of failure are logged.
    expect(errors.mock.calls.length).toBeGreaterThan(1);
  });
});

describe("the member's ask", () => {
  it("closes once when a delivery is accepted, also after a restart", () => {
    const r = rig();
    r.askOf = "user-1";
    toNotice(r.boot());
    const refusals = r.boot();
    refusals.settled(HOOK.id);
    refusals.settled(HOOK.id);
    expect(r.closed).toEqual([{ userId: "user-1", hookId: HOOK.id }]);
  });

  it("stays open at the next notice to the same member, and closes when another receiver gets it", () => {
    const r = rig();
    const refusals = r.boot();
    const nextNotice = (askOf: string | null) => {
      r.askOf = askOf;
      t += NOTICE_GAP_MS;
      toNotice(refusals);
    };
    nextNotice("user-1");
    nextNotice("user-1");
    expect(r.told).toHaveLength(2);
    expect(r.closed).toEqual([]);
    nextNotice("user-2");
    expect(r.closed.map((c) => c.userId)).toEqual(["user-1"]);
    // The agent takes the third one.
    nextNotice(null);
    expect(r.closed.map((c) => c.userId)).toEqual(["user-1", "user-2"]);
    refusals.settled(HOOK.id);
    expect(r.closed).toHaveLength(2);
  });

  it("a close that throws does not throw out of the store", () => {
    const r = rig();
    r.askOf = "user-1";
    r.onClose = () => {
      throw new Error("no office");
    };
    const refusals = r.boot();
    toNotice(refusals);
    refusals.settled(HOOK.id);
    expect(r.closed).toHaveLength(1);
  });

  it("closes when the hook is deleted, which leaves nothing of it on disk", () => {
    const r = rig();
    r.askOf = "user-1";
    const refusals = r.boot();
    toNotice(refusals);
    const file = join(dir, "refusals.json");
    expect(readFileSync(file, "utf-8")).toContain(HOOK.id);
    refusals.forget(HOOK.id);
    expect(r.closed).toEqual([{ userId: "user-1", hookId: HOOK.id }]);
    expect(readFileSync(file, "utf-8")).not.toContain(HOOK.id);
  });
});

describe("a new secret that somebody was told about", () => {
  it("ends the row and starts the day", () => {
    const r = rig();
    const refusals = r.boot();
    refuse(refusals, REFUSALS_BEFORE_NOTICE - 1);
    refusals.secretChanged(HOOK.id, null);
    toNotice(refusals);
    expect(r.told).toEqual([]);
    t += NOTICE_GAP_MS;
    refuse(refusals, 1);
    expect(r.told).toHaveLength(1);
  });

  it("closes the old manager's ask, never the one just opened", () => {
    const r = rig();
    r.askOf = "user-1";
    const refusals = r.boot();
    toNotice(refusals);
    refusals.secretChanged(HOOK.id, "user-1");
    expect(r.closed).toEqual([]);
    refusals.secretChanged(HOOK.id, "user-2");
    expect(r.closed.map((c) => c.userId)).toEqual(["user-1"]);
    refusals.settled(HOOK.id);
    expect(r.closed.map((c) => c.userId)).toEqual(["user-1", "user-2"]);
  });
});

describe("refusals.json", () => {
  it("an accepted or deleted hook with no refusals writes nothing", () => {
    const r = rig();
    const refusals = r.boot();
    refusals.settled(HOOK.id);
    refusals.forget(HOOK.id);
    expect(r.writes).toBe(0);
    // The control: a refusal writes.
    refuse(refusals, 1);
    expect(r.writes).toBe(1);
  });

  it("a file that cannot be read counts as empty", () => {
    const r = rig();
    refuse(r.boot(), 1);
    for (const text of [
      "{not json",
      "[]",
      "null",
      JSON.stringify({ [HOOK.id]: { row: "2", noticedAt: "x", askOf: 7 } }),
      JSON.stringify({ [HOOK.id]: null }),
    ]) {
      writeFileSync(join(dir, "refusals.json"), text);
      r.told.length = 0;
      const refusals = r.boot();
      refuse(refusals, REFUSALS_BEFORE_NOTICE - 1);
      expect({ text, told: r.told.length }).toEqual({ text, told: 0 });
      refuse(refusals, 1);
      expect({ text, told: r.told.length }).toEqual({ text, told: 1 });
    }
  });

  it("is in a folder only the office can enter", () => {
    refuse(rig().boot(), 1);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
