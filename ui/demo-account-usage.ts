// The demo's plan-allowance numbers: the account usage card and the bars in an
// agent's header.

import type { AccountUsageRowWire } from "../shared/contract-shapes.ts";
import type { AgentBackendType, AgentInfo } from "../shared/types.ts";
import { isOfficeAccountUsage } from "../shared/account-usage.ts";

// The owners' account usage card (task 3e70b6d4): the office sign-ins and
// Marco's own Claude account, read a moment ago.
export function demoAccountUsageRows(): AccountUsageRowWire[] {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const week = (used: number, resetIn: number) => ({
    label: "Weekly",
    shortLabel: "WK",
    usedPercent: used,
    resetsAtMs: now + resetIn,
  });
  const fiveHour = (used: number) => ({
    label: "5-hour",
    shortLabel: "5h",
    usedPercent: used,
    resetsAtMs: now + 2 * 60 * 60 * 1000,
  });
  const observedAtMs = now - 20_000;
  return [
    {
      id: "demo-office-claude",
      provider: "claude",
      owners: [{ kind: "office" }],
      accountLabel: "office@example.com",
      identity: "demo-office-claude",
      members: ["Maya"],
      state: "usage",
      plan: "Max",
      windows: [
        week(41, 3 * day),
        fiveHour(18),
        {
          label: "Weekly (Fable)",
          shortLabel: "WK",
          usedPercent: 63,
          resetsAtMs: now + 3 * day,
          modelFamily: "fable",
        },
      ],
      weeklyIndex: 0,
      observedAtMs,
    },
    {
      id: "demo-marco-claude",
      provider: "claude",
      owners: [{ kind: "member", username: "Marco" }],
      accountLabel: "marco@example.com",
      identity: "demo-marco-claude",
      members: ["Marco"],
      state: "usage",
      plan: "Pro",
      windows: [week(12, 5 * day), fiveHour(4)],
      weeklyIndex: 0,
      observedAtMs,
    },
    {
      id: "demo-office-codex",
      provider: "codex",
      owners: [{ kind: "office" }],
      accountLabel: "office@example.com",
      identity: "demo-office-codex",
      members: [],
      state: "usage",
      plan: "Plus",
      windows: [week(70, 2 * day), fiveHour(35)],
      weeklyIndex: 0,
      observedAtMs,
    },
    {
      id: "demo-lena-claude",
      provider: "claude",
      owners: [{ kind: "member", username: "Lena" }],
      accountLabel: "lena@example.com",
      identity: "demo-lena-claude",
      members: ["Lena"],
      state: "usage",
      plan: "Max",
      windows: [week(88, 2.5 * day), fiveHour(60)],
      weeklyIndex: 0,
      observedAtMs,
    },
    {
      id: "demo-omar-claude",
      provider: "claude",
      owners: [{ kind: "member", username: "Omar" }],
      accountLabel: null,
      identity: null,
      members: ["Omar"],
      state: "no_limit",
      plan: null,
      windows: [],
      weeklyIndex: null,
      observedAtMs: null,
    },
  ];
}

// Plan-allowance reading for the demo's agents: the plan and windows of the
// engine's office account in the usage card, so a header and the card agree.
// Account-scoped in the real server - every agent signed in to the same account
// reports the same figure. A simplification: a real agent on its member's own
// sign-in shows that account's figure, and the demo shows the office's there
// too. Claude and Codex report an allowance; OpenCode does not, so it has no
// account in the card and no reading. Stamped at seed time so the popover's
// "resets in ..." countdown ticks down realistically while someone is looking
// at it.
export function demoSubscriptionUsage(
  engine: AgentBackendType,
): AgentInfo["subscriptionUsage"] {
  const row = demoAccountUsageRows().find(
    (r) => r.provider === engine && isOfficeAccountUsage(r),
  );
  if (!row) return null;
  const windows = row.windows
    .filter((w) => !w.modelFamily)
    .map((w) => ({
      ...w,
      durationMins: w.shortLabel === "5h" ? 5 * 60 : 7 * 24 * 60,
    }));
  const index = (tag: string) => windows.findIndex((w) => w.shortLabel === tag);
  const now = Date.now();
  return {
    plan: row.plan,
    windows,
    // The window closest to its limit, as the server picks it.
    primaryIndex: windows.reduce(
      (best, w, i) => (w.usedPercent > windows[best].usedPercent ? i : best),
      0,
    ),
    shownIndexes: [index("5h"), index("WK")],
    sampledAtMs: now,
    observedAtMs: now,
  };
}
