// An ask as each reader gets it: the member's row, the agent's row, and the note
// a reply brings to the agent.

import { defuseFileMentions } from "../shared/identity.ts";
import { officeAskLink } from "./office-ask-links.ts";
import { renewalPrefixOf } from "./sign-in-link-key.ts";
import { unknownEmailCardKeyOf } from "./unknown-email-key.ts";
import { isPausedCard, isWaitingCard } from "./company-sign-in/card-keys.ts";
import type {
  AppOsUserReach,
  AskEntry,
  AskMemberWire,
  AskRef,
  AskAutomateRuleWire,
  AskPage,
  AskPageWire,
  McpSignInWire,
} from "../shared/types.ts";
import type { AskAgentWire } from "../shared/contract-shapes.ts";
import { MCP_SIGN_IN_OFFICE } from "./mcp-sign-in-lost.ts";
import { ringsNobody } from "./asks.ts";
import {
  type AskAudienceDeps,
  askMemberIds,
  askAutomateRule,
} from "./ask-audience.ts";

// The entry without its opening session, which is for the reply note only, and
// without the ids of its answers' tries, which are the server's; with everyone
// it is for now by name (task 9461c464). `readerId`: the member who reads the
// row; absent for an agent's row.
export function askMemberWire(
  {
    sessionId: _session,
    answering: _mark,
    lastAnswer: _try,
    page,
    ...entry
  }: AskEntry,
  memberName: (userId: string) => string | null,
  audience: AskAudienceDeps,
  readerId?: string | null,
): AskMemberWire {
  const renewal = renewalPrefixOf({ office: entry.office, page });
  const officeLink = officeAskLink({ office: entry.office, page });
  return {
    ...entry,
    messaging: entry.messaging && messagingWire(entry.messaging),
    // On the wire only: isAskEntry refuses a stored link on an ask with no
    // agent, and an older release sets the whole asks file aside for one.
    ...(officeLink !== null ? { link: officeLink } : {}),
    members: askMemberIds(entry, audience).map(
      (userId) => memberName(userId) ?? userId,
    ),
    ...(page && !ringsNobody({ page })
      ? { page: askPageWire(page, memberName) }
      : {}),
    ...(renewal !== null
      ? { signInLinkRenewal: { tokenPrefix: renewal } }
      : {}),
    ...(unknownEmailCardKeyOf({ office: entry.office, page }) !== null
      ? { unknownEmailCard: true as const }
      : {}),
    ...(isPausedCard({ office: entry.office, page })
      ? { companyPausedCard: true as const }
      : {}),
    ...(isWaitingCard({ office: entry.office, page })
      ? { companyWaitingCard: true as const }
      : {}),
    ...companyLinesWire({ office: entry.office, page }, audience, readerId),
    ...mcpSignInsWire(entry, audience),
    ...automateRuleWire(entry, memberName, audience),
    ...appOsUserWire(entry, audience, readerId),
  };
}

// Without the ids of tries, the arguments for Google, the member's words of an
// earlier press and the app's own state: the state is half of an approval.
function messagingWire({
  sendTryId: _try,
  email: _args,
  memberAdded: _added,
  question,
  ...messaging
}: NonNullable<AskEntry["messaging"]>): AskMemberWire["messaging"] {
  return question
    ? {
        ...messaging,
        question: {
          title: question.title,
          text: question.text,
          choices: question.choices,
        },
      }
    : messaging;
}

// The lines of the list on an owners' card of company sign-in. Only an office
// owner reads them: they say how many members are paused.
function companyLinesWire(
  entry: Pick<AskEntry, "office" | "page">,
  audience: AskAudienceDeps,
  readerId: string | null | undefined,
): { companyLines?: boolean[] } {
  const card = isPausedCard(entry)
    ? "paused"
    : isWaitingCard(entry)
      ? "waiting"
      : null;
  if (!card || !readerId || !audience.isOfficeOwner(readerId)) return {};
  const companyLines = audience.companyLines?.(card);
  return companyLines?.length ? { companyLines } : {};
}

// The servers of a card for lost MCP sign-ins.
function mcpSignInsWire(
  { office, memberUserId }: Pick<AskEntry, "office" | "memberUserId">,
  audience: AskAudienceDeps,
): { mcpSignIns?: McpSignInWire[] } {
  if (office?.feature !== MCP_SIGN_IN_OFFICE.feature || !memberUserId)
    return {};
  const mcpSignIns = audience.mcpSignInsOf?.(memberUserId) ?? [];
  return mcpSignIns.length > 0 ? { mcpSignIns } : {};
}

// What a break-out from the sandbox reaches, with the ask that opens the app.
// Only an office owner reads it: it can tell who shares an OS user.
function appOsUserWire(
  { step }: Pick<AskEntry, "step">,
  audience: AskAudienceDeps,
  readerId: string | null | undefined,
): { appOsUser?: AppOsUserReach } {
  if (step?.kind !== "app-public") return {};
  if (!readerId || !audience.isOfficeOwner(readerId)) return {};
  const appOsUser = audience.appOsUser?.(step.name, step.appCreatedAt);
  return appOsUser ? { appOsUser } : {};
}

// The suggested rule as the card offers it (task 4898c572): the target now
// and who among the ask's members may write there.
function automateRuleWire(
  entry: AskEntry,
  memberName: (userId: string) => string | null,
  audience: AskAudienceDeps,
): { automateRule?: AskAutomateRuleWire } {
  const rule = askAutomateRule(entry, audience);
  if (!rule) return {};
  const can = audience.canWriteInstructions;
  const savers = can
    ? askMemberIds(entry, audience)
        .filter((userId) => can(userId, rule.scope, rule.targetId))
        .map((userId) => memberName(userId) ?? userId)
    : [];
  return {
    automateRule: { scope: rule.scope, targetId: rule.targetId, savers },
  };
}

// A paged ask's alarm on the wire: who acked by name, never the send records.
function askPageWire(
  page: AskPage,
  memberName: (userId: string) => string | null,
): AskPageWire {
  return {
    state: page.state,
    ...(page.pageId !== undefined ? { pageId: page.pageId } : {}),
    // "" is a migrated ack by no member: no name.
    ...(page.ackedByUserId !== undefined
      ? {
          ackedBy:
            page.ackedByUserId === "" ? null : memberName(page.ackedByUserId),
        }
      : {}),
    ...(page.ackedAt !== undefined ? { ackedAt: page.ackedAt } : {}),
  };
}

// The member wire with the member it is for, by name as they are now (their
// id when the record is gone): the first of `members`, else the stored one
// (a room ask open for nobody now). An office secret request names its one
// owner on the request, or no member when it is for every owner.
export function askAgentWire(
  entry: AskEntry,
  memberName: (userId: string) => string | null,
  audience: AskAudienceDeps,
  readerId?: string | null,
): AskAgentWire {
  const wire = askMemberWire(entry, memberName, audience, readerId);
  const userId = entry.memberUserId ?? entry.secret?.answerUserId;
  return {
    ...wire,
    member:
      wire.members?.[0] ??
      (userId === undefined ? null : (memberName(userId) ?? userId)),
  };
}

// The bracket the agent reads before the member's words. The reply can reach a
// later session (after a clear, a handoff or /wrap-session) that never saw the
// question, so the note quotes the whole prompt and, when the session that
// opened the ask is not the current one, names it for a log search. An ask an
// app opened names the app, so the agent knows it did not ask it. A rewrite
// request keeps the ask open: the agent rewrites it in place. The prompt
// quoted here is not the member's typing, so its file mentions are defused.
export function askReplyNote(
  ref: AskRef,
  currentSessionId: string | null = null,
): string {
  return defuseFileMentions(askReplyNoteText(ref, currentSessionId));
}

function askReplyNoteText(
  ref: AskRef,
  currentSessionId: string | null,
): string {
  const note = answerNoteText(ref, currentSessionId);
  // The agent's suggested rule, saved with the answer (task 4898c572).
  if (ref.ruleSaved !== undefined) {
    const where =
      ref.ruleSaved.scope === "room"
        ? "your room's"
        : ref.ruleSaved.scope === "member"
          ? "your manager's"
          : "your";
    return `${note}[The member saved your suggested rule in ${where} instructions: ${JSON.stringify(ref.ruleSaved.line.trim())}] `;
  }
  // "... and automate" (task 33891b5b): a second note after the answer's,
  // with the member's words for the rule, or none for the agent to propose.
  if (ref.automate === undefined) return note;
  // The rule goes into the same ask, after the answer (task 1b4dfa91).
  const rule = ref.automate.trim();
  const then = ref.simplify
    ? "First rewrite the ask; add the rule to it after the member answers it"
    : "First act on this answer, then edit this ask with only a step: kind instructions-line, scope agent, room or member, and line, the rule in one line";
  return `${note}[Automate asks like this${rule === "" ? "; propose the rule" : `: ${JSON.stringify(rule)}`}. ${then}] `;
}

function answerNoteText(ref: AskRef, currentSessionId: string | null): string {
  const from =
    ref.sessionId && ref.sessionId !== currentSessionId
      ? ` (opened in session ${ref.sessionId})`
      : "";
  const quoted = JSON.stringify(ref.prompt.trim());
  const whose = ref.app ? `app ${ref.app.name}'s` : "your";
  // A rewrite request, bare or in the member's words (task 1466ea8b): the
  // note asks for an edit, so typed words are not read as an answer.
  // The rule stage (task 1b4dfa91): the member asks for a change of the
  // rule, or does not want it. The question is answered already.
  if (ref.simplify && ref.ruleChange !== undefined)
    return `[Change the rule proposed on ${whose} ask ${ref.id}${from} in place: ${JSON.stringify(ref.ruleChange.trim())}] `;
  if (ref.dismissed && ref.ruleDeclined)
    return `[Rule not wanted for ${whose} ask ${ref.id}${from}, now closed: ${quoted}] `;
  if (ref.simplify)
    return `[Rewrite ${whose} ask ${ref.id}${from} in place, as asked here; do not answer in chat or open a new ask in its place: ${quoted}] `;
  if (ref.postponed)
    return `[Postponed ${whose} ask ${ref.id}${from}, now closed: ${quoted}] `;
  if (ref.simplifyUndone)
    return `[Simplify request withdrawn for ${whose} ask ${ref.id}${from}: ${quoted}] `;
  const verb = ref.dismissed ? "Dismissed" : "Reply to";
  return `[${verb} ${whose} ask ${ref.id}${from}: ${quoted}] `;
}
