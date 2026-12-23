import type { AppWire } from "../shared/types.ts";

// Both demo bundles import this module: the office (ui/demo-server.ts) lists
// these apps, and the standalone app page shows each one's `page`. Keep it to
// type imports, so the app page bundle does not pull in office code.

// What an app page draws: each kind looks like a different real app.
export type DemoAppContent = { heading: string } & (
  | {
      // Labeled values, the fallback for a name with no fixture.
      kind: "tiles";
      tiles: [label: string, value: string][];
    }
  | {
      // One card per person or agent, each with labeled lines.
      kind: "cards";
      cards: { title: string; lines: [label: string, value: string][] }[];
    }
  | {
      // A table whose last column is a status.
      kind: "table";
      columns: string[];
      rows: string[][];
    }
  | {
      // Totals over a bar per category.
      kind: "bars";
      totals: [label: string, value: string][];
      bars: [label: string, value: number][];
      unit: string;
    }
  | {
      // A month grid. `firstWeekday` is the weekday of day 1 (0 = Monday).
      kind: "month";
      month: string;
      days: number;
      firstWeekday: number;
      today: number;
      events: [day: number, label: string][];
    }
);

export type DemoAppFixture = AppWire & { page: DemoAppContent };

// Agent-built apps. The demo has no systemd, so `state` is whatever the last
// verb set it to - enough to exercise the Apps tab's list, verbs and log view.
// Both seeds start healthy so the customer-facing demo opens on working apps.
//
// The creators are deliberately one of each: `standup-board` names an agent the
// demo office still has, so its row links to that conversation and the app
// belongs to that agent's room, while `cost-tracker` names one it does not and
// stays plain text with no room.
export const demoAppFixtures: readonly DemoAppFixture[] = [
  {
    name: "standup-board",
    hostLabel: "standup-board",
    hostGen: 1,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/home/maya/standup-board",
    description: "Morning standup notes, one card per agent.",
    dataDir: "/home/maya/.isomux/apps/data/standup-board",
    userId: "demo-user",
    username: "Maya",
    createdBy: "Dev PM",
    createdByAgentId: "demo-dev-pm",
    createdAt: Date.now() - 86_400_000,
    state: "running",
    restartCount: 0,
    url: "https://standup-board.office.example",
    page: {
      heading: "Standup board",
      kind: "cards",
      cards: [
        {
          title: "Dev Worker 1",
          lines: [
            ["Yesterday", "Found the missed-message bug"],
            ["Today", "Slack fix in review"],
            ["Blocked", "Waits on a slow-network test"],
          ],
        },
        {
          title: "Dev Worker 2",
          lines: [
            ["Yesterday", "Annual billing checkout"],
            ["Today", "Billing emails"],
            ["Blocked", "Nothing"],
          ],
        },
        {
          title: "QA Tester",
          lines: [
            ["Yesterday", "Tested 6 fixes"],
            ["Today", "Slack fix on a phone"],
            ["Blocked", "Nothing"],
          ],
        },
      ],
    },
  },
  {
    name: "cost-tracker",
    hostLabel: "cost-tracker",
    hostGen: 1,
    port: 21001,
    command: "bun run index.ts --watch",
    cwd: "/home/maya/cost-tracker",
    description: "Token spend per room, refreshed hourly.",
    dataDir: "/home/maya/.isomux/apps/data/cost-tracker",
    userId: "demo-user",
    username: "Maya",
    createdBy: "Ledger",
    createdAt: Date.now() - 3_600_000,
    state: "running",
    restartCount: 0,
    url: "https://cost-tracker.office.example",
    page: {
      heading: "Cost tracker",
      kind: "bars",
      totals: [
        ["This month", "$696"],
        ["Last month", "$391"],
      ],
      bars: [
        ["AntiFeed Dev", 214],
        ["AntiFeed Growth", 96],
        ["AntiFeed Security", 61],
        ["AntiFeed Support", 38],
        ["Research Swarm", 268],
        ["Personal", 12],
        ["Family", 5],
        ["Side Projects", 2],
      ],
      unit: "$",
    },
  },
  {
    name: "release-dashboard",
    hostLabel: "release-dashboard",
    hostGen: 1,
    port: 21002,
    command: "bun run serve.ts",
    cwd: "/home/maya/release-dashboard",
    description: "The 2.0 release: what is merged, in review and tested.",
    dataDir: "/home/maya/.isomux/apps/data/release-dashboard",
    userId: "demo-user",
    username: "Maya",
    createdBy: "Release",
    createdByAgentId: "demo-release",
    createdAt: Date.now() - 3 * 86_400_000,
    state: "running",
    restartCount: 0,
    url: "https://release-dashboard.office.example",
    page: {
      heading: "Release 2.0",
      kind: "table",
      columns: ["Change", "Owner", "Status"],
      rows: [
        ["Slack reconnect fix", "Dev Worker 1", "In review"],
        ["Annual billing", "Dev Worker 2", "Building"],
        ["Reset link expires after use", "Next free worker", "Ready"],
        ["Rules from repeated answers", "Dev Worker 1", "Merged"],
        ["Outlook integration", "Dev Worker 2", "Merged"],
        ["New feed layout", "Designer", "Merged"],
      ],
    },
  },
  {
    name: "campaign-tracker",
    hostLabel: "campaign-tracker",
    hostGen: 1,
    port: 21003,
    command: "bun run serve.ts",
    cwd: "/home/maya/campaign-tracker",
    description: "Signups per campaign, refreshed daily.",
    dataDir: "/home/maya/.isomux/apps/data/campaign-tracker",
    userId: "demo-user",
    username: "Maya",
    createdBy: "Analytics",
    createdByAgentId: "demo-analytics",
    createdAt: Date.now() - 6 * 86_400_000,
    state: "running",
    restartCount: 0,
    url: "https://campaign-tracker.office.example",
    public: true,
    sandboxed: true,
    page: {
      heading: "Campaigns",
      kind: "bars",
      totals: [
        ["Signups this week", "1,284"],
        ["Cost per signup", "$2.10"],
      ],
      bars: [
        ["Newsletter", 512],
        ["Search", 341],
        ["Social", 236],
        ["Ads", 195],
      ],
      unit: "",
    },
  },
  {
    name: "family-calendar",
    hostLabel: "family-calendar",
    hostGen: 1,
    port: 21004,
    command: "bun run serve.ts",
    cwd: "/home/maya/family-calendar",
    description: "Birthdays, visits and who drives whom.",
    dataDir: "/home/maya/.isomux/apps/data/family-calendar",
    userId: "demo-user",
    username: "Maya",
    createdBy: "Family Calendar",
    createdByAgentId: "demo-family-calendar",
    createdAt: Date.now() - 20 * 86_400_000,
    state: "running",
    restartCount: 0,
    url: "https://family-calendar.office.example",
    page: {
      heading: "Family calendar",
      kind: "month",
      month: "December 2026",
      days: 31,
      firstWeekday: 1,
      today: 8,
      events: [
        [5, "Dad: doctor, 10 AM"],
        [12, "Mom's birthday dinner, 7 PM"],
        [12, "Dad picks up Grandma"],
        [15, "Lena's chemistry exam"],
        [19, "Lena's school concert"],
        [24, "Everyone at Mom and Dad's"],
        [31, "New Year's Eve"],
      ],
    },
  },
];

export function demoAppMockContent(name: string): DemoAppContent {
  return (
    demoAppFixtures.find((app) => app.name === name)?.page ?? {
      heading: "Demo app",
      kind: "tiles",
      tiles: [
        ["Preview", "Demo app"],
        ["Workspace", "Sample content"],
        ["Status", "Ready"],
      ],
    }
  );
}
