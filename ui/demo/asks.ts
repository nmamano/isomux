// The demo's open asks, the viewer's and another member's.
import type { AskAgentWire } from "../../shared/contract-shapes.ts";
import type { AskMemberWire } from "../../shared/types.ts";
import { companySignInReady } from "../../shared/company-sign-in.ts";
import {
  ASK_DISMISSED_TEXT,
  ASK_POSTPONED_TEXT,
  ASK_SIMPLIFY_TEXT,
  ASK_SIMPLIFY_UNDO_TEXT,
  isValidPriority,
} from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import {
  demoAgentLive,
  type DemoCall,
  embedMode,
  makeLogEntry,
  NO_ROUTE,
  sessionContext,
  users,
} from "./state.ts";
import { demoChatReply } from "./transcripts.ts";

// The rule the demo agent proposes in the same ask after an answer with
// "... and automate" (task 1b4dfa91), a beat later, as an agent's PATCH
// would: the member's words, or a stock line when they left it to the agent.
function demoProposeRule(
  other: AskAgentWire | null,
  id: string,
  words: string,
): void {
  setTimeout(() => {
    const found = demoFindAsk(id);
    if (!found?.entry.automateRequest?.answer) return;
    const { simplifyRequestedAt: _, ...rest } = found.entry;
    demoUpdateAsk(other, {
      ...rest,
      step: {
        kind: "instructions-line",
        scope: "agent",
        line:
          words.trim() !== ""
            ? words.trim()
            : "Asks like this one: go with your pick, and tell the member after.",
        targetId: found.entry.agentId,
      },
      updatedAt: Date.now(),
    });
  }, 1200);
}

// "... and automate" (task 33891b5b): the member's words for the rule, as
// the server puts them on the answer.
function demoAutomate(body: unknown): { automate?: string } {
  const automate = (body as { automate?: unknown } | undefined)?.automate;
  return typeof automate === "string" ? { automate } : {};
}

// Asks to the viewer: three, each from another agent, so the Inbox shows what
// it is for and the office stays calm. Dev PM's and Trips' are the ones their
// chats show them opening. Built on the first list so they can name the
// viewer.
let demoAsks: AskMemberWire[] | null = null;

// The owners' card about the people who wait at company sign-in
// (demo/company-sign-in.ts), as the office itself opens it.
const COMPANY_CARD_ID = "dea0ac21";
function demoCompanyCard(member: string, now: number): AskMemberWire[] {
  if (!companySignInReady() || embedMode || sessionContext?.role !== "owner")
    return [];
  return [
    {
      id: COMPANY_CARD_ID,
      agentId: "",
      memberUserId: member,
      prompt:
        "People wait for an owner to let them in\n\nThey tried to sign in with a company account that no member has. The list is also in Settings > Office > Sign-in.",
      createdAt: now - 25 * 60_000,
      updatedAt: now - 25 * 60_000,
      priority: "P2",
      members: [sessionContext.username],
      office: { feature: "company-sign-in", name: "Company sign-in" },
      companyWaitingCard: true,
      companyLines: [true],
    },
  ];
}
// Nobody waits any more.
export function closeDemoCompanyCard(): void {
  if (demoAskEntries().some(({ id }) => id === COMPANY_CARD_ID))
    demoRemoveAsk(COMPANY_CARD_ID, false);
}

function demoAskEntries(): AskMemberWire[] {
  if (demoAsks) return demoAsks;
  const now = Date.now();
  const member = sessionContext?.userId ?? "demo-user";
  const seeded: AskMemberWire[] = [
    {
      id: "dea0ac01",
      agentId: "demo-dev-pm",
      memberUserId: member,
      prompt:
        "Can I move the 2.0 launch from Tuesday to Thursday? The Slack reconnect fix needs two more days in review. Thursday ships it with the fix; Tuesday ships it without.",
      createdAt: now - 2 * 60 * 60_000,
      updatedAt: now - 2 * 60 * 60_000,
      options: ["Move to Thursday", "Keep Tuesday"],
      recommended: "Move to Thursday",
    },
    {
      id: "dea0ac11",
      agentId: "demo-access-review",
      memberUserId: member,
      prompt:
        "Two accounts on the billing system had no sign-in for 90 days. Remove them?",
      createdAt: now - 70 * 60_000,
      updatedAt: now - 70 * 60_000,
      options: ["Remove both", "Keep them"],
      recommended: "Remove both",
    },
    {
      id: "dea0ac16",
      agentId: "demo-trips",
      memberUserId: member,
      prompt:
        "Book the nonstop flights to Lisbon, March 27 to April 4, for 4 people, $2,940 in total? The hold ends tomorrow at 6 PM.",
      createdAt: now - 35 * 60_000,
      updatedAt: now - 35 * 60_000,
      options: ["Book it", "Not yet"],
      recommended: "Book it",
    },
  ];
  demoAsks = [...seeded.filter(demoAgentLive), ...demoCompanyCard(member, now)];
  return demoAsks;
}

// Another member's open ask, for the owner's member select on the Asks tab
// (task a49856f7): Hiking Maps waits on Marco.
let demoOthersAsks: AskAgentWire[] | null = null;

function demoOthersAskEntries(): AskAgentWire[] {
  if (demoOthersAsks) return demoOthersAsks;
  const marco = users.get("marco");
  if (!marco) return [];
  const now = Date.now();
  const seeded: AskAgentWire[] = [
    {
      id: "dea0ac07",
      agentId: "demo-hiking-maps",
      memberUserId: marco.id,
      member: marco.name,
      prompt: "Can I raise the minimum Android version to 12 for 1.4?",
      createdAt: now - 50 * 60_000,
      updatedAt: now - 50 * 60_000,
      options: ["Yes", "Not this release"],
      recommended: "Not this release",
    },
  ];
  demoOthersAsks = seeded.filter(demoAgentLive);
  return demoOthersAsks;
}

// An open ask the viewer answers: their own, or another member's, which the
// viewer answers as an office owner. `other` is set on another member's ask.
function demoFindAsk(
  id: string,
): { entry: AskMemberWire; other: AskAgentWire | null } | null {
  const own = demoAskEntries().find((e) => e.id === id);
  if (own) return { entry: own, other: null };
  const other = demoOthersAskEntries().find((e) => e.id === id);
  return other ? { entry: other, other } : null;
}

// Put a changed ask back in its list and push it, as the server does.
function demoUpdateAsk(other: AskAgentWire | null, next: AskMemberWire) {
  if (other) {
    const entry: AskAgentWire = { ...next, member: other.member };
    demoOthersAsks = demoOthersAskEntries().map((e) =>
      e.id === entry.id ? entry : e,
    );
    shimEmit({ type: "others_ask_upserted", entry });
    return;
  }
  demoAsks = demoAskEntries().map((e) => (e.id === next.id ? next : e));
  shimEmit({ type: "ask_upserted", entry: next });
}

// Close an ask and push its removal, as the server does.
function demoRemoveAsk(id: string, other: boolean) {
  if (other) {
    demoOthersAsks = demoOthersAskEntries().filter((e) => e.id !== id);
    shimEmit({ type: "others_ask_removed", id });
    return;
  }
  demoAsks = demoAskEntries().filter((e) => e.id !== id);
  shimEmit({ type: "ask_removed", id });
}

// The asks: the lists, an answer, a rewrite, a priority.
export function askRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    // asks.list - the viewer's open asks.
    case "GET /api/asks":
      return [...demoAskEntries()];
    // asks.listOthers - other members' open asks, for an owner only.
    case "GET /api/asks/others":
      return sessionContext?.role === "owner"
        ? [...demoOthersAskEntries()]
        : [];
  }
  // asks.simplify / asks.rewrite - mark the ask as waiting for its rewrite
  // and send the member's words, or the fixed ones, to its agent, as the
  // server does. The ask stays open.
  const simplifyMatch = pathname.match(
    /^\/api\/asks\/([^/]+)\/(?:simplify|rewrite)$/,
  );
  if (simplifyMatch && method === "POST") {
    const asked = (body as { text?: unknown } | undefined)?.text;
    const words =
      typeof asked === "string" && asked.trim() !== ""
        ? asked
        : ASK_SIMPLIFY_TEXT;
    const found = demoFindAsk(decodeURIComponent(simplifyMatch[1]));
    if (!found) throw new ApiError(404, "not_found", "No such open ask.");
    const { entry } = found;
    const now = Date.now();
    // At the rule stage (task 1b4dfa91) a rewrite is a change of the rule.
    const ruleChange =
      entry.automateRequest?.answer && entry.step?.kind === "instructions-line"
        ? entry.step.line
        : undefined;
    const automate = demoAutomate(body);
    demoUpdateAsk(found.other, {
      ...entry,
      ...(automate.automate !== undefined
        ? { automateRequest: { at: now, words: automate.automate } }
        : {}),
      simplifyRequestedAt: now,
      updatedAt: now,
    });
    shimEmit({
      type: "log_entry",
      entry: makeLogEntry(entry.agentId, "user_message", words, {
        ask: {
          id: entry.id,
          prompt: entry.prompt,
          simplify: true,
          ...automate,
          ...(ruleChange !== undefined ? { ruleChange } : {}),
        },
      }),
    });
    if (ruleChange !== undefined) demoProposeRule(found.other, entry.id, words);
    demoChatReply(entry.agentId);
    return undefined;
  }
  // asks.runAction: the demo's one step is the rule of "... and automate"
  // (task 1b4dfa91). Apply saves it and the ask closes.
  const actionMatch = pathname.match(/^\/api\/asks\/([^/]+)\/action$/);
  if (actionMatch && method === "POST") {
    const found = demoFindAsk(decodeURIComponent(actionMatch[1]));
    if (!found) throw new ApiError(404, "not_found", "No such open ask.");
    if (found.entry.step?.kind !== "instructions-line")
      throw new ApiError(409, "not_runnable", "This ask has no action to run.");
    demoRemoveAsk(found.entry.id, found.other !== null);
    return undefined;
  }
  // asks.setPriority - the member picks the ask's priority on its card.
  const priorityMatch = pathname.match(/^\/api\/asks\/([^/]+)\/priority$/);
  if (priorityMatch && method === "POST") {
    const found = demoFindAsk(decodeURIComponent(priorityMatch[1]));
    if (!found) throw new ApiError(404, "not_found", "No such open ask.");
    const priority = (body as { priority?: unknown } | undefined)?.priority;
    if (!isValidPriority(priority))
      throw new ApiError(
        422,
        "invalid_priority",
        "priority must be one of P0, P1, P2, P3, P4",
      );
    const { entry } = found;
    if (entry.priority !== priority)
      demoUpdateAsk(found.other, { ...entry, priority });
    return found.other
      ? (demoOthersAskEntries().find((e) => e.id === entry.id) ?? entry)
      : (demoAskEntries().find((e) => e.id === entry.id) ?? entry);
  }
  // asks.simplifyUndo - withdraw the request: clear the mark and tell the
  // agent, as the server does.
  const undoMatch = pathname.match(/^\/api\/asks\/([^/]+)\/simplify\/undo$/);
  if (undoMatch && method === "POST") {
    const found = demoFindAsk(decodeURIComponent(undoMatch[1]));
    if (!found) throw new ApiError(404, "not_found", "No such open ask.");
    const { entry } = found;
    if (entry.simplifyRequestedAt === undefined)
      throw new ApiError(
        409,
        "simplify_not_pending",
        "No rewrite of this ask is waiting.",
      );
    const { simplifyRequestedAt: _, ...rest } = entry;
    // An unanswered automate request goes with it (task 1b4dfa91).
    if (rest.automateRequest && !rest.automateRequest.answer)
      delete rest.automateRequest;
    demoUpdateAsk(found.other, { ...rest, updatedAt: Date.now() });
    shimEmit({
      type: "log_entry",
      entry: makeLogEntry(
        entry.agentId,
        "user_message",
        ASK_SIMPLIFY_UNDO_TEXT,
        { ask: { id: entry.id, prompt: entry.prompt, simplifyUndone: true } },
      ),
    });
    return undefined;
  }
  // asks.reply / asks.dismiss / asks.postpone - close the ask and send the
  // answer to its agent as a member message, as the server does.
  const askMatch = pathname.match(
    /^\/api\/asks\/([^/]+)\/(reply|dismiss|postpone)$/,
  );
  if (askMatch && method === "POST") {
    const found = demoFindAsk(decodeURIComponent(askMatch[1]));
    if (!found) throw new ApiError(404, "not_found", "No such open ask.");
    const { entry } = found;
    const dismissed = askMatch[2] === "dismiss";
    const postponed = askMatch[2] === "postpone";
    const sent = (body as { text?: unknown } | undefined)?.text;
    const typed = typeof sent === "string" ? sent : "";
    // The rule stage (task 1b4dfa91): a dismiss does not want the rule; an
    // answer with automate, or after a "Rewrite and automate", keeps the ask
    // open for its rule.
    const ruleStage = entry.automateRequest?.answer !== undefined;
    const automate = ruleStage
      ? {}
      : (() => {
          const sentWords = demoAutomate(body).automate;
          const words = sentWords ?? entry.automateRequest?.words;
          return words !== undefined ? { automate: words } : {};
        })();
    // A dismiss or a postpone carries the member's note when they typed one.
    const text =
      typed.trim() !== ""
        ? typed
        : dismissed
          ? ASK_DISMISSED_TEXT
          : postponed
            ? ASK_POSTPONED_TEXT
            : typed;
    if (automate.automate !== undefined) {
      const now = Date.now();
      demoUpdateAsk(found.other, {
        ...entry,
        automateRequest: {
          at: now,
          words: automate.automate,
          answer: {
            outcome: dismissed
              ? "dismissed"
              : postponed
                ? "postponed"
                : "replied",
            ...(typed.trim() !== "" ? { text: typed } : {}),
            at: now,
          },
        },
        updatedAt: now,
      });
      demoProposeRule(found.other, entry.id, automate.automate);
    } else demoRemoveAsk(entry.id, found.other !== null);
    shimEmit({
      type: "log_entry",
      entry: makeLogEntry(entry.agentId, "user_message", text, {
        ask: {
          id: entry.id,
          prompt: entry.prompt,
          ...(dismissed ? { dismissed: true } : {}),
          ...(postponed ? { postponed: true } : {}),
          ...automate,
          ...(ruleStage && dismissed ? { ruleDeclined: true } : {}),
        },
      }),
    });
    demoChatReply(entry.agentId);
    return undefined;
  }
  return NO_ROUTE;
}
