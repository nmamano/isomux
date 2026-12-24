// Who hears that a webhook's sender needs a secret, and with what text (task
// 5a0898d5): the pure parts. The office's wiring is in
// test-support/webhook-notices.test.ts.

import { describe, expect, it } from "bun:test";
import {
  routeNewSecretNotice,
  routeRefusalNotice,
  webhookPageKey,
  type WebhookNoticeDeps,
} from "./webhook-notice.ts";
import type { WebhookRefusalReason } from "./webhooks/refusals.ts";
import { defuseSenderLabels } from "../shared/identity.ts";
import { renderLogText } from "../shared/i18n/log-message.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import type { WebhookRecord } from "../shared/types.ts";

const MAKER = "agent-1700000000000-abcd";
const hook = (over: Partial<WebhookRecord> = {}): WebhookRecord => ({
  id: "wh_00000000000000aa",
  name: "issues-in",
  scheme: "github-hmac-sha256",
  signatureHeader: null,
  eventHeader: null,
  deliveryHeader: null,
  rules: [],
  target: { kind: "agent", agentId: "agent-target" },
  enabled: true,
  userId: "u-owner",
  username: "alice",
  createdBy: "alice",
  createdByAgentId: MAKER,
  createdAt: 1,
  ...over,
});
const SECOND = hook({ id: "wh_00000000000000bb", name: "deploys-in" });

// `takes`: what the maker agent does with a notice. `managerId`: who manages
// it; "gone" when no live agent has its id.
function rig(
  takes: boolean | "throws" = true,
  managerId: string | null = "u-owner",
  language: "en" | "ca" = "en",
) {
  const order: string[] = [];
  const noticed: { agentId: string; text: string }[] = [];
  const lines: { agentId: string; text: string }[] = [];
  const paged: { userId: string; key: string; text: string }[] = [];
  const deps: WebhookNoticeDeps = {
    agentManagerId: (agentId) =>
      agentId !== MAKER || managerId === "gone" ? undefined : managerId,
    noticeAgent: (agentId, _hook, text) => {
      order.push("notice");
      noticed.push({ agentId, text });
      if (takes === "throws") throw new Error("queue");
      return takes;
    },
    chatLine: (agentId, line) => {
      order.push("line");
      lines.push({ agentId, text: renderLogText(translatorFor("en"), line) });
    },
    pageMember: (userId, key, title, body) => {
      order.push("page");
      paged.push({ userId, key, text: `${title}\n${body}` });
    },
    translator: (userId) =>
      translatorFor(userId === "u-owner" ? language : "en"),
  };
  return { order, noticed, lines, paged, deps };
}

const rotateRoute = (h: WebhookRecord) => `/api/webhooks/${h.id}/secret`;

describe("routeRefusalNotice", () => {
  it("gives the agent that made the hook one notice with the fix, then one chat line", () => {
    const texts: string[] = [];
    for (const reason of [
      "bad_signature",
      "secret_missing",
    ] as WebhookRefusalReason[]) {
      const r = rig();
      expect(routeRefusalNotice(hook(), reason, r.deps)).toBeNull();
      expect(r.order).toEqual(["notice", "line"]);
      const { agentId, text } = r.noticed[0];
      expect(agentId).toBe(MAKER);
      expect(text).toContain(hook().name);
      expect(text).toContain(rotateRoute(hook()));
      // It has no sender label, so it names its author itself, and the queue
      // finds no forged label to defuse in it.
      expect(text).toStartWith("Isomux");
      expect(defuseSenderLabels(text)).toBe(text);
      expect(r.lines[0].agentId).toBe(MAKER);
      expect(r.lines[0].text).toContain(hook().name);
      texts.push(text);
    }
    expect(texts[0]).not.toBe(texts[1]);
  });

  it("asks the hook's owner when the maker cannot fix it or does not take it, with no chat line", () => {
    const cases: [string, ReturnType<typeof rig>, WebhookRecord][] = [
      ["a member made it", rig(), hook({ createdByAgentId: undefined })],
      ["the maker is gone", rig(true, "gone"), hook()],
      ["the maker has another manager", rig(true, "u-other"), hook()],
      ["the maker has no manager", rig(true, null), hook()],
      ["the maker refuses", rig(false), hook()],
      ["the maker's queue throws", rig("throws"), hook()],
    ];
    for (const [name, r, h] of cases) {
      const askOf = routeRefusalNotice(h, "bad_signature", r.deps);
      expect({
        name,
        askOf,
        paged: r.paged.map(({ userId, key }) => ({ userId, key })),
        lines: r.lines.length,
      }).toEqual({
        name,
        askOf: "u-owner",
        paged: [{ userId: "u-owner", key: webhookPageKey(h.id) }],
        lines: 0,
      });
    }
    // Only the last two were offered the notice.
    expect(cases.map(([, r]) => r.noticed.length)).toEqual([0, 0, 0, 0, 1, 1]);
  });

  it("words the ask in the owner's language, without ids or API paths", () => {
    const asks = (["en", "ca"] as const).flatMap((language) =>
      (["bad_signature", "secret_missing"] as const).map((reason) => {
        const r = rig(false, "u-owner", language);
        routeRefusalNotice(hook(), reason, r.deps);
        return r.paged[0].text;
      }),
    );
    for (const text of asks) {
      expect(text).toContain(hook().name);
      expect(text).not.toContain(hook().id);
      expect(text).not.toContain("/api/");
    }
    expect(new Set(asks).size).toBe(4);
  });
});

describe("routeNewSecretNotice", () => {
  const HOOKS = [hook(), SECOND];

  it("gives the maker one notice for all the hooks, and leaves the chat line to its caller", () => {
    const r = rig();
    expect(routeNewSecretNotice(MAKER, "u-owner", HOOKS, r.deps)).toBe("agent");
    expect(r.order).toEqual(["notice"]);
    const { agentId, text } = r.noticed[0];
    expect(agentId).toBe(MAKER);
    for (const h of HOOKS) {
      expect(text).toContain(h.name);
      expect(text).toContain(h.id);
    }
    expect(text).toStartWith("Isomux");
    expect(defuseSenderLabels(text)).toBe(text);
  });

  it("opens one ask per hook for the new owner when the maker does not take it", () => {
    for (const takes of [false, "throws"] as const) {
      const r = rig(takes);
      expect(routeNewSecretNotice(MAKER, "u-owner", HOOKS, r.deps)).toBe(
        "member",
      );
      expect(r.paged.map(({ userId, key }) => ({ userId, key }))).toEqual(
        HOOKS.map((h) => ({ userId: "u-owner", key: webhookPageKey(h.id) })),
      );
      for (const [i, h] of HOOKS.entries())
        expect(r.paged[i].text).toContain(h.name);
      expect(r.lines).toEqual([]);
    }
  });
});
