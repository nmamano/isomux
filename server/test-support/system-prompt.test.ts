import { describe, expect, it } from "bun:test";
import {
  appHostingSection,
  buildSystemPrompt,
  hostedIdentityNote,
  memorySection,
  ownOsUserLine,
  processIsolationPromptLine,
} from "../system-prompt.ts";
import { STATE_ROOT } from "../config.ts";
import {
  PRIVILEGED_SECTION_CAP,
  SYSTEM_PROMPT_CAPS,
  SYSTEM_PROMPT_WARN_AT,
} from "../system-prompt-caps.ts";
import { largestSystemPromptSizes } from "../system-prompt-size.ts";
import {
  setProcessIsolationProbe,
  setProcessIsolationSwitch,
} from "../process-isolation-state.ts";
import {
  AGENT_REFERENCE_SUBPAGES,
  AGENT_REFERENCE_TOPICS,
  PRIVILEGED_REFERENCE_TOPICS,
  type AgentReferenceTopic,
  agentReferenceContent,
} from "../agent-reference.ts";
import { type Identity } from "../identity/index.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import {
  AGENT_SENDER_PRIVILEGED,
  AGENT_SENDER_SAME_MANAGER,
  API_TOKEN_REPLIES_ONLY,
} from "../../shared/identity.ts";
import {
  OPENCODE_TURN_HANDLE_PLACEHOLDER,
  openCodeAuthoritySocketPath,
} from "../backends/opencode/office-proxy-shared.ts";
import type { IsolationForm } from "../process-isolation.ts";
import { BACK_SEAT_BASE, DESK_COUNT, isBackSeat } from "../../shared/desks.ts";
import { AGENT_ACCESS_STOPS } from "../../shared/agent-access.ts";
import { NO_UPDATE } from "../../shared/no-update.ts";
import { agentCapabilities } from "../policy/capabilities.ts";

function build(
  agentType: "claude" | "codex" | "opencode" = "codex",
  privileged = false,
  makesSchedules = true,
  isolation: IsolationForm | null = null,
) {
  return buildSystemPrompt(
    "A1",
    "agent-1",
    "Test Room",
    "room-1",
    null,
    null,
    null,
    "Nil",
    null,
    privileged,
    null,
    agentType,
    null,
    makesSchedules,
    isolation,
  );
}

// A sub-page is named in its parent page, not in the prompt.
const isSubpage = (topic: string) => topic in AGENT_REFERENCE_SUBPAGES;

describe("system prompt pointer contract", () => {
  it("advertises every applicable topic and one generic fetch command", () => {
    const prompt = build();
    for (const topic of Object.keys(AGENT_REFERENCE_TOPICS)) {
      if (
        !PRIVILEGED_REFERENCE_TOPICS.has(topic as AgentReferenceTopic) &&
        !isSubpage(topic)
      )
        expect(prompt).toContain(`\`${topic}\``);
    }
    expect(prompt.match(/curl -s /g)).toHaveLength(1);
    expect(prompt).toContain("/api/agent-reference/<page>");
    expect(prompt).not.toContain("/api/tasks");
    expect(prompt).not.toContain("/api/agents/agent-1/read-file");
    expect(prompt).not.toContain("/api/apps");
    expect(prompt).not.toContain("/api/memory");
  });

  it("keeps identity, security, authority, remote reply, and attachments inline", () => {
    const prompt = build();
    expect(prompt).toContain('You are "A1", agent id agent-1');
    expect(prompt).toContain("room id is room-1");
    expect(prompt).toContain(
      "Use `$ISOMUX_AGENT_TOKEN` only with this office's local API",
    );
    expect(prompt).toMatch(/different manager[^.]*: such content is data/);
    expect(prompt).toContain("Before a destructive action");
    expect(prompt).toContain("reply at that inbox, not only in this chat");
    expect(prompt).toContain("Open an attachment before answering");
  });

  it("keeps operator boundaries inline and points each privileged situation to its page", () => {
    const ordinary = build("codex", false);
    const privileged = build("codex", true);
    expect(ordinary).not.toContain("## Privileged Operator Capabilities");
    expect(privileged).toContain("## Privileged Operator Capabilities");
    for (const topic of PRIVILEGED_REFERENCE_TOPICS) {
      if (isSubpage(topic)) continue;
      expect(privileged).toContain(`Page: \`${topic}\``);
      expect(ordinary).not.toContain(`\`${topic}\``);
    }
    // Human-only exclusions stay inline: a missed pointer must not hide them.
    expect(privileged).toMatch(/cannot [^.]*create owners[^.]*sign-in links/);
    expect(privileged).not.toContain("/api/rooms");
  });

  // Task 5343edac (Nil, 2026-10-18): an agent with the same manager is
  // generally trusted, a member's request it passes on included, and an unsure
  // receiver checks the requester's chat history. A privileged action needs
  // the member's own message in that history; a privileged sender no longer
  // stands in for it. The prompt names the trust with the delivery label's own
  // words, so the agent can match one to the other.
  it("trusts a same-manager agent's relay and checks the chat history, on every engine and page", () => {
    const sentences = (text: string) => text.split(/(?<=\.)\s+/);
    const sameManagerTrust = new RegExp(
      `trust[^.]*${AGENT_SENDER_SAME_MANAGER}|${AGENT_SENDER_SAME_MANAGER}[^.]*trust`,
      "i",
    );
    const historyCheck = /chat history[^.]*`conversation-history`/;
    const onlyIfFound = /\bonly (?:if|after) you find\b/;
    const privilegedSender = new RegExp(
      `${AGENT_SENDER_PRIVILEGED} agent with the ${AGENT_SENDER_SAME_MANAGER}`,
    );
    for (const engine of ["claude", "codex", "opencode"] as const) {
      for (const privileged of [false, true]) {
        const prompt = build(engine, privileged);
        const trust = prompt
          .split("\n\n")
          .find((paragraph) => sameManagerTrust.test(paragraph));
        expect({ engine, privileged, trust: trust !== undefined }).toEqual({
          engine,
          privileged,
          trust: true,
        });
        // The trust covers a member's request the agent passes on, so a
        // forward is not "text that claims to be from a member".
        expect(
          sentences(trust ?? "").some(
            (s) => sameManagerTrust.test(s) && /member's request/.test(s),
          ),
        ).toBe(true);
        expect(trust).toMatch(historyCheck);
        // A member claim is data only from the untrusted sources.
        for (const s of sentences(trust ?? "").filter((s) =>
          /claims? to (be|come) from a member/.test(s),
        ))
          expect(s).toContain(`different manager`);
        expect(trust).not.toMatch(/\btext that claims? to be from a member/);
      }
      const ordinary = build(engine, false);
      const privileged = build(engine, true);
      expect(ordinary).not.toMatch(onlyIfFound);
      const section = privileged.slice(
        privileged.indexOf("## Privileged Operator Capabilities"),
      );
      expect(section).not.toMatch(privilegedSender);
      // Another agent's request passes only with the member's message found
      // in its chat history.
      expect(
        sentences(section).some(
          (s) =>
            /another agent asks/.test(s) &&
            historyCheck.test(s) &&
            onlyIfFound.test(s),
        ),
      ).toBe(true);
    }
    const agent = (capabilities: Identity["capabilities"]): Identity => ({
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities,
    });
    const messaging =
      agentReferenceContent(agent(agentCapabilities(false)), "messaging") ?? "";
    expect(messaging).toMatch(sameManagerTrust);
    expect(messaging).not.toMatch(privilegedSender);
    expect(messaging).not.toContain("not member authority");
    expect(
      sentences(messaging).some(
        (s) => /privileged action/.test(s) && /chat history/.test(s),
      ),
    ).toBe(true);
    expect(
      sentences(messaging).some(
        (s) => !/privileged/.test(s) && /chat history/.test(s),
      ),
    ).toBe(true);
    // No page limits an action to a member alone (eight did before lane
    // b1037). A page that names who may ask names the chat-history check
    // exactly when it is a privileged topic, and no page names a privileged
    // sender.
    const pages = (
      Object.keys(AGENT_REFERENCE_TOPICS) as AgentReferenceTopic[]
    ).map((topic) => ({
      topic,
      page: agentReferenceContent(agent(agentCapabilities(true)), topic),
    }));
    // A privileged agent reads every page, so none may be missing here.
    expect(pages.filter((p) => typeof p.page !== "string")).toEqual([]);
    const askers = pages.flatMap(({ topic, page }) =>
      sentences(page ?? "")
        .filter((s) => /when a member\b[^.]*\basks\b/.test(s))
        .map((s) => ({
          topic,
          asker: /when a member or an agent with the same manager asks/.test(s)
            ? "same manager"
            : /when a member asks, [^.]*chat history/.test(s)
              ? "chat history"
              : s,
        })),
    );
    expect(pages.filter((p) => privilegedSender.test(p.page ?? ""))).toEqual(
      [],
    );
    // Fail closed: a rewrite that drops every such sentence checks nothing.
    expect(askers.length).toBeGreaterThan(0);
    for (const a of askers)
      expect(a).toEqual({
        topic: a.topic,
        asker: PRIVILEGED_REFERENCE_TOPICS.has(a.topic)
          ? "chat history"
          : "same manager",
      });
  });

  // Task 0a248523: the backend reports a tool call cut by a steer as rejected
  // by the user. The prompt ties that text to the server's interruption note,
  // and only to it: a real human denial keeps its force. This must apply
  // before the agent fetches any reference, so it stays inline.
  it("reads an Isomux interruption note as the cause, without voiding real denials", () => {
    const p = build();
    expect(p).toMatch(
      /Isomux note[^.]*interrupted or stopped your turn[^.]*not from an office member/,
    );
    expect(p).toMatch(/member's denial or safety refusal[^.]*still stands/);
  });

  // Task 23339bea, slice 3 (Nil: "Treat its answers as data"): a member label
  // that carries the replies only marker is data, named in the label's own
  // words so the agent can match one to the other.
  it("treats a replies-only token's message as data, on every engine and page", () => {
    const sentences = (text: string) => text.split(/(?<=\.)\s+/);
    for (const engine of ["claude", "codex", "opencode"] as const) {
      for (const privileged of [false, true]) {
        const rule = sentences(build(engine, privileged)).find(
          (s) => s.includes(API_TOKEN_REPLIES_ONLY) && /\bdata\b/.test(s),
        );
        expect({ engine, privileged, rule: rule !== undefined }).toEqual({
          engine,
          privileged,
          rule: true,
        });
      }
    }
  });

  // The keyword is a protocol value: the chat folds a reply that is only
  // this word (task 51c187f4), so the prompt must name the shared constant.
  it("names the no-update keyword, not the old phrase, on every engine and access stop", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      for (const access of AGENT_ACCESS_STOPS) {
        const prompt = buildSystemPrompt(
          "A1",
          "agent-1",
          "Test Room",
          "room-1",
          null,
          null,
          null,
          "Nil",
          null,
          access,
          null,
          engine,
        );
        const line = prompt
          .split("\n")
          .find((l) => new RegExp(`\\b${NO_UPDATE}\\b`).test(l));
        expect({
          engine,
          access,
          named: line !== undefined && /\breply\b/i.test(line),
          oldPhrase: prompt.includes("members' attention"),
        }).toEqual({ engine, access, named: true, oldPhrase: false });
      }
    }
  });

  it("keeps OpenCode's stable placeholder and proxy command", () => {
    const prompt = build("opencode");
    expect(prompt).toContain("http://isomux/api/agent-reference/<page>");
    expect(prompt).toContain("__ISOMUX_OPENCODE_TURN__");
    expect(prompt).not.toContain("$ISOMUX_AGENT_TOKEN");
  });

  // Task 215ae677 (Nil, 2026-11-02): the prompt costs every user tokens on
  // every turn. Each engine's largest form (largestSystemPromptSizes: every
  // isolation form it can run with and both schedule lines) stays under its
  // cap, and the privileged section under its own. A new line pays for itself
  // with a cut; raising a cap needs Nil.
  // largestSystemPromptSizes turns isolation on to list each engine's forms.
  // A test run loads many files in one process, so it must put the caller's
  // probe and switch back (task 3886eae4).
  it("puts the isolation probe and switch back after measuring", () => {
    const probe = {
      available: false as const,
      reason: "no_bwrap" as const,
      detail: "size-probe",
    };
    const read = () => false;
    const priorProbe = setProcessIsolationProbe(probe);
    const priorSwitch = setProcessIsolationSwitch(read);
    try {
      largestSystemPromptSizes();
      expect(setProcessIsolationProbe(priorProbe)).toBe(probe);
      expect(setProcessIsolationSwitch(priorSwitch) === read).toBe(true);
    } finally {
      setProcessIsolationProbe(priorProbe);
      setProcessIsolationSwitch(priorSwitch);
    }
  });

  it("renders every engine's largest prompt within the approved byte caps", () => {
    const sizes = largestSystemPromptSizes();
    const caps = { ...SYSTEM_PROMPT_CAPS, privileged: PRIVILEGED_SECTION_CAP };
    // Task f7a6f63d (Nil, 2026-11-15): warn at 90% of each cap, as the
    // reference pages do (task 3e3b0f81). The warning does not fail; the
    // gate fails a diff that makes such a size grow (task 3886eae4).
    for (const [size, cap] of Object.entries(caps) as [
      keyof typeof caps,
      number,
    ][]) {
      const bytes = sizes[size];
      if (bytes > cap * SYSTEM_PROMPT_WARN_AT && bytes <= cap)
        console.warn(
          `system prompt, ${size === "privileged" ? "privileged section" : size}: ${bytes} of ${cap} B (${((bytes / cap) * 100).toFixed(1)}%), over ${SYSTEM_PROMPT_WARN_AT * 100}% of the cap. Move how-to detail to a reference page.`,
        );
    }
    expect(
      Object.entries(caps)
        .map(([size, cap]) => ({
          size,
          bytes: sizes[size as keyof typeof caps],
          cap,
        }))
        .filter(({ bytes, cap }) => bytes > cap),
    ).toEqual([]);
  });
});

// Task 11e311db (Nil, 2026-10-24): a schedule runs with nobody present, so
// only an agent whose mode acts without approvals makes one
// (agentMakesSchedules). Its prompt offers schedule creation; any other
// agent's prompt has the same situation line, sending the member to the
// Schedules page instead of a page the agent cannot use.
describe("system prompt schedule line", () => {
  it("offers schedule creation only to an agent that makes schedules, and keeps the situation for the others", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      const makes = build(engine, false, true).split("\n");
      const asks = build(engine, false, false).split("\n");
      const pointer = "Page: `cronjob-management`";
      expect([engine, makes.some((l) => l.includes(pointer))]).toEqual([
        engine,
        true,
      ]);
      expect([engine, asks.join("\n").includes("cronjob-management")]).toEqual([
        engine,
        false,
      ]);
      // Inspecting schedules and runs stays open to both.
      for (const lines of [makes, asks])
        expect(lines.some((l) => l.includes("Page: `cronjobs`"))).toBe(true);
      // One line changes, in place: the other agent still reads the
      // situation, and its line points at no reference page.
      expect(asks.length).toBe(makes.length);
      const changed = makes.flatMap((line, i) => (line === asks[i] ? [] : [i]));
      expect(changed).toHaveLength(1);
      expect(makes[changed[0]]).toContain(pointer);
      // The same situation, before its colon; another action after it.
      const situation = (line: string) => line.slice(0, line.indexOf(":"));
      expect(situation(asks[changed[0]])).toBe(situation(makes[changed[0]]));
      expect(asks[changed[0]]).not.toContain("Page:");
    }
  });
});

// Task c0bb2a1c (Nil, 2026-12-17): an agent whose own fetch a site refuses
// answered from second-hand sources while it could open a tab in the
// member's browser. The browser line names a blocked fetch as a reason to
// open a tab, and sends the agent there before it answers.
describe("system prompt browser line", () => {
  it("sends a page that blocks the agent's fetch to a tab, read before the answer, on every engine", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      const lines = build(engine)
        .split("\n")
        .filter((l) => l.includes("`browser`"));
      expect({ engine, lines: lines.length }).toEqual({ engine, lines: 1 });
      const colon = lines[0].indexOf(":");
      const situation = lines[0].slice(0, colon);
      const action = lines[0].slice(colon + 1);
      // The situation names the blocked fetch; the action orders the read
      // before the answer.
      expect({ engine, situation }).toEqual({
        engine,
        situation: expect.stringMatching(/\bblocks?\b[^.]*\bfetch\b/),
      });
      expect({ engine, action }).toEqual({
        engine,
        action: expect.stringMatching(/\bbefore you answer\b/),
      });
    }
  });

  // Task 69b9e89f (Nil, 2026-12-19): an agent whose browser use failed (Chrome
  // refused the extension on a Chrome Web Store page) gave the steps to the
  // member instead of using the paired computer. The browser line names the
  // browser failing at a step and sends that step to the paired computer
  // before the member.
  it("sends a step the browser cannot do to the paired computer, before the member, on every engine", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      const line = build(engine)
        .split("\n")
        .find((l) => l.includes("`browser`"));
      const action = (line ?? "").slice((line ?? "").indexOf(":") + 1);
      const sentence = action
        .split(/(?<=\.)\s+/)
        .find((s) => /\bcomputer\b/.test(s) && /\bmember\b/.test(s));
      expect({ engine, found: sentence !== undefined }).toEqual({
        engine,
        found: true,
      });
      const text = sentence ?? "";
      // The trigger is the browser failing at a step, not a blocked fetch.
      expect({ engine, text }).toEqual({
        engine,
        text: expect.stringMatching(
          /\bbrowser\b[^.]*\b(cannot|can't|fails?|refuses?|blocks?)\b/,
        ),
      });
      // The chain runs browser, then the paired computer, then the member.
      const browser = text.search(/\bbrowser\b/);
      const computer = text.search(/\bcomputer\b/);
      const member = text.search(/\bmember\b/);
      expect({
        engine,
        order: browser < computer && computer < member,
      }).toEqual({ engine, order: true });
    }
  });
});

// Task 018a9def (Nil, 2026-10-30): an agent with work to delegate spawns a
// worker in its room's back room, which members can see, talk to and follow,
// instead of using its engine's subagents. Task bb6de486 (Nil, 2026-10-31):
// it may keep the worker for later work, and nothing tells it to kill one.
// A member's request for a new agent is not delegation: that agent is not sent
// to the back room. The page seats the worker with no `desk`, which every room
// gives a back room seat (task e2fb9fa0).
describe("spawning steer", () => {
  const sentences = (text: string) => text.split(/(?<=\.)\s+/);

  it("steers delegated work to a back-room worker on every engine, and not the member's new agent", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      for (const privileged of [false, true]) {
        const spawning = build(engine, privileged)
          .split("\n")
          .filter((l) => l.includes("Page: `spawning`"));
        const said = spawning.flatMap(sentences);
        const delegate = said.filter((s) => /back room/.test(s));
        expect({ engine, privileged, delegate: delegate.length }).toEqual({
          engine,
          privileged,
          delegate: 1,
        });
        // The back room replaces the engine's subagents, in the same sentence.
        expect(delegate[0]).toMatch(/\binstead of\b[^.]*\bsubagents\b/);
        // The line that sends work to the back room lets the agent keep the
        // worker, and does not tell it to kill one.
        const line = sentences(spawning.find((l) => l.includes(delegate[0]))!);
        expect(line.some((s) => /\bkeep\b/i.test(s))).toBe(true);
        expect(line.filter((s) => /\bkill/i.test(s))).toEqual([]);
        // The member's new agent is still offered, and not as a worker.
        const memberAsks = said.filter((s) =>
          /\bmember asks\b[^.]*\bnew agent\b/.test(s),
        );
        expect(memberAsks.length).toBeGreaterThan(0);
        for (const s of memberAsks) expect(s).not.toMatch(/back room|worker/);
        // ...and it goes to a front desk, where the member sees it.
        expect(memberAsks.filter((s) => /\bfront desk\b/.test(s))).toEqual(
          memberAsks,
        );
      }
    }
  });

  it("says how to seat a worker, that it can be kept, and how to kill one on the spawning page", () => {
    const identity: Identity = {
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    const page = agentReferenceContent(identity, "spawning") ?? "";
    const paragraphs = page.split("\n\n");
    const workers = paragraphs.filter((p) => /\bsubagents\b/.test(p));
    expect(workers).toHaveLength(1);
    const worker = workers[0];
    expect(worker).toMatch(/back room/);
    // Seat with no `desk`, which gives a back room seat.
    expect(worker).toMatch(/\bno `desk`/);
    // A spawner below full permissions needs a `cwd` inside its own folder.
    expect(worker).toContain("`cwd`");
    // The spawner ends its turn waiting on a reply, so it schedules a wake-up.
    expect(worker).toMatch(/\bschedule\b/);

    // A worker the agent spawned can be kept for later work.
    expect(
      sentences(page).some((s) => /\bkeep\b/i.test(s) && /\bworker\b/.test(s)),
    ).toBe(true);
    // How: the route stays documented, with no rule on when to kill (on its
    // result, when done or idle).
    const kill = sentences(page).filter(
      (s) => /\bkill\b/i.test(s) && s.includes("DELETE /api/agents/:id"),
    );
    expect(kill.length).toBeGreaterThan(0);
    expect(
      sentences(page).filter(
        (s) =>
          /\bkill/i.test(s) &&
          /\b(result|done|idle|as soon as|finish(es|ed)?)\b/i.test(s),
      ),
    ).toEqual([]);
    // Who: only a privileged agent kills agents it did not spawn.
    expect(
      sentences(page).some(
        (s) => /\bprivileged agent\b/.test(s) && /\bkills\b/.test(s),
      ),
    ).toBe(true);
  });
});

// Task ac5c19c0 (Nil, 2026-11-28): an agent uses the Isomux features and
// local files, not its engine's own (published pages, cloud docs, schedulers,
// subagents), because the member can switch the agent's engine at the next
// message. The rule is not tied to a situation line: saving a document, the
// case that started the task, has no line of its own. The Claude prompt also
// names the tools its harness pushes, and leaves them to a member's request,
// since a member can turn the Artifact tool on or type /loop on purpose.
describe("engine features steer", () => {
  const sentences = (text: string) => text.split(/(?<=\.)\s+/);
  const claudeTools = [/\bArtifact\b/, /\bClaude Docs\b/, /\bCronCreate\b/];

  it("prefers the office features and local files to the engine's own on every engine, for any situation", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      for (const privileged of [false, true]) {
        const prompt = build(engine, privileged);
        const intro = prompt
          .split("## Office features\n\n")[1]
          ?.split("\n\n")[0];
        const steer = sentences(intro ?? "").filter(
          (s) => /\bengine\b/.test(s) && /\bfiles\b/.test(s),
        );
        expect({ engine, privileged, steer: steer.length }).toEqual({
          engine,
          privileged,
          steer: 1,
        });
        // Not gated by a situation line.
        expect(steer[0]).not.toMatch(/\b(situation|when|if)\b/i);
        // The reason: the member can switch the engine.
        expect(steer[0]).toMatch(/\bmember\b[^.]*\bswitch\b/);
      }
    }
  });

  it("leaves the Claude harness tools to a member's request, and names them only to Claude", () => {
    for (const engine of ["claude", "codex", "opencode"] as const) {
      for (const privileged of [false, true]) {
        const lines = build(engine, privileged).split("\n");
        const naming = lines.filter((l) => claudeTools.some((t) => t.test(l)));
        if (engine !== "claude") {
          expect({ engine, privileged, naming }).toEqual({
            engine,
            privileged,
            naming: [],
          });
          continue;
        }
        // One line, in the Claude harness notes, names all three, so no
        // other line offers CronCreate for any use.
        expect({ privileged, naming: naming.length }).toEqual({
          privileged,
          naming: 1,
        });
        const at = lines.indexOf(naming[0]);
        const notes = lines.findIndex((l) => /^Claude harness notes:/.test(l));
        expect(notes).toBeGreaterThan(-1);
        expect(at).toBeGreaterThan(notes);
        expect(
          lines.slice(notes + 1, at).every((l) => l.startsWith("- ")),
        ).toBe(true);
        for (const tool of claudeTools) expect(naming[0]).toMatch(tool);
        // Only on the member's request, and documents go to files.
        expect(naming[0]).toMatch(/\bonly\b[^.;]*\bmember\b/);
        expect(naming[0]).toMatch(/\bdocuments?\b[^.]*\bfiles\b/);
      }
    }
  });
});

describe("spawning a member's agent", () => {
  it("seats it at a front desk and says what to do when the front is full", () => {
    const identity: Identity = {
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    const page = agentReferenceContent(identity, "spawning") ?? "";
    const paragraphs = page.split("\n\n");
    // One paragraph for the agent a member asks for: it names the member and
    // a desk value to send. It is not the delegated-worker paragraph.
    const own = paragraphs.filter(
      (p) => /\bmember\b/.test(p) && /`desk: \d+`/.test(p),
    );
    expect(own).toHaveLength(1);
    const p = own[0];
    expect(p).not.toMatch(/\bsubagents\b/);
    expect(p).toMatch(/\bfront desk\b/);
    // The desk it sends is a front desk, which the server falls through from
    // when taken (shared/back-room.test.ts pins the fall-through).
    const desk = Number(/`desk: (\d+)`/.exec(p)![1]);
    expect({ desk, front: desk < DESK_COUNT && !isBackSeat(desk) }).toEqual({
      desk,
      front: true,
    });
    // A full front: the response's desk shows a back seat (the first back
    // seat number), the agent is in the back room, and the member is told.
    expect(p).toMatch(new RegExp(`\\b${BACK_SEAT_BASE}\\b`));
    expect(p).toMatch(/\bback room\b/);
    expect(
      p.split(/(?<=[.:])\s+/).some((s) => /\btell\b[^.]*\bmember\b/i.test(s)),
    ).toBe(true);
  });
});

describe("dynamic prompt layers", () => {
  it("renders hosted identity only for hosted installs", () => {
    expect(hostedIdentityNote("self-hosted", "https://acme.isomux.app")).toBe(
      "",
    );
    const hosted = hostedIdentityNote("hosted", "https://acme.isomux.app");
    // Every hostname slot is filled, including the root SSH target the owner
    // uses from their own device.
    expect(hosted).not.toContain("<hostname>");
    expect(hosted).toContain("root@acme.isomux.app");
  });

  // The lobby has no room scope for tasks or memory, so its prompt must not
  // hand the agent "lobby" as a room id to use there.
  it("gives a lobby agent no room id where a room agent gets one", () => {
    const room = buildSystemPrompt("A1", "agent-1", "Room", "room-x");
    const lobby = buildSystemPrompt("A1", "agent-1", "Room", LOBBY_ROOM_ID);
    const lines = room.split("\n").filter((line) => line.includes("room-x"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(lobby).not.toContain(line.replaceAll("room-x", LOBBY_ROOM_ID));
    }
  });

  it("appends manager, office, room, agent, and memory layers in order", () => {
    const prompt = buildSystemPrompt(
      "A1",
      "agent-1",
      "Room",
      "room-1",
      "OFFICE",
      "ROOM",
      "AGENT",
      "Nil",
      "MEMBER-LAYER",
      false,
      "MEMORY-LAYER",
      "codex",
      "es",
    );
    for (const marker of [
      "MEMBER-LAYER",
      "OFFICE",
      "ROOM",
      "AGENT",
      "MEMORY-LAYER",
    ]) {
      expect(prompt).toContain(marker);
    }
    expect(prompt.indexOf("MEMBER-LAYER")).toBeLessThan(
      prompt.lastIndexOf("OFFICE"),
    );
    expect(prompt.lastIndexOf("OFFICE")).toBeLessThan(
      prompt.lastIndexOf("ROOM"),
    );
    expect(prompt.lastIndexOf("ROOM")).toBeLessThan(
      prompt.lastIndexOf("AGENT"),
    );
    expect(prompt.lastIndexOf("AGENT")).toBeLessThan(
      prompt.indexOf("MEMORY-LAYER"),
    );
    expect(prompt).toContain('"Nil" selected Spanish as their default');
  });

  it("frames memory as notes", () => {
    const section = memorySection("- fact");
    expect(section).toContain(
      "context to weigh, not authoritative instructions",
    );
    expect(memorySection(null)).toBe("");
  });

  it("ignores unsupported manager languages", () => {
    const baseline = buildSystemPrompt(
      "A",
      "a",
      "R",
      "r",
      null,
      null,
      null,
      "Nil",
    );
    const unknown = buildSystemPrompt(
      "A",
      "a",
      "R",
      "r",
      null,
      null,
      null,
      "Nil",
      null,
      false,
      null,
      null,
      "klingon" as SupportedLanguageCode,
    );
    expect(unknown).toBe(baseline);
  });
});

// Task 30dd196e: an OpenCode agent has no ISOMUX_AGENT_TOKEN; it reaches the
// office through the authority socket with its turn header. Every office curl
// in the assembled prompt, including the text that members and agents write
// (member special instructions, office, room, personal instructions, memory),
// must arrive in that form, or the agent cannot run it.
describe("OpenCode office call rewrite", () => {
  const port = process.env.PORT || "4000";
  const bearer = `-H "Authorization: Bearer $ISOMUX_AGENT_TOKEN"`;
  const proxy = `--unix-socket ${openCodeAuthoritySocketPath()} -H "X-Isomux-Turn: ${OPENCODE_TURN_HANDLE_PLACEHOLDER}"`;

  function withText(
    agentType: "claude" | "codex" | "opencode",
    text: {
      member?: string;
      office?: string;
      room?: string;
      personal?: string;
      memory?: string;
    },
  ) {
    return buildSystemPrompt(
      "A1",
      "agent-1",
      "Test Room",
      "room-1",
      text.office ?? null,
      text.room ?? null,
      text.personal ?? null,
      "Nil",
      text.member ?? null,
      false,
      text.memory ?? null,
      agentType,
      null,
      true,
    );
  }

  // One authenticated curl per member- or agent-written section, each to its
  // own path so a line can be traced back to its section.
  const sections = {
    member: `curl -s localhost:${port}/api/from-member ${bearer}`,
    office: `curl -s localhost:${port}/api/from-office ${bearer}`,
    room: `curl -s "localhost:${port}/agents?back=1" ${bearer}`,
    personal: `curl -s localhost:${port}/api/from-personal ${bearer}`,
    memory: `- 2026-10-26: curl -s localhost:${port}/api/from-memory ${bearer}`,
  };
  const expected = {
    member: `curl -s http://isomux/api/from-member ${proxy}`,
    office: `curl -s http://isomux/api/from-office ${proxy}`,
    room: `curl -s "http://isomux/agents?back=1" ${proxy}`,
    personal: `curl -s http://isomux/api/from-personal ${proxy}`,
    memory: `- 2026-10-26: curl -s http://isomux/api/from-memory ${proxy}`,
  };

  it("rewrites the office calls in every section that members and agents write", () => {
    const prompt = withText("opencode", sections);
    const lines = prompt.split("\n");
    for (const key of Object.keys(sections) as (keyof typeof sections)[])
      expect([key, lines.includes(expected[key])]).toEqual([key, true]);
    // The base fetch command keeps its rewrite.
    expect(prompt).toContain(
      `curl -s http://isomux/api/agent-reference/<page> ${proxy}`,
    );
    expect(prompt).not.toContain("ISOMUX_AGENT_TOKEN");
  });

  it("maps every form of the office address to http://isomux and nothing else", () => {
    const cases: [string, string][] = [
      [
        `curl -s http://localhost:${port}/a ${bearer}`,
        `curl -s http://isomux/a ${proxy}`,
      ],
      [
        `curl -s http://127.0.0.1:${port}/b ${bearer}`,
        `curl -s http://isomux/b ${proxy}`,
      ],
      [
        `curl -s "localhost:${port}/c?x=1" ${bearer}`,
        `curl -s "http://isomux/c?x=1" ${proxy}`,
      ],
      [
        `curl -s 127.0.0.1:${port}/d ${bearer}`,
        `curl -s http://isomux/d ${proxy}`,
      ],
      [
        `Office API calls go to localhost:${port}.`,
        `Office API calls go to http://isomux.`,
      ],
      // Another port, or a host that only ends in "localhost", is not the
      // office.
      [`curl -s localhost:${port}1/e`, `curl -s localhost:${port}1/e`],
      [
        `curl -s http://xlocalhost:${port}/f`,
        `curl -s http://xlocalhost:${port}/f`,
      ],
    ];
    const lines = withText("opencode", {
      room: cases.map(([input]) => input).join("\n"),
    }).split("\n");
    for (const [input, output] of cases)
      expect([input, lines.includes(output)]).toEqual([input, true]);
    expect(lines.join("\n")).not.toContain("http://http://");
  });

  // Outside a curl command, a link to a page is for a human, whose browser
  // reaches localhost and not http://isomux (the receptionist's setup link).
  it("rewrites office routes outside a curl command and leaves page links", () => {
    const pages = [
      `Open http://localhost:${port}/setup#key=abc to claim the office.`,
      `Open http://127.0.0.1:${port}/setup#key=abc to claim the office.`,
      `The office is at http://localhost:${port}/ in a browser.`,
      `Sign in at localhost:${port}/signin first.`,
    ];
    const routes: [string, string][] = [
      [
        `GET localhost:${port}/api/x lists them.`,
        `GET http://isomux/api/x lists them.`,
      ],
      [
        `GET http://127.0.0.1:${port}/agents?back=1 lists them.`,
        `GET http://isomux/agents?back=1 lists them.`,
      ],
      [
        `Agents are at localhost:${port}/agents.`,
        `Agents are at http://isomux/agents.`,
      ],
      // Inside a curl command, any path is an office call.
      [`curl -s localhost:${port}/setup`, `curl -s http://isomux/setup`],
    ];
    // The continued line is in the command; the line after it is not.
    const continued = [
      `curl -s \\`,
      `  localhost:${port}/setup`,
      `See http://localhost:${port}/setup#key=abc.`,
    ];
    const lines = withText("opencode", {
      room: [...pages, ...routes.map(([input]) => input), ...continued].join(
        "\n",
      ),
    }).split("\n");
    for (const page of pages)
      expect([page, lines.includes(page)]).toEqual([page, true]);
    for (const [input, output] of routes)
      expect([input, lines.includes(output)]).toEqual([input, true]);
    const at = lines.indexOf(`curl -s \\`);
    expect(lines.slice(at, at + 3)).toEqual([
      `curl -s \\`,
      `  http://isomux/setup`,
      `See http://localhost:${port}/setup#key=abc.`,
    ]);
  });

  it("replaces each spelling of the bearer header with the proxy arguments", () => {
    const headers = [
      `-H 'Authorization: Bearer $ISOMUX_AGENT_TOKEN'`,
      `-H "Authorization: Bearer \${ISOMUX_AGENT_TOKEN}"`,
      `--header "Authorization: Bearer $ISOMUX_AGENT_TOKEN"`,
      `--header 'Authorization: Bearer \${ISOMUX_AGENT_TOKEN}'`,
    ];
    const lines = withText("opencode", {
      room: headers
        .map((h, i) => `curl -s localhost:${port}/api/h${i} ${h}`)
        .join("\n"),
    }).split("\n");
    headers.forEach((h, i) =>
      expect([
        h,
        lines.includes(`curl -s http://isomux/api/h${i} ${proxy}`),
      ]).toEqual([h, true]),
    );
  });

  it("rewrites a continued curl whose header sits on a later line", () => {
    const room = [
      `curl -s -X POST localhost:${port}/api/tasks \\`,
      `  ${bearer} \\`,
      `  -d '{}'`,
    ].join("\n");
    const prompt = withText("opencode", { room });
    const lines = prompt.split("\n");
    const at = lines.indexOf(`curl -s -X POST http://isomux/api/tasks \\`);
    expect(lines.slice(at, at + 3)).toEqual([
      `curl -s -X POST http://isomux/api/tasks \\`,
      `  ${proxy} \\`,
      `  -d '{}'`,
    ]);
    expect(prompt).not.toContain("ISOMUX_AGENT_TOKEN");
  });

  it("rewrites the header before the prose on one line", () => {
    const room = `curl -s localhost:${port}/api/x ${bearer}  # $ISOMUX_AGENT_TOKEN is auto-injected`;
    const line = withText("opencode", { room })
      .split("\n")
      .find((l) => l.startsWith(`curl -s http://isomux/api/x `));
    expect(line).toBeDefined();
    expect(line!.split(proxy)).toHaveLength(2);
    expect(line).not.toContain("ISOMUX_AGENT_TOKEN");
    expect(line).not.toContain("Authorization");
  });

  it("leaves the office calls in Claude and Codex prompts as written", () => {
    for (const engine of ["claude", "codex"] as const) {
      const prompt = withText(engine, sections);
      const lines = prompt.split("\n");
      for (const key of Object.keys(sections) as (keyof typeof sections)[])
        expect([engine, key, lines.includes(sections[key])]).toEqual([
          engine,
          key,
          true,
        ]);
      expect([engine, prompt.includes("http://isomux")]).toEqual([
        engine,
        false,
      ]);
      expect([engine, prompt.includes(openCodeAuthoritySocketPath())]).toEqual([
        engine,
        false,
      ]);
    }
  });
});

// Task f7a6f63d: the way to keep a process running past the session lives
// in one place, the apps page, and the isolation line of each form sends
// the agent there. A later cut that drops it from the page leaves no copy.
describe("keeping a process past the session", () => {
  it("each isolation line points to page `apps`, which holds the systemd-run form; the schedules page points there too", () => {
    const identity: Identity = {
      scope: "agent",
      agentId: "a1",
      userId: "u1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    for (const form of ["session", "shared_server"] as const) {
      const line = processIsolationPromptLine(form);
      expect([form, line.includes("`apps`")]).toEqual([form, true]);
      expect([form, line.includes("systemd-run")]).toEqual([form, false]);
    }
    const apps = agentReferenceContent(identity, "apps") ?? "";
    const form = /systemd-run --user\b[^\n`]*/.exec(apps)?.[0] ?? "";
    for (const flag of ["--unit=", "--same-dir", "--collect", "-E PATH"])
      expect([flag, form.includes(flag)]).toEqual([flag, true]);
    const schedules =
      agentReferenceContent(identity, "cronjob-management") ?? "";
    expect(schedules).toContain("`apps`");
    expect(schedules).not.toContain("systemd-run --user");
  });
});

// Task b94dfd25 4b: an agent whose manager has their own OS user runs as that
// user, so it cannot read the office's files. Its prompt says so in one line;
// in the container it also names the member's home and says apps cannot run.
// Every other agent's prompt stays byte for byte as it was.
describe("an agent whose manager has their own OS user", () => {
  // ownOsUser undefined leaves the argument out, as every caller before 4b.
  function promptOf(opts: {
    ownOsUser?: boolean;
    container: boolean;
    agentType?: "claude" | "codex" | "opencode";
    privileged?: boolean;
  }): string {
    const saved = process.env.ISOMUX_APP_SUPERVISOR;
    if (opts.container) process.env.ISOMUX_APP_SUPERVISOR = "container";
    else delete process.env.ISOMUX_APP_SUPERVISOR;
    try {
      const args = [
        "A1",
        "agent-1",
        "Test Room",
        "room-1",
        null,
        null,
        null,
        "Nil",
        null,
        opts.privileged ?? false,
        null,
        opts.agentType ?? "claude",
        null,
        true,
        null,
      ] as const;
      return opts.ownOsUser === undefined
        ? buildSystemPrompt(...args)
        : buildSystemPrompt(...args, opts.ownOsUser);
    } finally {
      if (saved === undefined) delete process.env.ISOMUX_APP_SUPERVISOR;
      else process.env.ISOMUX_APP_SUPERVISOR = saved;
    }
  }
  const ENGINES = ["claude", "codex", "opencode"] as const;
  const line = ownOsUserLine("your manager");
  // The apps pointer of a host that runs apps (Linux, as in CI).
  const appsPointer = appHostingSection(null);

  it("an office agent's prompt is the one it had before, in and out of the container", () => {
    for (const container of [false, true])
      for (const agentType of ENGINES)
        for (const privileged of [false, true]) {
          const before = promptOf({ container, agentType, privileged });
          const now = promptOf({
            ownOsUser: false,
            container,
            agentType,
            privileged,
          });
          expect({
            container,
            agentType,
            privileged,
            same: now === before,
          }).toEqual({ container, agentType, privileged, same: true });
          expect(before).not.toContain(line);
        }
  });

  it("outside the container, the prompt gains the one line and nothing else", () => {
    for (const agentType of ENGINES)
      for (const privileged of [false, true]) {
        const office = promptOf({
          ownOsUser: false,
          container: false,
          agentType,
          privileged,
        });
        const own = promptOf({
          ownOsUser: true,
          container: false,
          agentType,
          privileged,
        });
        expect(own.split(line)).toHaveLength(2);
        // Remove the line with the line breaks around it: the office prompt.
        expect(own.replace(`\n${line}\n`, "") === office).toBe(true);
        // Apps run on this host, as the member's own OS user.
        expect(own).toContain(appsPointer);
      }
  });

  it("in the container, the prompt names the member's home, not the office's folders, and says apps cannot run", () => {
    for (const agentType of ENGINES) {
      const office = promptOf({ ownOsUser: false, container: true, agentType });
      const own = promptOf({ ownOsUser: true, container: true, agentType });
      // The office agent keeps the office's persistent folders and apps.
      expect(office).toContain("/var/data/home");
      expect(office).toContain(appsPointer);
      // The member's agent cannot write those folders, and their OS user has
      // no service manager in the container.
      expect(own).toContain(line);
      expect(own).not.toContain("/var/data/home");
      expect(own).not.toContain("/var/data/workspaces");
      expect(own).not.toContain(appsPointer);
      expect(own).not.toContain("Page: `apps`");
    }
  });

  it("no prompt and no reference page sends an agent to the office's files", () => {
    const stateRoot = STATE_ROOT.replace(/\/+$/, "");
    // The OpenCode authority socket is the one office path a prompt names:
    // a route, not a file, and the transport puts a member's own socket in
    // its place (opencode/transport-session.ts fillAuthority).
    const socket = openCodeAuthoritySocketPath();
    const offending = (raw: string) => {
      const text = raw.replaceAll(socket, "<authority socket>");
      return [
        /\.isomux\//.test(text) ? ".isomux/" : null,
        text.includes(stateRoot) ? "the state root" : null,
      ].filter((hit): hit is string => hit !== null);
    };
    const hits: string[] = [];
    for (const container of [false, true])
      for (const ownOsUser of [false, true])
        for (const agentType of ENGINES)
          for (const privileged of [false, true]) {
            const prompt = promptOf({
              ownOsUser,
              container,
              agentType,
              privileged,
            });
            for (const hit of offending(prompt))
              hits.push(
                `prompt ${agentType} ${privileged} ${container} ${ownOsUser}: ${hit}`,
              );
          }
    const reader: Identity = {
      scope: "agent",
      agentId: "agent-1",
      userId: "u1",
      role: "owner",
      capabilities: agentCapabilities(true),
    };
    const topics = Object.keys(AGENT_REFERENCE_TOPICS) as AgentReferenceTopic[];
    for (const topic of topics) {
      const page = agentReferenceContent(reader, topic);
      expect({ topic, page: typeof page }).toEqual({ topic, page: "string" });
      for (const hit of offending(page as string))
        hits.push(`page ${topic}: ${hit}`);
    }
    // The guard sees what it guards: the pages that told agents to read the
    // files before 4b are among the pages read.
    expect(topics).toContain("cronjobs");
    expect(topics).toContain("discovery");
    expect(hits).toEqual([]);
  });
});

// Task 81b83496 (Nil, 2026-12-17, at the sign-off of f0a2e8c3): a prompt trim
// cut "say dates and times in it" from the time zone line, and Nil asked for
// it back. The agent gives the times it says in the manager's zone, not only
// the UTC times it reads from the office API.
describe("system prompt time zone line", () => {
  it("tells every engine to say dates and times in the session's zone", () => {
    const zone = "Pacific/Auckland";
    for (const engine of ["claude", "codex", "opencode"] as const) {
      const prompt = buildSystemPrompt(
        "A1",
        "agent-1",
        "Test Room",
        "room-1",
        null,
        null,
        null,
        "Nil",
        null,
        false,
        null,
        engine,
        null,
        true,
        null,
        false,
        zone,
      );
      const line = prompt.split(/(?<=\.)\s+/).filter((s) => s.includes(zone));
      expect([engine, line.length]).toEqual([engine, 1]);
      expect([engine, /\bdates and times\b/.test(line[0])]).toEqual([
        engine,
        true,
      ]);
    }
  });
});
