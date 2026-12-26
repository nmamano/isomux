// Route table: which routes take a text/plain body (shared/plain-text-form.ts),
// with which query parameters.

import { describe, it, expect } from "bun:test";
import { ALL_ROUTES } from "../routes/table.ts";

describe("route table: plain-text form", () => {
  it("only the one-block-of-text routes take a text/plain body", () => {
    const optedIn = ALL_ROUTES.filter((r) => r.plainText).map((r) => [
      r.opId,
      Object.keys(r.plainText!.params),
    ]);
    expect(optedIn).toEqual([
      ["agents.sendMessage", ["steer", "deliverAt", "clientMessageId"]],
      [
        "agents.createAsk",
        [
          "member",
          "room",
          "page",
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
      [
        "agents.editAsk",
        [
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
      ["asks.reply", []],
      ["messaging.reply", ["channelId", "replyTo", "files"]],
      ["messaging.edit", []],
      ["apiTokenInbox.send", []],
      [
        "asks.appCreate",
        [
          "member",
          "room",
          "page",
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
      [
        "asks.appEdit",
        [
          "link",
          "options",
          "recommended",
          "recommendedTag",
          "recommendedText",
          "automateText",
          "automateScope",
          "priority",
          "commands",
          "editFiles",
          "readFiles",
        ],
      ],
    ]);
  });
});
