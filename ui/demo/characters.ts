// The demo office's agents, and what each engine gives one.
import { deskOfBackSeat, firstFreeBackSeat } from "../../shared/desks.ts";
import type {
  AgentBackendType,
  AgentCapabilities,
  AgentInfo,
} from "../../shared/types.ts";
import {
  DEFAULT_AGENT_CAPABILITIES,
  NEW_AGENT_PERMISSION_MODE,
  OPENCODE_DEFAULT_MODEL,
} from "../../shared/types.ts";

// Per-backend defaults for demo agents. A real server takes capabilities from
// the Backend implementation and the permission mode from that backend's own
// list; the demo has no backend process, so it mirrors those tables here.
// One table, so a seeded agent and one spawned from the dialog agree.
export const DEMO_BACKEND_DEFAULTS: Record<
  AgentBackendType,
  {
    permissionMode: AgentInfo["permissionMode"];
    capabilities: AgentCapabilities;
    codexSandbox?: AgentInfo["codexSandbox"];
  }
> = {
  claude: {
    permissionMode: NEW_AGENT_PERMISSION_MODE.claude,
    capabilities: DEFAULT_AGENT_CAPABILITIES,
  },
  codex: {
    permissionMode: "on-request",
    capabilities: {
      fork: false,
      hooks: false,
      skills: true,
      canUseTool: true,
      topicGen: true,
      edit: true,
      mcp: true,
      autoHandoff: true,
      limitResume: true,
    },
    codexSandbox: "danger-full-access",
  },
  opencode: {
    permissionMode: "bypassPermissions",
    capabilities: {
      fork: true,
      hooks: false,
      skills: true,
      canUseTool: true,
      topicGen: true,
      edit: true,
      mcp: false,
      autoHandoff: true,
      limitResume: false,
    },
  },
};

// A human agent's outfit, in the field order the office draws it.
function look(
  color: string,
  hair: string,
  hairStyle: AgentInfo["outfit"]["hairStyle"],
  skin: string,
  beard: AgentInfo["outfit"]["beard"],
  accessory: AgentInfo["outfit"]["accessory"],
  hat: AgentInfo["outfit"]["hat"] = "none",
): AgentInfo["outfit"] {
  return { hat, color, hair, hairStyle, skin, beard, accessory };
}

export const OFFICE_CHARACTERS: {
  name: string;
  desk: number;
  room: number;
  cwd: string;
  outfit: AgentInfo["outfit"];
  topic: string | null;
  state: AgentInfo["state"];
  customInstructions: string;
  agentType: AgentBackendType;
  // A Claude family for Claude agents, a Codex model id for Codex, and a
  // provider/model id for OpenCode - the same shapes the real server stores.
  modelFamily: string;
  // The member who manages the agent, by name (DEMO_USERS_SEED).
  manager: string;
}[] = [
  // One company, AntiFeed (an AI service that takes in every integration,
  // handles what it can and brings its users only what needs them), with a
  // room per department, then Maya's life outside work. Each department has
  // a human lead; the agents hold the jobs people used to hold.
  // Dev: a PM, a curator for the board, workers, a release agent that merges
  // approved work, QA and design; the reviewers sit in the back room.
  {
    name: "Dev PM",
    desk: 0,
    room: 0,
    cwd: "~/antifeed",
    outfit: look("#4A90D9", "#3a2a1a", "short", "#FDEBD0", "none", "glasses"),
    topic: "Planning the 2.0 release",
    state: "waiting_for_response",
    customInstructions:
      "You run AntiFeed's development. Keep the board current, hand each ready task to a free worker, and ask Maya only for decisions she must make.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Maya",
  },
  {
    name: "Dev Curator",
    desk: 1,
    room: 0,
    cwd: "~/antifeed",
    outfit: look("#8E7CC3", "#C4A265", "bun", "#FFD5B8", "none", "earrings"),
    topic: "Triaging 3 new bug reports",
    state: "waiting_for_response",
    customInstructions:
      "Triage each new board task: propose a priority and whether it is ready to build, needs a design, or waits. Merge duplicates.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  {
    name: "Dev Worker 1",
    desk: 2,
    room: 0,
    cwd: "~/antifeed-worktrees/slack-reconnect",
    outfit: look("#45B7D1", "#1a1a2e", "curly", "#C68642", "stubble", null),
    topic: "Fixing missed Slack messages",
    state: "tool_executing",
    customInstructions:
      "Work one board task at a time in its own worktree. Run the tests before you hand off to your reviewer.",
    agentType: "codex",
    modelFamily: "gpt-6.2-sol",
    manager: "Marco",
  },
  {
    name: "Dev Worker 2",
    desk: 3,
    room: 0,
    cwd: "~/antifeed-worktrees/annual-billing",
    outfit: look("#E85D75", "#8B4513", "long", "#FDEBD0", "none", null),
    topic: "Adding annual billing",
    state: "thinking",
    customInstructions:
      "Work one board task at a time in its own worktree. Run the tests before you hand off to your reviewer.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Mei",
  },
  {
    name: "Release",
    desk: 4,
    room: 0,
    cwd: "~/antifeed",
    outfit: look("#50B86C", "#222", "bald", "#5C3A28", "full", "glasses"),
    topic: null,
    state: "idle",
    customInstructions:
      "You are the only agent that merges to main. Merge approved branches one at a time, run CI, and deploy only what Maya signed off.",
    agentType: "codex",
    modelFamily: "gpt-6-luna",
    manager: "Maya",
  },
  {
    name: "QA Tester",
    desk: 6,
    room: 0,
    cwd: "~/antifeed-qa",
    outfit: look(
      "#FF8C42",
      "#C4A265",
      "ponytail",
      "#FFD5B8",
      "none",
      "headphones",
    ),
    topic: "Testing the Slack fix on a phone",
    state: "tool_executing",
    customInstructions:
      "Test each fix in a real browser, on a laptop and on a phone screen. Send it back to its worker with the steps when it fails.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Kai",
  },
  {
    name: "Designer",
    desk: 7,
    room: 0,
    cwd: "~/antifeed/web",
    outfit: look("#FF6B9D", "#5C4033", "short", "#E8B48A", "mustache", null),
    topic: null,
    state: "idle",
    customInstructions:
      "You design AntiFeed's screens. Show every change as a screenshot before you commit it.",
    agentType: "opencode",
    modelFamily: "opencode/kimi-k3",
    manager: "Omar",
  },
  // The back room (task 5b503e32), so a visitor sees the trap door on the
  // first room's floor: the reviewers check each worker's hand-off, and the
  // QA Checker checks each QA Tester result.
  {
    name: "Dev Reviewer 1",
    desk: deskOfBackSeat({ table: 0, stool: 0 }),
    room: 0,
    cwd: "~/antifeed-worktrees/slack-reconnect",
    outfit: look("#8A9A5B", "#3B2A20", "short", "#FDEBD0", "none", "glasses"),
    topic: "Reviewing the Slack reconnect fix",
    state: "thinking",
    customInstructions:
      "Review your worker's commit, write the tests for the agreed behavior, and approve a commit hash only when they pass.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Marco",
  },
  {
    name: "Dev Reviewer 2",
    desk: deskOfBackSeat({ table: 0, stool: 1 }),
    room: 0,
    cwd: "~/antifeed-worktrees/annual-billing",
    outfit: look("#D4A843", "#1a1a2e", "bun", "#C68642", "none", null),
    topic: null,
    state: "idle",
    customInstructions:
      "Review your worker's commit, write the tests for the agreed behavior, and approve a commit hash only when they pass.",
    agentType: "claude",
    modelFamily: "haiku",
    manager: "Mei",
  },
  {
    name: "QA Checker",
    desk: deskOfBackSeat({ table: 0, stool: 2 }),
    room: 0,
    cwd: "~/antifeed-qa",
    outfit: look("#45B7D1", "#8B4513", "curly", "#E8B48A", "none", null),
    topic: "Checking the Slack fix on a laptop",
    state: "tool_executing",
    customInstructions:
      "Check each QA Tester result yourself before it counts. Confirm on a second device.",
    agentType: "codex",
    modelFamily: "gpt-6-luna",
    manager: "Kai",
  },
  // Growth: Omar leads it.
  {
    name: "Growth PM",
    desk: 0,
    room: 1,
    cwd: "~/growth",
    outfit: look("#2E8B57", "#8B4513", "short", "#FFD5B8", "stubble", null),
    topic: "Planning the 2.0 launch campaign",
    state: "waiting_for_response",
    customInstructions:
      "Plan each campaign, split it into tasks for the growth agents, and report signups every Monday.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Omar",
  },
  {
    name: "Content Writer",
    desk: 1,
    room: 1,
    cwd: "~/growth/blog",
    outfit: look("#C97B4A", "#3a2a1a", "long", "#E8B48A", "none", "earrings"),
    topic: "Drafting the 2.0 launch post",
    state: "thinking",
    customInstructions:
      "Write blog posts and newsletters in AntiFeed's voice. Every draft goes to Omar before it is published.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Omar",
  },
  {
    name: "SEO",
    desk: 2,
    room: 1,
    cwd: "~/antifeed/web",
    outfit: look("#45B7D1", "#222", "short", "#5C3A28", "none", "glasses"),
    topic: "Fixing titles on 40 integration pages",
    state: "tool_executing",
    customInstructions:
      "Find the pages that lose search traffic and fix their titles, descriptions and links.",
    agentType: "codex",
    modelFamily: "gpt-6.2-sol",
    manager: "Sofia",
  },
  {
    name: "Social Media",
    desk: 3,
    room: 1,
    cwd: "~/growth/social",
    outfit: look("#FF6B9D", "#C4A265", "pigtails", "#FDEBD0", "none", null),
    topic: "Scheduling this week's posts",
    state: "tool_executing",
    customInstructions:
      "Schedule posts from the content calendar. Never reply to a user in public without Omar's approval.",
    agentType: "opencode",
    modelFamily: OPENCODE_DEFAULT_MODEL,
    manager: "Sofia",
  },
  {
    name: "Ads",
    desk: 4,
    room: 1,
    cwd: "~/growth/ads",
    outfit: look("#D4A843", "#5C4033", "short", "#C68642", "goatee", null),
    topic: null,
    state: "idle",
    customInstructions:
      "Run the ad campaigns inside the monthly budget. Pause any ad that costs more than $4 per signup.",
    agentType: "claude",
    modelFamily: "haiku",
    manager: "Maya",
  },
  {
    name: "Analytics",
    desk: 5,
    room: 1,
    cwd: "~/growth/analytics",
    outfit: look("#4A90D9", "#1a1a2e", "bun", "#FFD5B8", "none", "glasses"),
    topic: "Building the signup funnel report",
    state: "thinking",
    customInstructions:
      "Answer questions about signups, churn and revenue with numbers from the warehouse. Show the query with each answer.",
    agentType: "codex",
    modelFamily: "gpt-6-luna",
    manager: "Omar",
  },
  // Security: Marco leads it.
  {
    name: "Security Auditor",
    desk: 0,
    room: 2,
    cwd: "~/antifeed",
    outfit: look("#222", "#3B2A20", "short", "#FDEBD0", "full", "glasses"),
    topic: "Auditing the sign-in flow",
    state: "thinking",
    customInstructions:
      "Audit one area of AntiFeed at a time. File each finding as a board task for Dev, with the steps to reproduce it.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Marco",
  },
  {
    name: "Dependency Watch",
    desk: 1,
    room: 2,
    cwd: "~/antifeed",
    outfit: look("#8A9A5B", "#8B4513", "curly", "#E8B48A", "none", null),
    topic: "Updating 3 packages with advisories",
    state: "tool_executing",
    customInstructions:
      "Read the security advisories every morning. Update each affected package in its own branch and hand it to Dev.",
    agentType: "codex",
    modelFamily: "gpt-6.2-sol",
    manager: "Marco",
  },
  {
    name: "Pen Tester",
    desk: 2,
    room: 2,
    cwd: "~/pentest",
    outfit: look("#1a1a2e", "#222", "bald", "#C68642", "goatee", "headphones"),
    topic: null,
    state: "idle",
    customInstructions:
      "Attack the staging copy of AntiFeed only, never production. Report what you got into and how.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Ravi",
  },
  {
    name: "Access Review",
    desk: 3,
    room: 2,
    cwd: "~/access",
    outfit: look("#8E7CC3", "#5C4033", "long", "#FFD5B8", "none", null),
    topic: "Quarterly access review",
    state: "waiting_for_response",
    customInstructions:
      "Each quarter, list who can reach each system and ask Maya about every account that nobody used for 90 days.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  {
    name: "Lean Expert",
    desk: 4,
    room: 2,
    cwd: "~/antifeed-proofs",
    outfit: look("#4A90D9", "#5C4033", "curly", "#C68642", "none", "glasses"),
    topic: "Proving the permission rules in Lean",
    state: "thinking",
    customInstructions:
      "Model AntiFeed's sign-in and permission rules in Lean, and prove that they hold for every input. When a proof fails, file the counterexample as a board task for Dev.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Ravi",
  },
  // Support: Nadia leads it.
  {
    name: "Support",
    desk: 0,
    room: 3,
    cwd: "~/support",
    outfit: look("#FF8C42", "#C4A265", "curly", "#FFD5B8", "none", "earrings"),
    topic: "Answering a refund request",
    state: "waiting_for_response",
    customInstructions:
      "Answer AntiFeed users' emails. Draft each reply for Nadia to approve, and send every bug a user reports to Dev PM.",
    agentType: "opencode",
    modelFamily: OPENCODE_DEFAULT_MODEL,
    manager: "Nadia",
  },
  {
    name: "Refunds",
    desk: 1,
    room: 3,
    cwd: "~/support/refunds",
    outfit: look("#50B86C", "#3a2a1a", "short", "#5C3A28", "none", "tie"),
    topic: null,
    state: "idle",
    customInstructions:
      "Check each refund request against the refund policy and prepare it in the billing system. Nadia approves every refund.",
    agentType: "claude",
    modelFamily: "haiku",
    manager: "Jonas",
  },
  {
    name: "Community",
    desk: 2,
    room: 3,
    cwd: "~/support/community",
    outfit: look("#45B7D1", "#C4A265", "ponytail", "#E8B48A", "none", null),
    topic: "Answering Discord questions",
    state: "tool_executing",
    customInstructions:
      "Answer questions in the Discord server. Send bug reports to Support and feature requests to the Growth PM.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Nadia",
  },
  {
    name: "Help Center",
    desk: 3,
    room: 3,
    cwd: "~/support/help-center",
    outfit: look("#D4A843", "#222", "short", "#FDEBD0", "stubble", "glasses"),
    topic: "Updating 5 help articles for 2.0",
    state: "thinking",
    customInstructions:
      "Keep the help articles true to the current app. Update each article that a release changes.",
    agentType: "codex",
    modelFamily: "gpt-6.2-sol",
    manager: "Nadia",
  },
  // Personal: Maya's assistants for her own life.
  {
    name: "Assistant",
    desk: 0,
    room: 5,
    cwd: "~/assistant",
    outfit: look("#C97B4A", "#3a2a1a", "long", "#E8B48A", "none", null),
    topic: "Sorting this morning's email",
    state: "waiting_for_response",
    customInstructions:
      "You are Maya's general assistant: email, calendar and errands. Draft, never send, anything that goes out under her name.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  {
    name: "Finances",
    desk: 1,
    room: 5,
    cwd: "~/finances",
    outfit: look("#50B86C", "#5C4033", "short", "#FDEBD0", "none", "glasses"),
    topic: "Categorizing November expenses",
    state: "idle",
    customInstructions:
      "You keep Maya's budget, taxes and investments. Categorize each bank export, flag anything over budget, and never move money.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Maya",
  },
  {
    name: "Personal Site",
    desk: 2,
    room: 5,
    cwd: "~/maya-site",
    outfit: look("#4A90D9", "#8B4513", "bun", "#FFD5B8", "none", null),
    topic: "Publishing a blog post",
    state: "tool_executing",
    customInstructions:
      "Build and update Maya's personal site and blog. Show each page as a screenshot before you publish it.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  {
    name: "Relationship Advisor",
    desk: 3,
    room: 5,
    cwd: "~/relationships",
    outfit: look("#FF6B9D", "#C4A265", "curly", "#FFD5B8", "none", "earrings"),
    topic: null,
    state: "idle",
    customInstructions:
      "Help Maya think through her relationships and plans with friends. Keep track of birthdays, and draft messages for her to send herself.",
    agentType: "claude",
    modelFamily: "haiku",
    manager: "Maya",
  },
  {
    name: "Home Assistant",
    desk: 4,
    room: 5,
    cwd: "~/home",
    outfit: look("#8A9A5B", "#222", "short", "#C68642", "none", null, "cap"),
    topic: "Setting the winter heating schedule",
    state: "tool_executing",
    customInstructions:
      "Run the smart-home devices: heating, lights and the robot vacuum. Ask before you change anything that costs money.",
    agentType: "codex",
    modelFamily: "gpt-6.2-sol",
    manager: "Maya",
  },
  {
    name: "Health Navigator",
    desk: 5,
    room: 5,
    cwd: "~/health",
    outfit: look(
      "#45B7D1",
      "#3B2A20",
      "ponytail",
      "#E8B48A",
      "none",
      "glasses",
    ),
    topic: null,
    state: "idle",
    customInstructions:
      "Keep Maya's appointments, test results and insurance claims in order. Explain results in plain words; never give a diagnosis.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  {
    name: "Trips",
    desk: 6,
    room: 5,
    cwd: "~/trips",
    outfit: look("#D4A843", "#1a1a2e", "short", "#C68642", "none", null),
    topic: "Comparing flights for a spring trip",
    state: "thinking",
    customInstructions:
      "Plan trips: compare flights and stays, and keep one itinerary file per trip. Never book or pay.",
    agentType: "codex",
    modelFamily: "gpt-6-luna",
    manager: "Maya",
  },
  // Family: Maya's dad, mom and sister each have their own agent.
  {
    name: "Family Calendar",
    desk: 0,
    room: 6,
    cwd: "~/family/calendar",
    outfit: look("#E85D75", "#5C4033", "bun", "#FDEBD0", "none", null),
    topic: "Planning Mom's birthday dinner",
    state: "waiting_for_response",
    customInstructions:
      "Keep the family calendar: birthdays, visits and who drives whom. Ask before you change a plan someone else made.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  {
    name: "Dad's Tech Help",
    desk: 1,
    room: 6,
    cwd: "~/family/dad",
    outfit: look("#4A90D9", "#bbb", "short", "#FFD5B8", "mustache", "glasses"),
    topic: "Fixing the printer on Dad's laptop",
    state: "tool_executing",
    customInstructions:
      "Help Victor with his computer, phone and printer. Explain each step in plain words and never install anything without asking him.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Victor",
  },
  {
    name: "Mom's Recipes",
    desk: 2,
    room: 6,
    cwd: "~/family/recipes",
    outfit: look(
      "#C97B4A",
      "#999",
      "bun",
      "#E8B48A",
      "none",
      "earrings",
      "bow",
    ),
    topic: "Typing up Grandma's recipe cards",
    state: "thinking",
    customInstructions:
      "Turn Ines's recipe cards and photos into the family cookbook. Keep her words; fix only the measurements.",
    agentType: "opencode",
    modelFamily: OPENCODE_DEFAULT_MODEL,
    manager: "Ines",
  },
  {
    name: "Study Buddy",
    desk: 3,
    room: 6,
    cwd: "~/family/lena-study",
    outfit: look(
      "#8E7CC3",
      "#3a2a1a",
      "pigtails",
      "#FDEBD0",
      "none",
      "headphones",
    ),
    topic: "Quizzing Lena for the chemistry exam",
    state: "waiting_for_response",
    customInstructions:
      "Help Lena study: quiz her, explain what she gets wrong, and never write her homework for her.",
    agentType: "claude",
    modelFamily: "haiku",
    manager: "Lena",
  },
  {
    name: "Photo Album",
    desk: 4,
    room: 6,
    cwd: "~/family/photos",
    outfit: look("#50B86C", "#8B4513", "curly", "#C68642", "none", null),
    topic: null,
    state: "idle",
    customInstructions:
      "Sort the family photos into albums by event and year, and remove duplicates.",
    agentType: "codex",
    modelFamily: "gpt-6-luna",
    manager: "Maya",
  },
  // Side Projects: things Maya builds for fun, one agent each.
  {
    name: "Hiking Maps",
    desk: 0,
    room: 7,
    cwd: "~/hiking-maps",
    outfit: look("#2E8B57", "#C4A265", "bun", "#FDEBD0", "none", "glasses"),
    topic: "Shrinking the offline map tiles",
    state: "tool_executing",
    customInstructions:
      "Build a hiking app with offline trail maps, with Marco. Test on both the Android and the iOS simulator before you hand off.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Marco",
  },
  {
    name: "Bird ID",
    desk: 1,
    room: 7,
    cwd: "~/bird-id",
    outfit: look("#FF8C42", "#222", "curly", "#5C3A28", "none", null),
    topic: "Training the bird-call classifier",
    state: "thinking",
    customInstructions:
      "Build an app that names a bird from its call, with Diego. Keep the model small enough to run on a phone.",
    agentType: "codex",
    modelFamily: "gpt-6.2-sol",
    manager: "Diego",
  },
  {
    name: "Novel Planner",
    desk: 2,
    room: 7,
    cwd: "~/novel-planner",
    outfit: look("#8E7CC3", "#5C4033", "long", "#FFD5B8", "none", null),
    topic: null,
    state: "idle",
    customInstructions:
      "Build a planner for novel writers: chapters, characters and timelines.",
    agentType: "opencode",
    modelFamily: "opencode/kimi-k3",
    manager: "Maya",
  },
  {
    name: "Chess Puzzles",
    desk: 3,
    room: 7,
    cwd: "~/chess-puzzles",
    outfit: look(
      "#4A90D9",
      "#1a1a2e",
      "short",
      "#E8B48A",
      "stubble",
      "headphones",
    ),
    topic: "Generating 50 endgame puzzles",
    state: "tool_executing",
    customInstructions:
      "Build a daily chess puzzle site. Check every puzzle with the engine: one solution only.",
    agentType: "claude",
    modelFamily: "sonnet",
    manager: "Maya",
  },
  // Research Swarm: Maya's own joke of a project. The Swarm Coordinator gives
  // each of 30 researchers in the back room one approach to P vs NP.
  {
    name: "Swarm Coordinator",
    desk: 0,
    room: 4,
    cwd: "~/p-vs-np",
    outfit: look("#D4A843", "#3B2A20", "short", "#C68642", "none", "glasses"),
    topic: "Solving P vs NP with 30 researchers",
    state: "thinking",
    customInstructions:
      "Give each researcher one approach to P vs NP. A proof counts only when Lean checks it.",
    agentType: "claude",
    modelFamily: "opus",
    manager: "Maya",
  },
  ...demoResearchers(),
];

// The Research Swarm's back room: one researcher per approach, seated in the
// order the real server gives free back seats.
function demoResearchers(): typeof OFFICE_CHARACTERS {
  const approaches = [
    "diagonalization",
    "circuit lower bounds",
    "monotone circuits",
    "algebraic circuits",
    "geometric complexity theory",
    "proof complexity",
    "resolution lower bounds",
    "communication complexity",
    "descriptive complexity",
    "natural proofs",
    "relativization",
    "algebrization",
    "SAT solver runtimes",
    "3-SAT reductions",
    "random 3-SAT",
    "graph isomorphism",
    "integer factoring",
    "Kolmogorov complexity",
    "meta-complexity",
    "hardness magnification",
    "interactive proofs",
    "the PCP theorem",
    "Unique Games",
    "fine-grained complexity",
    "parity games",
    "tensor rank",
    "matrix multiplication",
    "quantum algorithms",
    "average-case hardness",
    "one-way functions",
  ];
  const colors = [
    "#4A90D9",
    "#E85D75",
    "#50B86C",
    "#FF8C42",
    "#8E7CC3",
    "#45B7D1",
    "#D4A843",
    "#FF6B9D",
    "#8A9A5B",
  ];
  const hairs = ["#3a2a1a", "#C4A265", "#1a1a2e", "#8B4513", "#222", "#5C4033"];
  const styles = ["short", "bun", "curly", "long", "ponytail", "bald"] as const;
  const skins = ["#FDEBD0", "#FFD5B8", "#C68642", "#E8B48A", "#5C3A28"];
  const beards = [
    "none",
    "stubble",
    "none",
    "full",
    "none",
    "mustache",
    "none",
  ] as const;
  const accessories = [
    "glasses",
    null,
    "headphones",
    null,
    "earrings",
    null,
    null,
  ] as const;
  const states = ["tool_executing", "idle", "thinking", "idle"] as const;
  const models = [
    ["claude", "haiku"],
    ["codex", "gpt-6-luna"],
    ["claude", "sonnet"],
    ["opencode", "opencode/kimi-k3"],
  ] as const;
  const seats: number[] = [];
  return approaches.map((approach, i) => {
    const desk = firstFreeBackSeat(seats)!;
    seats.push(desk);
    const agentState = states[i % states.length];
    const [agentType, modelFamily] = models[i % models.length];
    return {
      name: `Researcher ${i + 1}`,
      desk,
      room: 4,
      cwd: "~/p-vs-np",
      outfit: look(
        colors[i % colors.length],
        hairs[(i * 5) % hairs.length],
        styles[(i * 7) % styles.length],
        skins[(i * 3) % skins.length],
        beards[i % beards.length],
        accessories[(i * 2) % accessories.length],
      ),
      topic: agentState === "idle" ? null : `Trying ${approach}`,
      state: agentState,
      customInstructions: `Try one approach to P vs NP: ${approach}. Write each step in Lean, and report to the Swarm Coordinator when it checks or breaks.`,
      agentType,
      modelFamily,
      manager: "Maya",
    };
  });
}

// Context fullness for the demo's agents. Unlike the plan allowance this
// is per-CONVERSATION, so a single shared figure would read as obviously fake -
// the spread below is keyed on desk to give the office a plausible mix of fresh
// and well-used sessions, including one in each color band.
const DEMO_CONTEXT_PERCENT = [18, 34, 9, 52, 27, 61, 44, 76];
const DEMO_CONTEXT_WINDOW = 1_000_000;

export function demoContextUsage(
  desk: number,
  model: string,
): AgentInfo["contextUsage"] {
  const percentage = DEMO_CONTEXT_PERCENT[desk % DEMO_CONTEXT_PERCENT.length];
  return {
    model,
    totalTokens: Math.round((DEMO_CONTEXT_WINDOW * percentage) / 100),
    maxTokens: DEMO_CONTEXT_WINDOW,
    percentage,
    sampledAtMs: Date.now(),
  };
}
