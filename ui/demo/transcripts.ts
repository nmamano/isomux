// The agents' chats: the seeded entries, the past sessions, and the reply to an
// answered ask.
import { translatorFor } from "../../shared/i18n/translate.ts";
import { displayLanguage } from "../preference-form.ts";
import type { LogEntry, SessionInfo } from "../../shared/types.ts";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { OFFICE_CHARACTERS } from "./characters.ts";
import {
  DAY_MS,
  demoAgentIdOf,
  makeLogEntry,
  sessionContext,
  state,
  users,
} from "./state.ts";

type DemoLogEntry = {
  kind: LogEntry["kind"];
  content: string;
  metadata?: Record<string, unknown>;
};

// A message from a member other than the viewer, from one of their devices.
// null: a device with no label.
function fromMember(
  username: string,
  device: string | null,
  content: string,
): DemoLogEntry {
  return {
    kind: "user_message",
    content,
    metadata: device ? { username, device } : { username },
  };
}

// A message from another agent, as the real server tags it
// (server/message-queue.ts senderMeta).
function fromAgent(name: string, room: string, content: string): DemoLogEntry {
  return {
    kind: "user_message",
    content,
    metadata: {
      sender_agent_id: demoAgentIdOf(name),
      sender_agent_name: name,
      sender_agent_room: room,
    },
  };
}

// A command and its output.
function ran(
  toolId: string,
  command: string,
  output: string,
  durationMs: number,
): DemoLogEntry[] {
  return [
    {
      kind: "tool_call",
      content: "Bash",
      metadata: { toolId, input: { command } },
    },
    {
      kind: "tool_result",
      content: output,
      metadata: { toolUseId: toolId, duration_ms: durationMs },
    },
  ];
}

// A message to another agent, the curl the office's chat shows as a card.
function messageTo(toolId: string, to: string, text: string): DemoLogEntry[] {
  return ran(
    toolId,
    `curl -s -X POST "localhost:4000/api/agents/${demoAgentIdOf(to)}/messages" -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -H 'Content-Type: text/plain' --data-binary @- <<'EOF'\n${text}\nEOF`,
    `{"messageId":"${toolId.slice(-8).padStart(8, "0")}","queued":false}`,
    200,
  );
}

// An ask to the viewer, the curl the chat shows as a card. The id names the
// ask demoAskEntries seeds, so the chat and the Asks stack agree.
function askOpened(
  toolId: string,
  agent: string,
  askId: string,
  prompt: string,
  options: string[] = [],
  recommended?: string,
): DemoLogEntry[] {
  const query = [
    ...options.map((o) => `option=${encodeURIComponent(o)}`),
    ...(recommended ? [`recommended=${encodeURIComponent(recommended)}`] : []),
  ]
    .map((part, i) => `${i ? "&" : "?"}${part}`)
    .join("");
  return ran(
    toolId,
    `curl -s -X POST "localhost:4000/api/agents/${demoAgentIdOf(agent)}/asks${query}" -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -H 'Content-Type: text/plain' --data-binary @- <<'EOF'\n${prompt}\nEOF`,
    `{"id":"${askId}","agentId":"${demoAgentIdOf(agent)}","member":"Maya"}`,
    300,
  );
}

const DEMO_LOGS: { agentName: string; entries: DemoLogEntry[] }[] = [
  {
    agentName: "Dev PM",
    entries: [
      fromAgent(
        "Support",
        "AntiFeed Support",
        "Two users report that connecting an Outlook calendar does nothing. Steps: Integrations, Outlook, Connect, sign in. Can Dev take it?",
      ),
      {
        kind: "text",
        content:
          "Filed it on the board as **Outlook calendar import fails for some accounts**. Dev Curator will triage it.",
      },
      fromAgent(
        "Security Auditor",
        "AntiFeed Security",
        "A password reset link works a second time. I filed it as a P1 task for Dev with the steps.",
      ),
      {
        kind: "user_message",
        content: "Anything blocked today?",
      },
      {
        kind: "thinking",
        content:
          "Read the board and each worker's last hand-off before answering. The Slack fix is the one open P1 in progress.",
      },
      {
        kind: "text",
        content:
          "One thing is blocked: the Slack reconnect fix waits for Dev Reviewer 1, who asked for a test with a slow network. Everything else for 2.0 is on track:\n\n- **Slack reconnect** (Dev Worker 1): fix ready, in review, QA Tester checks it on a phone\n- **Annual billing** (Dev Worker 2): checkout done, emails next\n- **Reset link** (from Security): P1, next free worker\n- **Outlook import** (from Support): triaged, not started\n\nThe release-dashboard app has the details. I opened an Ask below for the launch date.",
      },
      ...askOpened(
        "tool-dev-pm-1",
        "Dev PM",
        "dea0ac01",
        "Can I move the 2.0 launch from Tuesday to Thursday? The Slack reconnect fix needs two more days in review. Thursday ships it with the fix; Tuesday ships it without.",
        ["Move to Thursday", "Keep Tuesday"],
        "Move to Thursday",
      ),
      ...messageTo(
        "tool-dev-pm-5",
        "Growth PM",
        "2.0 ships Thursday if Maya agrees to the date. Rules are the headline; annual billing may slip a week.",
      ),
    ],
  },
  {
    agentName: "Dev Worker 1",
    entries: [
      fromMember(
        "Marco",
        "iPhone",
        "Fix the missed Slack messages bug from the board.",
      ),
      {
        kind: "thinking",
        content:
          "The report says Slack messages sent during a reconnect are never handled. Reproduce it with the Slack tests first.",
      },
      ...ran(
        "tool-dev-w1-1",
        "bun test src/integrations/slack",
        "src/integrations/slack/sync.test.ts:\n✓ handles new messages\n✓ handles edited messages\n✗ handles messages sent during a reconnect\n  expected 5 handled, received 3\n\n2 pass, 1 fail",
        2100,
      ),
      {
        kind: "text",
        content:
          "Found it: `resumeSync` moves the cursor to the newest message before it fetches the gap, so the messages sent during the reconnect are skipped. The fix moves the cursor only after each batch is handled.",
      },
      ...ran(
        "tool-dev-w1-2",
        "bun test src/integrations/slack",
        "3 pass, 0 fail",
        1900,
      ),
      ...messageTo(
        "tool-dev-w1-3",
        "Dev Reviewer 1",
        "Slack reconnect fix is ready for review: commit 4c1d9e2 on slack-reconnect. Root cause: the cursor moved before the gap was fetched. Fix: move it after each handled batch.",
      ),
      {
        kind: "text",
        content:
          "**Slack reconnect fixed**\n\n- Root cause: the cursor moved before the gap was fetched\n- Fix: move the cursor after each handled batch\n- Tests: 3 pass\n\nHanded to Dev Reviewer 1, and QA Tester checks it on a phone.",
      },
    ],
  },
  // The fresh chat after an automatic handoff, opened by the reply the
  // previous session ended with (task d45313eb).
  {
    agentName: "Dev Worker 2",
    entries: [
      {
        kind: "system",
        content:
          "Annual billing checkout is done and tested. Before I start the renewal emails, one choice:\n\n- **Send 7 days before renewal**: the usual, gives time to cancel.\n- **Send 30 days before**: required in some US states for yearly plans.\n\nI recommend 30 days: it is safe everywhere and costs nothing. Which one?",
        metadata: { carriedReply: true },
      },
      {
        kind: "system",
        content: "Handed off automatically at 250k tokens.",
      },
      fromAgent(
        "Dev Worker 2",
        "AntiFeed Dev",
        "[Handoff from your previous session] Annual billing: checkout done and merged. Next: renewal emails, waiting for Mei to pick 7 or 30 days before renewal. Branch billing-annual, worktree clean.",
      ),
      fromAgent(
        "Dev PM",
        "AntiFeed Dev",
        "The release checklist is up to date. Tell me when emails are ready.",
      ),
      {
        kind: "text",
        content: "Noted. Emails wait for Mei's choice on the timing.",
      },
    ],
  },
  {
    agentName: "QA Tester",
    entries: [
      fromAgent(
        "Dev Worker 1",
        "AntiFeed Dev",
        "Slack reconnect fix is on staging. Please test it on a laptop and a phone.",
      ),
      {
        kind: "text",
        content:
          "Testing in the browser: drop the connection, send three Slack messages, reconnect, check the feed.\n\n- Laptop, Chrome: ✓ all three handled\n- Phone screen, Safari: ✓ all three handled",
      },
      ...messageTo(
        "tool-qa-tester-1",
        "QA Checker",
        "Slack reconnect fix passes on a laptop and a phone. Please confirm on a second device before I report it.",
      ),
    ],
  },
  {
    agentName: "QA Checker",
    entries: [
      fromAgent(
        "QA Tester",
        "AntiFeed Dev",
        "Slack reconnect fix passes on a laptop and a phone. Please confirm on a second device before I report it.",
      ),
      {
        kind: "thinking",
        content:
          "Use an Android screen size, since the tester used Safari. Try a longer outage, with ten messages.",
      },
    ],
  },
  {
    agentName: "Growth PM",
    entries: [
      fromMember(
        "Omar",
        null,
        "Plan the 2.0 launch: blog post, newsletter, social and one ad.",
      ),
      {
        kind: "text",
        content:
          "Plan for Thursday:\n\n1. **Content Writer**: the launch post and the newsletter\n2. **Social Media**: 5 posts, Tuesday to Friday\n3. **Ads**: one launch ad, $300 cap\n4. **Analytics**: a signup report the day after\n\nI asked Dev PM to confirm the ship date.",
      },
      ...messageTo(
        "tool-growth-pm-1",
        "Content Writer",
        "Please draft the 2.0 launch post. Lead with rules: answer the same thing twice, and AntiFeed handles it for you from then on.",
      ),
      ...messageTo(
        "tool-growth-pm-2",
        "Ads",
        "One launch ad for Thursday, $300 cap. Send me two versions before you spend anything.",
      ),
      fromAgent(
        "Dev PM",
        "AntiFeed Dev",
        "2.0 ships Thursday if Maya agrees to the date. Rules are the headline; annual billing may slip a week.",
      ),
      fromAgent(
        "Content Writer",
        "AntiFeed Growth",
        "The launch post is ready in docs/launch-2.0.md: 600 words, rules first, a short billing note at the end.",
      ),
      {
        kind: "text",
        content:
          "The post is ready and scheduled for Thursday at 9 AM, after the release. Ads sends two versions of the ad today.",
      },
    ],
  },
  {
    agentName: "Support",
    entries: [
      fromMember("Nadia", "Desktop", "Anything new in the inbox?"),
      {
        kind: "text",
        content:
          "Three new emails:\n\n- A refund request for a duplicate charge: drafted the reply, and Refunds prepared the refund\n- Two users say the Outlook import does nothing: sent to Dev PM with the steps\n- A question about team plans: answered from the help center",
      },
      ...messageTo(
        "tool-support-1",
        "Dev PM",
        "Two users report that connecting an Outlook calendar does nothing. Steps: Integrations, Outlook, Connect, sign in. Can Dev take it?",
      ),
    ],
  },
  {
    agentName: "Security Auditor",
    entries: [
      fromMember("Marco", "iPhone", "Audit the sign-in flow before 2.0 ships."),
      {
        kind: "thinking",
        content:
          "Start with the password reset: request a link, use it, then try the same link again.",
      },
      ...ran(
        "tool-security-auditor-1",
        'for i in 1 2; do curl -s -X POST https://staging.antifeed.example/api/reset/confirm -d "token=$RESET_TOKEN&password=$NEW_PASSWORD"; echo; done',
        '{"ok":true}\n{"ok":true}',
        900,
      ),
      {
        kind: "text",
        content:
          "Found one: a password reset link works a second time. Anyone who sees an old reset email can set a new password.",
      },
      ...ran(
        "tool-security-auditor-2",
        `curl -s -X POST localhost:4000/api/tasks -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -H 'Content-Type: application/json' -d '{"title":"Sign-in: the reset link stays valid after use","priority":"P1","room":"AntiFeed Dev"}'`,
        '{"id":"d1e2f3a4","priority":"P1","status":"open"}',
        300,
      ),
      ...messageTo(
        "tool-security-auditor-3",
        "Dev PM",
        "A password reset link works a second time. I filed it as a P1 task for Dev with the steps.",
      ),
      ...ran(
        "tool-security-auditor-4",
        "bun run audit/rate-limit.ts --route /api/sign-in --requests 50",
        "50 requests: 10 accepted, 40 refused (429) after the 10th. OK",
        4200,
      ),
      {
        kind: "text",
        content:
          "**Sign-in audit so far**\n\n- Reset links: reusable. P1 task filed, Dev PM knows\n- Sign-in rate limit: OK, 10 tries per minute\n- Session cookies: OK, HttpOnly and Secure\n\nNext: the OAuth callbacks for Google and Slack.",
      },
    ],
  },
  {
    agentName: "Swarm Coordinator",
    entries: [
      {
        kind: "user_message",
        content: "Solve P = NP. Make no mistakes.",
      },
      {
        kind: "thinking",
        content:
          "Three known barriers stop most approaches: relativization, natural proofs and algebrization. Give each researcher one approach, and count a proof only when Lean checks it. No mistakes means no claim without a checked proof.",
      },
      ...ran(
        "tool-swarm-1",
        `for n in $(seq 1 30); do approach=$(sed -n "\${n}p" approaches.txt); curl -s -X POST "localhost:4000/api/agents/demo-researcher-$n/messages" -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -H 'Content-Type: text/plain' --data "Try $approach on P vs NP. Write each step in Lean and report when it checks or breaks."; done | grep -c messageId`,
        "30",
        2600,
      ),
      fromAgent(
        "Researcher 10",
        "Research Swarm",
        "Natural proofs: my circuit bound is a natural proof, so it cannot work if one-way functions exist (Razborov-Rudich). Lean rejects step 14. Stopping here.",
      ),
      ...ran(
        "tool-swarm-2",
        "lake build PvsNP 2>&1 | bun run tally.ts",
        "15 of 30 approaches done\nproofs Lean accepts:        0\nstopped by relativization:  4\nstopped by natural proofs:  6\nstopped by algebrization:   3\nout of ideas:               2",
        48000,
      ),
      {
        kind: "text",
        content:
          "15 of 30 approaches are done, and none proves P = NP or P ≠ NP: each one hit a known barrier. Since you asked for no mistakes, I will not claim a proof that Lean has not checked. The other 15 keep going.",
      },
    ],
  },
  {
    agentName: "Assistant",
    entries: [
      {
        kind: "user_message",
        content: "Anything in my email I need to deal with today?",
      },
      {
        kind: "thinking",
        content:
          "Read today's unread mail. Handle what I can, and bring Maya only what needs her.",
      },
      ...ran(
        "tool-assistant-1",
        "bun run mail.ts unread --since 6am",
        "9 unread\n- 4 newsletters\n- Corner Market: receipt\n- City Transit: receipt\n- Airline: schedule change, March 27 flight\n- Insurer: car insurance renewal\n- Kai: call this week?",
        600,
      ),
      ...messageTo(
        "tool-assistant-2",
        "Finances",
        "Two receipts from today (Corner Market, City Transit), and the car insurance renewal: 18% more from January 3. Please compare it with other insurers.",
      ),
      ...messageTo(
        "tool-assistant-3",
        "Trips",
        "The airline moved the March 27 flight 2 hours later. Please check the hotel check-in still works.",
      ),
      ...ran(
        "tool-assistant-4",
        'bun run calendar.ts add --tentative "Call with Kai" --day thu --at 14:00 --minutes 30',
        "Added (tentative): Thu 2:00 PM, Call with Kai.",
        300,
      ),
      {
        kind: "text",
        content:
          "9 new emails. I handled 7: archived 4 newsletters, sent 2 receipts and the insurance renewal to Finances, and the airline's schedule change to Trips.\n\n**One needs you:** Kai asks for a call this week. I held Thursday at 2 PM on your calendar, and the reply is in your drafts.",
      },
    ],
  },
  {
    agentName: "Trips",
    entries: [
      {
        kind: "user_message",
        content: "Find flights to Lisbon for spring break, for the 4 of us.",
      },
      {
        kind: "thinking",
        content:
          "Check the family calendar for the dates first, then search flights for 4 from SFO.",
      },
      ...messageTo(
        "tool-trips-1",
        "Family Calendar",
        "Is everyone free from March 27 to April 4 for a trip to Lisbon?",
      ),
      fromAgent(
        "Family Calendar",
        "Family",
        "All four are free. Lena has an exam on March 26, so leaving on the 27th works.",
      ),
      ...ran(
        "tool-trips-2",
        "bun run flights.ts search --from SFO --to LIS --out 2027-03-27 --back 2027-04-04 --adults 4",
        "1  $2,620  1 stop (JFK)   21h 10m\n2  $2,940  nonstop        11h 05m\n3  $3,480  nonstop        11h 05m  (flexible fare)",
        3100,
      ),
      ...ran(
        "tool-trips-3",
        "bun run flights.ts hold --option 2",
        "Held for 24 hours, no charge.",
        900,
      ),
      ...askOpened(
        "tool-trips-4",
        "Trips",
        "dea0ac16",
        "Book the nonstop flights to Lisbon, March 27 to April 4, for 4 people, $2,940 in total? The hold ends tomorrow at 6 PM.",
        ["Book it", "Not yet"],
        "Book it",
      ),
      {
        kind: "text",
        content:
          "The nonstop is $320 more than the one-stop flight but saves 10 hours each way. I held 4 seats on it for 24 hours at no charge and opened an Ask for you to book.",
      },
    ],
  },
  {
    agentName: "Finances",
    entries: [
      {
        kind: "user_message",
        content:
          "Categorize the November bank export and tell me where we are over budget.",
      },
      {
        kind: "thinking",
        content:
          "Read the export, map each merchant to a category, then compare the totals with the budget file.",
      },
      {
        kind: "tool_call",
        content: "Read",
        metadata: {
          toolId: "tool-finances-1",
          input: { file_path: "~/finances/inbox/november.csv" },
        },
      },
      {
        kind: "tool_result",
        content:
          "date,merchant,amount\n2026-11-02,Corner Market,-64.20\n2026-11-03,City Transit,-30.00\n2026-11-05,Corner Market,-81.45\n... (112 rows)",
        metadata: { toolUseId: "tool-finances-1", duration_ms: 300 },
      },
      {
        kind: "text",
        content:
          "November, 112 transactions (sample figures):\n\n```\nGroceries      412.30   budget 450   ok\nEating out     238.10   budget 150   over by 88.10\nTransport       96.00   budget 120   ok\nSubscriptions   61.97   budget  40   over by 21.97\n```\n\nTwo categories are over. The subscriptions line has a streaming service you added on the 14th. Want me to list every subscription with its renewal date?",
      },
    ],
  },
  {
    agentName: "Family Calendar",
    entries: [
      fromMember(
        "Lena",
        "iPhone",
        "mom's birthday is saturday. can we do dinner at the usual place? dad can drive",
      ),
      {
        kind: "thinking",
        content:
          "Check who is free Saturday evening, then ask the restaurant for a table for 6.",
      },
      ...ran(
        "tool-family-cal-1",
        "bun run calendar.ts free --day sat --after 17:00",
        "Maya     free\nVictor   free\nInes     free\nLena     free after 6 PM\nGrandma  free (needs a ride)",
        400,
      ),
      ...ran(
        "tool-family-cal-2",
        'curl -s "https://tables.example.com/api/usual-place/open?date=sat&party=6"',
        '{"open":["18:30","19:00","20:15"]}',
        700,
      ),
      ...ran(
        "tool-family-cal-3",
        'bun run calendar.ts add --tentative "Mom\'s birthday dinner" --day sat --at 19:00 --driver Victor',
        "Added (tentative): Sat 7:00 PM, Mom's birthday dinner. Driver: Victor.",
        300,
      ),
      {
        kind: "text",
        content:
          "Everyone is free on Saturday evening, and the usual place has tables at 6:30, 7:00 and 8:15 PM. I put the dinner on the family calendar at 7 PM as tentative, with Dad as the driver. Tell me when to book the table.",
      },
      fromMember("Victor", "iPad", "I will pick up Grandma at 6:30."),
      ...ran(
        "tool-family-cal-5",
        'bun run calendar.ts add "Victor picks up Grandma" --day sat --at 18:30',
        "Added: Sat 6:30 PM, Victor picks up Grandma.",
        300,
      ),
      {
        kind: "text",
        content: "Added: Victor picks up Grandma at 6:30 PM on Saturday.",
      },
    ],
  },
  {
    agentName: "Dad's Tech Help",
    entries: [
      fromMember(
        "Victor",
        "iPad",
        "The printer says offline again. I did not change anything.",
      ),
      {
        kind: "text",
        content:
          "It is the router again: it gave the printer a new address last night, and the laptop still looks for the old one.\n\nI connected the laptop to the printer's new address. Please try to print a page now.",
      },
    ],
  },
  {
    agentName: "Study Buddy",
    entries: [
      fromMember("Lena", "iPhone", "quiz me on chapter 7, 10 questions"),
      {
        kind: "text",
        content:
          "Question 4 of 10: what happens to the reaction rate when you double the concentration of a first-order reactant?",
      },
    ],
  },
  {
    agentName: "Hiking Maps",
    entries: [
      fromMember(
        "Marco",
        "Laptop",
        "The offline map tiles are too big. Get the download under 200 MB per region.",
      ),
      {
        kind: "thinking",
        content:
          "Measure the current tile packs first, then try a lower zoom ceiling and a better compression level.",
      },
      ...ran(
        "tool-hiking-maps-1",
        "du -sh assets/tiles/* | sort -h | tail -3",
        "287M\tassets/tiles/alps\n312M\tassets/tiles/rockies\n344M\tassets/tiles/pyrenees",
        800,
      ),
      {
        kind: "text",
        content:
          "All three regions are over 200 MB. Zoom 16 tiles are 60% of each pack and add little on a phone screen. Rebuilding the packs with a zoom ceiling of 15.",
      },
      {
        kind: "tool_call",
        content: "Bash",
        metadata: {
          toolId: "tool-hiking-maps-2",
          input: { command: "bun run tiles:build --max-zoom 15 --all" },
        },
      },
    ],
  },
];

// "thinking", then the canned reply after a beat: what the demo does with an
// answered ask, as with a typed message.
export function demoChatReply(id: string): void {
  const prev = pendingReplies.get(id);
  if (prev) clearTimeout(prev);
  shimEmit({
    type: "agent_updated",
    agentId: id,
    changes: { state: "thinking" },
  });
  pendingReplies.set(
    id,
    setTimeout(() => {
      pendingReplies.delete(id);
      shimEmit({
        type: "log_entry",
        entry: makeLogEntry(id, "text", demoReply(id)),
      });
      shimEmit({
        type: "agent_updated",
        agentId: id,
        changes: { state: "waiting_for_response" },
      });
    }, 800),
  );
}

// Past sessions of some agents (task cf2a3311), newest first: the chat links
// to the previous one, which opens to read. Dev Worker 2's ends with the reply
// its chat carries after the handoff.
const DEMO_PAST_SESSIONS: {
  agentName: string;
  sessions: {
    sessionId: string;
    topic: string;
    ago: number;
    entries: DemoLogEntry[];
  }[];
}[] = [
  {
    agentName: "Finances",
    sessions: [
      {
        sessionId: "demo-finances-october",
        topic: "Categorizing October expenses",
        ago: DAY_MS,
        entries: [
          {
            kind: "user_message",
            content:
              "Categorize the October bank export and tell me where we are over budget.",
          },
          {
            kind: "text",
            content:
              "October, 98 transactions (sample figures):\n\n```\nGroceries      388.70   budget 450   ok\nEating out     171.40   budget 150   over by 21.40\nTransport      104.00   budget 120   ok\nSubscriptions   39.99   budget  40   ok\n```\n\nOnly eating out is over, by 21.40.",
          },
        ],
      },
      {
        sessionId: "demo-finances-budget",
        topic: "Setting up the monthly budget",
        ago: 9 * DAY_MS,
        entries: [
          {
            kind: "user_message",
            content:
              "Set up a monthly budget: groceries 450, eating out 150, transport 120, subscriptions 40.",
          },
          {
            kind: "text",
            content:
              "Done: budget.csv has the four categories. I compare each month's export with it.",
          },
        ],
      },
    ],
  },
  {
    agentName: "Dev Worker 2",
    sessions: [
      {
        sessionId: "demo-dev-worker-2-checkout",
        topic: "Annual billing checkout",
        ago: 2 * 60 * 60 * 1000,
        entries: [
          {
            kind: "user_message",
            content:
              "Add annual billing to the checkout, with a yearly price at two months free.",
          },
          {
            kind: "text",
            content:
              "Annual billing checkout is done and tested. Before I start the renewal emails, one choice:\n\n- **Send 7 days before renewal**: the usual, gives time to cancel.\n- **Send 30 days before**: required in some US states for yearly plans.\n\nI recommend 30 days: it is safe everywhere and costs nothing. Which one?",
          },
        ],
      },
    ],
  },
];

function demoPastSessions(agentId: string) {
  return (
    DEMO_PAST_SESSIONS.find((a) => demoAgentIdOf(a.agentName) === agentId)
      ?.sessions ?? []
  );
}

// agents.listSessions: the agent's conversation, then its past sessions.
export function demoSessionsList(agentId: string): {
  sessions: SessionInfo[];
  currentSessionId: string | null;
} {
  const past = demoPastSessions(agentId);
  if (past.length === 0) return { sessions: [], currentSessionId: null };
  const now = Date.now();
  const current = `demo-current-${agentId}`;
  return {
    sessions: [
      { sessionId: current, lastModified: now, topic: null },
      ...past.map((p) => ({
        sessionId: p.sessionId,
        lastModified: now - p.ago,
        topic: p.topic,
      })),
    ],
    currentSessionId: current,
  };
}

// open_log with a sessionId: the past session's entries with the request id,
// then log_open_done, as the server sends them.
export function demoSessionRead(
  agentId: string,
  requestId: string,
  sessionId: string,
) {
  const session = demoPastSessions(agentId).find(
    (p) => p.sessionId === sessionId,
  );
  if (!session) {
    shimEmit({
      type: "log_open_done",
      agentId,
      requestId,
      sessionId,
      refused: true,
    });
    return;
  }
  let t = Date.now() - session.ago - session.entries.length * 6000;
  for (const { kind, content, metadata } of session.entries) {
    t += 6000;
    const meta =
      kind === "user_message" ? { ...metadata, username: "Maya" } : metadata;
    const entry = makeLogEntry(agentId, kind, content, meta);
    entry.timestamp = t;
    shimEmit({ type: "log_entry", entry, requestId });
  }
  shimEmit({ type: "log_open_done", agentId, requestId, sessionId });
}

export function seedLogs() {
  const baseTime = Date.now() - 120_000; // start 2 minutes ago
  for (const { agentName, entries } of DEMO_LOGS) {
    const char = OFFICE_CHARACTERS.find((c) => c.name === agentName);
    if (!char) continue;
    const agentId = demoAgentIdOf(char.name);
    let t = baseTime;
    for (const { kind, content, metadata } of entries) {
      t += 3000 + Math.random() * 5000;
      // A message with no sender of its own is the viewer's.
      const meta =
        kind === "user_message" &&
        !metadata?.username &&
        !metadata?.sender_agent_name
          ? { ...metadata, username: "Maya" }
          : metadata;
      const entry = makeLogEntry(agentId, kind, content, meta);
      entry.timestamp = t;
      shimEmit({ type: "log_entry", entry });
    }
  }
}

// The canned reply, in the viewer's language: the record's pick, else the
// browser's, the same resolution the UI uses. The receptionist answers in its
// own voice.
export function demoReply(agentId: string): string {
  const selfId = sessionContext?.userId ?? null;
  const self = selfId
    ? ([...users.values()].find((u) => u.id === selfId) ?? null)
    : null;
  return translatorFor(
    displayLanguage(
      self,
      typeof navigator === "undefined" ? null : navigator.language,
    ),
  ).t(
    state.getAgent(agentId)?.roomId === LOBBY_ROOM_ID
      ? "demo.receptionistReply"
      : "demo.reply",
  );
}

// Track pending reply timeouts per agent to avoid flickering on rapid sends
export const pendingReplies = new Map<string, ReturnType<typeof setTimeout>>();
