// The inbound rules, on a fake transport: a stray chat reaches no agent, a
// repeated update reaches it once, a tap is always answered, and an attachment
// is named in the text.

import { describe, expect, test } from "bun:test";
import type { TelegramChatSeen, TelegramRoute } from "../../shared/telegram.ts";
import {
  createTelegramInbound,
  renderMessage,
  renderTapAnswer,
  updateKey,
} from "./inbound.ts";
import type { TelegramUpdate } from "./api.ts";

const ROUTE: TelegramRoute = {
  id: "r1",
  chat: "783915467",
  name: "Dmitri",
  agentId: "agent-1",
  createdAt: 1,
};

function harness(routes: TelegramRoute[] = [ROUTE]) {
  const delivered: { route: TelegramRoute; text: string }[] = [];
  const seen = new Set<string>();
  const answers: string[] = [];
  const chats: TelegramChatSeen[] = [];
  const saved: string[] = [];
  const inbound = createTelegramInbound({
    route: (chat) => routes.find((row) => row.chat === chat) ?? null,
    seen: { has: (id) => seen.has(id), add: (id) => seen.add(id) },
    deliver: (route, text) => {
      delivered.push({ route, text });
      return true;
    },
    rememberChat: (chat) => chats.push(chat),
    answerTap: (id, text) => {
      answers.push(`${id}:${text}`);
    },
    saveAttachment: (fileId) => {
      saved.push(fileId);
      return `/tmp/${fileId}`;
    },
    now: () => 1_000,
  });
  return { inbound, delivered, answers, chats, saved };
}

function textUpdate(
  chatId: number,
  text: string,
  messageId = 1,
  updateId = 1,
): TelegramUpdate {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1,
      chat: { id: chatId, type: "private" },
      from: { id: 1, is_bot: false, first_name: "Dmitri" },
      text,
    },
  };
}

describe("createTelegramInbound", () => {
  test("a routed chat reaches its agent once, with the app on the label", async () => {
    const h = harness();
    const result = await h.inbound.handle([
      textUpdate(783915467, "hello", 10, 10),
      textUpdate(783915467, "hello", 10, 10),
    ]);
    expect(result.delivered).toBe(1);
    expect(result.ignored).toBe(1);
    expect(h.delivered[0]?.text).toContain('[Telegram "Dmitri"]');
    expect(h.delivered[0]?.text).toContain("hello");
  });

  test("a stranger's chat is remembered but delivers nothing", async () => {
    const h = harness();
    const result = await h.inbound.handle([textUpdate(999, "let me in")]);
    expect(result.delivered).toBe(0);
    expect(h.delivered).toHaveLength(0);
    expect(h.chats[0]).toMatchObject({ chat: "999", type: "private" });
  });

  test("a dead row delivers nothing", async () => {
    const h = harness([{ ...ROUTE, dead: true }]);
    const result = await h.inbound.handle([textUpdate(783915467, "hi")]);
    expect(result.delivered).toBe(0);
  });

  test("a tap is answered even when the card is gone", async () => {
    const h = harness();
    const result = await h.inbound.handle([
      {
        update_id: 3,
        callback_query: {
          id: "cb-1",
          from: { id: 1, is_bot: false, first_name: "Dmitri" },
          data: "a:deadbeef:2",
          message: {
            message_id: 4,
            date: 1,
            chat: { id: 783915467, type: "private" },
            text: "DECISION — Ship it?",
          },
        },
      },
    ]);
    expect(result.answeredTaps).toBe(1);
    expect(h.answers[0]).toBe(
      "cb-1:That card expired — reply with a number.",
    );
    expect(h.delivered[0]?.text).toContain("DECISION ANSWER");
  });

  test("a tap the office can resolve records the option", async () => {
    const seen = new Set<string>();
    const answers: string[] = [];
    const delivered: string[] = [];
    const inbound = createTelegramInbound({
      route: () => ROUTE,
      seen: { has: (id) => seen.has(id), add: (id) => seen.add(id) },
      deliver: (_route, text) => {
        delivered.push(text);
        return true;
      },
      rememberChat: () => {},
      answerTap: (_id, text) => {
        answers.push(text);
      },
      resolveTap: (data) =>
        data === "a:abcd:2" ? { prompt: "Ship it?", option: "Yes" } : null,
      saveAttachment: () => null,
      now: () => 1_000,
    });
    await inbound.handle([
      {
        update_id: 5,
        callback_query: {
          id: "cb-2",
          from: { id: 1, is_bot: false, first_name: "Dmitri" },
          data: "a:abcd:2",
          message: {
            message_id: 4,
            date: 1,
            chat: { id: 783915467, type: "private" },
            text: "DECISION — Ship it?",
          },
        },
      },
    ]);
    expect(answers).toEqual(["Recorded: Yes"]);
    expect(delivered[0]).toBe("DECISION ANSWER — Ship it?\n→ Yes");
  });

  test("an attachment is downloaded and named in the text", async () => {
    const h = harness();
    await h.inbound.handle([
      {
        update_id: 6,
        message: {
          message_id: 6,
          date: 1,
          chat: { id: 783915467, type: "private" },
          from: { id: 1, is_bot: false, first_name: "Dmitri" },
          caption: "the screenshot",
          photo: [{ file_id: "photo-1" }],
        },
      },
    ]);
    expect(h.saved).toEqual(["photo-1"]);
    expect(h.delivered[0]?.text).toContain("[attachment: /tmp/photo-1]");
    expect(h.delivered[0]?.text).toContain("the screenshot");
  });

  test("the bot's own messages never come back to the agent", async () => {
    const h = harness();
    const update: TelegramUpdate = {
      update_id: 7,
      message: {
        message_id: 7,
        date: 1,
        chat: { id: 783915467, type: "private" },
        from: { id: 2, is_bot: true, first_name: "Bot" },
        text: "sent by the bot",
      },
    };
    expect((await h.inbound.handle([update])).delivered).toBe(0);
  });
});

describe("updateKey", () => {
  test("separates a message, an edit and a tap", () => {
    const message = textUpdate(1, "x", 3, 9);
    expect(updateKey(message)).toBe("m:1:3");
    expect(
      updateKey({ update_id: 9, edited_message: message.message }),
    ).toBe("e:1:3");
    expect(
      updateKey({
        update_id: 9,
        callback_query: { id: "cb", from: { id: 1, is_bot: false, first_name: "D" } },
      }),
    ).toBe("c:cb");
  });
});

describe("renderMessage", () => {
  test("marks an edit and keeps the text", () => {
    const text = renderMessage(
      "telegram",
      ROUTE,
      {
        message_id: 1,
        date: 1,
        chat: { id: 1, type: "private" },
        text: "fixed typo",
      },
      null,
      true,
    );
    expect(text).toContain("fixed typo");
    expect(text).toContain("(edited by the sender)");
  });

  test("an empty message still says something", () => {
    expect(
      renderMessage(
        "telegram",
        ROUTE,
        { message_id: 1, date: 1, chat: { id: 1, type: "private" } },
        null,
      ),
    ).toContain("no readable content");
  });
});

describe("renderTapAnswer", () => {
  test("names the option, or says expired", () => {
    expect(renderTapAnswer("Yes")).toBe("Recorded: Yes");
    expect(renderTapAnswer(null)).toContain("expired");
  });
});
