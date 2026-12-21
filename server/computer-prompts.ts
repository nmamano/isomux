// Computer prompt cards (task 1557fc23; internal-docs/computer-use.md,
// Prompt): the companion's first-use prompt of an app, also as an ask in the
// Inbox of the computer's member, with the prompt's three answers. The
// office opens and closes the card from the companion's frames
// (computer-service.ts) and sends the member's answer on that computer's own
// socket. The companion takes it once, while that prompt is open; whichever
// answer comes first, at the computer or on the card, wins, and the card
// closes when the companion says the prompt settled.
//
// No agent, app or API token answers, edits, closes or delays a card: the
// answer route admits a member's browser session only, and every other ask
// route refuses a card (409 computer_prompt).

import {
  COMPUTER_PROMPT_ANSWERS,
  type ComputerPromptAnswer,
} from "../shared/computer-protocol.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import type { AskEntry } from "../shared/types.ts";
import type { AskStore } from "./asks.ts";

// Open cards per computer, at most. A prompt past it shows only at the
// computer.
export const COMPUTER_PROMPT_CARDS_MAX = 20;
// The app name on a card, in characters.
export const COMPUTER_PROMPT_APP_MAX = 100;
// The companion's prompt id: 16 random bytes in base64url; a little room.
const PROMPT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// The socket a frame came on: the member and computer the office paired.
export interface ComputerPromptSource {
  member: string;
  computerId: string;
  computerName: string;
}

export interface ComputerPromptDeps {
  asks: AskStore;
  // A live agent the office knows: its name and manager (user id, null for
  // an unowned agent); null when there is no such agent.
  agent(agentId: string): { name: string; managerUserId: string | null } | null;
  memberName(userId: string): string | null;
  // Sends the answer on the live socket of the member's computer. False
  // when that computer has no live socket.
  sendAnswer(
    member: string,
    computerId: string,
    promptId: string,
    answer: ComputerPromptAnswer,
  ): boolean;
  // An agent whose call stopped waiting for the prompt hears how it
  // settled: `line` as an office notice from `member` (in English, as the
  // agent reads it), and `chat` as the system line in its chat.
  notify(agentId: string, member: string, line: string, chat: LogMessage): void;
}

export type ComputerAnswerResult =
  | { ok: true }
  | { ok: false; status: 400 | 404 | 409; code: string; error: string };

export interface ComputerPrompts {
  // A `prompt` frame on a computer's socket: opens its card, when the agent
  // is the computer member's agent and the computer has room for one more.
  opened(source: ComputerPromptSource, frame: unknown): void;
  // A `promptClosed` frame: closes the card and tells the agents that
  // stopped waiting.
  closed(source: ComputerPromptSource, frame: unknown): void;
  // The computer's socket closed, or a new socket replaced it: its cards
  // close with no notice (the companion opens them again once the office
  // lets it in).
  computerGone(computerId: string): void;
  // At boot: no socket is live, so every card closes.
  closeAll(): void;
  // POST /api/asks/:askId/computer-answer, for a signed-in member.
  answer(
    askId: string,
    userId: string,
    answer: unknown,
    updatedAt?: unknown,
  ): ComputerAnswerResult;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isAnswer = (v: unknown): v is ComputerPromptAnswer =>
  COMPUTER_PROMPT_ANSWERS.includes(v as ComputerPromptAnswer);
// Control characters (C0, DEL, C1) would forge lines where the name shows.
const plain = (text: string) =>
  // eslint-disable-next-line no-control-regex -- control characters are what it removes
  text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

// What the agent reads, and its chat line, for each answer.
function told(
  answer: ComputerPromptAnswer,
  names: { member: string; app: string; computer: string },
): { line: string; chat: LogMessage } {
  const { member, app, computer } = names;
  if (answer === "always")
    return {
      line: `${member} always allows ${app} on ${computer}. Try again.`,
      chat: msg("systemEntries.computerPrompt.always", names),
    };
  if (answer === "session")
    return {
      line: `${member} allowed ${app} on ${computer} until restart. Try again.`,
      chat: msg("systemEntries.computerPrompt.session", names),
    };
  return {
    line: `${member} did not allow ${app} on ${computer}.`,
    chat: msg("systemEntries.computerPrompt.deny", names),
  };
}

export function createComputerPrompts(
  deps: ComputerPromptDeps,
): ComputerPrompts {
  const { asks } = deps;
  // Cards whose answer went to the computer: no second answer.
  const sent = new Set<string>();
  const cards = () => asks.listAll().filter((e) => e.computer !== undefined);
  const cardOf = (computerId: string, promptId: string) =>
    cards().find(
      (e) =>
        e.computer!.computerId === computerId &&
        e.computer!.promptId === promptId,
    );
  // The agent, when the office knows it as the member's own.
  const ownAgent = (agentId: unknown, member: string) => {
    if (typeof agentId !== "string") return null;
    const agent = deps.agent(agentId);
    return agent && agent.managerUserId === member ? agent : null;
  };
  const close = (
    entry: AskEntry,
    how: Parameters<AskStore["remove"]>[1],
  ): void => {
    sent.delete(entry.id);
    asks.remove(entry.id, how);
  };

  return {
    opened(source, frame) {
      if (!isRecord(frame) || typeof frame.id !== "string") return;
      if (!PROMPT_ID.test(frame.id)) return;
      if (!isRecord(frame.agent) || !isRecord(frame.app)) return;
      const { name, whole } = frame.app;
      if (typeof name !== "string" || typeof whole !== "boolean") return;
      const agent = ownAgent(frame.agent.id, source.member);
      if (!agent) return;
      if (cardOf(source.computerId, frame.id)) return;
      if (
        cards().filter((e) => e.computer!.computerId === source.computerId)
          .length >= COMPUTER_PROMPT_CARDS_MAX
      )
        return;
      const app = plain(name).trim().slice(0, COMPUTER_PROMPT_APP_MAX);
      const computerName = plain(source.computerName);
      // The card draws its own words from `computer`; this is the text of
      // the history and of a client that does not know the card.
      const prompt = plain(
        `${agent.name} wants to use ${app} on ${computerName}.` +
          (whole
            ? " With this app, the agent can also use every other app and file on this computer."
            : ""),
      );
      asks.create({
        agentId: (frame.agent as { id: string }).id,
        memberUserId: source.member,
        prompt,
        computer: {
          promptId: frame.id,
          computerId: source.computerId,
          computerName,
          app,
          whole,
        },
      });
    },

    closed(source, frame) {
      if (!isRecord(frame) || typeof frame.id !== "string") return;
      const entry = cardOf(source.computerId, frame.id);
      if (!entry) return;
      if (frame.expired === true) {
        close(entry, { outcome: "computer_expired" });
        return;
      }
      const answer = frame.answer;
      if (!isAnswer(answer)) return;
      if (frame.by !== "computer" && frame.by !== "office") return;
      close(entry, {
        outcome: "computer_answered",
        answer,
        ...(frame.by === "office" ? { byUserId: source.member } : {}),
      });
      const waited = Array.isArray(frame.waited) ? frame.waited : [];
      const names = {
        member: deps.memberName(source.member) ?? source.member,
        app: entry.computer!.app,
        computer: entry.computer!.computerName,
      };
      const { line, chat } = told(answer, names);
      for (const agentId of new Set(waited))
        if (ownAgent(agentId, source.member))
          deps.notify(agentId as string, source.member, line, chat);
    },

    computerGone(computerId) {
      for (const entry of cards())
        if (entry.computer!.computerId === computerId)
          close(entry, { outcome: "computer_offline" });
    },

    closeAll() {
      for (const entry of cards())
        close(entry, { outcome: "computer_offline" });
    },

    answer(askId, userId, answer, updatedAt) {
      const entry = asks.get(askId);
      if (!entry?.computer || entry.memberUserId !== userId)
        return {
          ok: false,
          status: 404,
          code: "not_found",
          error: "No such ask.",
        };
      if (!isAnswer(answer))
        return {
          ok: false,
          status: 400,
          code: "invalid_answer",
          error: "answer must be session, always or deny.",
        };
      if (updatedAt !== undefined && updatedAt !== entry.updatedAt)
        return {
          ok: false,
          status: 409,
          code: "ask_changed",
          error: "This ask changed. Read it again.",
        };
      if (sent.has(askId))
        return {
          ok: false,
          status: 409,
          code: "answer_sent",
          error: "Your answer is on its way to the computer.",
        };
      const { computerId, promptId } = entry.computer;
      if (!deps.sendAnswer(userId, computerId, promptId, answer)) {
        close(entry, { outcome: "computer_offline" });
        return {
          ok: false,
          status: 409,
          code: "computer_offline",
          error:
            "The computer is not connected. Answer the prompt on the computer.",
        };
      }
      sent.add(askId);
      return { ok: true };
    },
  };
}

export function isComputerPrompt(entry: AskEntry): boolean {
  return entry.computer !== undefined;
}
