// The conformance block of TokenRelay.tla against the token store: whether an
// agent at each stop may write to a live token, and with which mark
// (apiTokenInboxSenderOf). The table must EQUAL the store's answers in both
// directions. The other calls of the rule (the precondition, the lock, the
// list) are in server/test-support/routes-api-token-relay.test.ts and
// routes-api-token-lock.test.ts.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  _testResetApiTokens,
  API_TOKEN_LOG_DIR,
  apiTokenInboxSenderOf,
  mintApiToken,
  sendApiTokenMessage,
} from "../../server/api-tokens.ts";
import { STATE_ROOT } from "../../server/config.ts";
import { removeStateDir } from "../../server/test-support/temp-state.ts";
import { seedUserRecord } from "../../server/test-support/user-record.ts";
import { AGENT_ACCESS_STOPS } from "../../shared/agent-access.ts";
import { parseConformanceBlock, str } from "../tla-literal.ts";

const NAME = "WRITE_DECISION";
const LIMITS = {
  none: undefined,
  in: { rooms: ["r1"] },
  out: { rooms: ["r2"] },
} as const;

function modelRows(): string[] {
  const table = parseConformanceBlock(
    readFileSync(join(import.meta.dir, "TokenRelay.tla"), "utf8"),
  ).get(NAME);
  if (table?.kind !== "set") throw new Error(`${NAME}: expected a set`);
  return table.items
    .map((row) => {
      if (row.kind !== "seq" || row.items.length !== 6)
        throw new Error(`${NAME}: expected rows of 6`);
      return row.items.map((cell) => str(cell, NAME)).join(" ");
    })
    .sort();
}

describe(`TokenRelay.tla ${NAME}`, () => {
  let unseed: () => void = () => {};
  const clearStore = () => {
    _testResetApiTokens();
    removeStateDir(join(STATE_ROOT, "api-tokens.json"));
    removeStateDir(API_TOKEN_LOG_DIR);
  };
  beforeEach(() => {
    clearStore();
    unseed = seedUserRecord("u1");
  });
  afterEach(() => {
    unseed();
    clearStore();
  });

  it("equals the store's answer at every stop, in both directions", async () => {
    const code: string[] = [];
    for (const [limit, limits] of Object.entries(LIMITS))
      for (const wrote of ["yes", "no"]) {
        const { id } = (
          await mintApiToken({
            userId: "u1",
            name: `${limit} ${wrote}`,
            expiresInDays: null,
            ...(limits ? { limits: { rooms: [...limits.rooms] } } : {}),
          })
        ).apiToken;
        // In a "no" cell the token wrote to another agent.
        const sent = await sendApiTokenMessage(
          id,
          {
            targetAgentId: wrote === "yes" ? "a1" : "a2",
            targetAgentName: "Relay",
            targetRoomName: "Lab",
            text: "x",
          },
          async () => ({ ok: true }),
        );
        expect(sent.ok).toBe(true);
        for (const access of AGENT_ACCESS_STOPS)
          for (const manager of ["same", "other"])
            for (const reach of ["yes", "no"]) {
              const sender = apiTokenInboxSenderOf(
                id,
                {
                  id: "a1",
                  userId: manager === "same" ? "u1" : "u2",
                  roomId: "r1",
                  access,
                  privileged: access === "privileged",
                  name: "Relay",
                  roomName: "Lab",
                },
                () => reach === "yes",
              );
              code.push(
                [
                  access,
                  limit,
                  manager,
                  reach,
                  wrote,
                  sender ? (sender.limited ? "limited" : "plain") : "refused",
                ].join(" "),
              );
            }
      }
    expect(code).toHaveLength(144);
    expect(modelRows()).toEqual(code.sort());
  });
});
