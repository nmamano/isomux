// What an app may send to POST /api/app/messages, field by field, and how
// often (task eea114cc). What the route makes of it is in
// server/test-support/routes-app-messages.test.ts.

import { describe, expect, it } from "bun:test";
import {
  APP_MESSAGES_EVERY_MAX,
  APP_MESSAGES_EVERY_MIN,
  APP_MESSAGES_ID_MAX,
  APP_MESSAGES_ITEMS_MAX,
  APP_MESSAGES_TEXT_MAX,
  APP_MESSAGE_RESULTS,
} from "../../shared/message-log.ts";
import {
  APP_REPORT_AHEAD_MS,
  APP_REPORT_LIMIT,
  APP_REPORT_WINDOW_MS,
  createAppReportLimiter,
  parseAppReport,
} from "./app-report.ts";

const NOW = 1_800_000_000_000;
const ITEM = { id: "m1", chat: "Orders", at: NOW, result: "delivered" };
const withItem = (over: object) => ({
  state: "ok",
  items: [ITEM, { ...ITEM, ...over }],
});
const x = (n: number) => "x".repeat(n);

describe("an app's report", () => {
  it("passes as it is, up to each limit", () => {
    const most = {
      state: "problem",
      problem: x(APP_MESSAGES_TEXT_MAX),
      everySeconds: APP_MESSAGES_EVERY_MAX,
      items: Array.from({ length: APP_MESSAGES_ITEMS_MAX }, (_, i) => ({
        ...ITEM,
        id: String(i).padStart(APP_MESSAGES_ID_MAX, "0"),
        chat: x(APP_MESSAGES_TEXT_MAX),
        at: i === 0 ? 0 : NOW + APP_REPORT_AHEAD_MS,
        result: APP_MESSAGE_RESULTS[i % APP_MESSAGE_RESULTS.length],
        reason: x(APP_MESSAGES_TEXT_MAX),
        agentId: "agent-a",
      })),
    };
    for (const body of [
      { state: "ok" },
      { state: "ok", everySeconds: APP_MESSAGES_EVERY_MIN, items: [] },
      withItem({ chat: "Família 👩‍👩‍👧 注文", reason: 'it\'s "late"' }),
      most,
    ])
      expect(parseAppReport(body, NOW)).toMatchObject({
        ok: true,
        report: body,
      });
  });

  it("a wrong field refuses the report, and the answer names the field", () => {
    const text = (field: string, max: number): [unknown, string][] =>
      [
        "",
        " \t ",
        "  ",
        x(max + 1),
        "a\nb",
        "a\u0000b",
        "a\u007fb",
        "a\u0085b",
        "a\u202eb",
        "a\u2066b",
        "a\u2028b",
        7,
        null,
      ].map((v) => [withItem({ [field]: v }), `items[1].${field}`]);
    const rows: [unknown, string][] = [
      [{}, "state"],
      [{ state: "fine" }, "state"],
      [{ state: "problem" }, "problem"],
      [{ state: "problem", problem: " " }, "problem"],
      [{ state: "problem", problem: x(APP_MESSAGES_TEXT_MAX + 1) }, "problem"],
      [{ state: "problem", problem: "a\u202eb" }, "problem"],
      [{ state: "ok", problem: "signed out" }, "problem"],
      ...[
        APP_MESSAGES_EVERY_MIN - 1,
        APP_MESSAGES_EVERY_MAX + 1,
        90.5,
        "300",
        null,
      ].map((everySeconds): [unknown, string] => [
        { state: "ok", everySeconds },
        "everySeconds",
      ]),
      [{ state: "ok", items: {} }, "items"],
      [{ state: "ok", items: null }, "items"],
      [
        {
          state: "ok",
          items: Array.from({ length: APP_MESSAGES_ITEMS_MAX + 1 }, () => ITEM),
        },
        "items",
      ],
      [{ state: "ok", items: [ITEM, null] }, "items[1]"],
      [{ state: "ok", items: [ITEM, []] }, "items[1]"],
      [{ state: "ok", items: [ITEM, "m2"] }, "items[1]"],
      ...text("id", APP_MESSAGES_ID_MAX),
      ...text("chat", APP_MESSAGES_TEXT_MAX),
      ...text("reason", APP_MESSAGES_TEXT_MAX),
      ...[
        -1,
        1.5,
        String(NOW),
        null,
        undefined,
        NOW + APP_REPORT_AHEAD_MS + 1,
      ].map((at): [unknown, string] => [withItem({ at }), "items[1].at"]),
      ...["too_old", "sent", "", null, undefined].map(
        (result): [unknown, string] => [
          withItem({ result }),
          "items[1].result",
        ],
      ),
      ...["", 5, null].map((agentId): [unknown, string] => [
        withItem({ agentId }),
        "items[1].agentId",
      ]),
      // A wrong name is a mistake that the app must hear of.
      [{ state: "ok", every: 60 }, "every"],
      [withItem({ text: "hello" }), "items[1].text"],
    ];
    const wrong = rows.flatMap(([body, field]) => {
      const got = parseAppReport(body, NOW);
      return !got.ok && got.message.includes(field)
        ? []
        : [{ body: JSON.stringify(body).slice(0, 120), field, got }];
    });
    expect(wrong).toEqual([]);
    for (const body of [null, undefined, [], "ok", 5])
      expect([body, parseAppReport(body, NOW).ok]).toEqual([body, false]);
  });
});

describe("how often an app may report", () => {
  it("the limit in each window, by source; a refusal says when the next one passes, and spends nothing", () => {
    let now = NOW;
    const limiter = createAppReportLimiter(() => now);
    for (let i = 0; i < APP_REPORT_LIMIT; i++) {
      expect([i, limiter.take("a").ok]).toEqual([i, true]);
      now += 100;
    }
    const over = limiter.take("a");
    if (over.ok) throw new Error("one too many passed");
    expect(over.retryAfterSec).toBe(
      Math.ceil((NOW + APP_REPORT_WINDOW_MS - now) / 1000),
    );
    expect(limiter.take("b").ok).toBe(true);
    now += over.retryAfterSec * 1000;
    expect(limiter.take("a").ok).toBe(true);
  });

  it("a deleted app's count goes", () => {
    const limiter = createAppReportLimiter(() => NOW);
    for (let i = 0; i < APP_REPORT_LIMIT; i++) limiter.take("a");
    expect(limiter.take("a").ok).toBe(false);
    limiter.forget("a");
    expect(limiter.take("a").ok).toBe(true);
  });
});
