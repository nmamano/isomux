// The conformance block of TokenLog.tla against the token store: one call by
// an agent (inbox) or by a token (send) while a disk fault holds, on the real
// files. The table must EQUAL the store's outcomes in both directions.
//
// <<op, fault, answer, arrivals, heardNow, heardAfterRestart, wroteNow,
// wroteAfterRestart>>: arrivals
// counts what the receiver has after the one call (the log entry a client
// reads, or the send the agent took). The restart reads the api-tokens.json
// that the fault left.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  _testResetApiTokens,
  API_TOKEN_LOG_DIR,
  apiTokenHeardFrom,
  apiTokenWroteTo,
  drainApiTokenInbox,
  enqueueApiTokenInboxMessage,
  mintApiToken,
  sendApiTokenMessage,
} from "../../server/api-tokens.ts";
import { STATE_ROOT } from "../../server/config.ts";
import { removeStateDir } from "../../server/test-support/temp-state.ts";
import {
  TOKEN_LOG_FAULTS,
  withTokenLogFault,
  type TokenLogFault,
} from "../../server/test-support/token-log-faults.ts";
import { seedUserRecord } from "../../server/test-support/user-record.ts";
import { num, parseConformanceBlock, str } from "../tla-literal.ts";

const NAME = "TOKEN_LOG_OUTCOMES";
const OPS = ["inbox", "send"] as const;

function modelRows(): string[] {
  const table = parseConformanceBlock(
    readFileSync(join(import.meta.dir, "TokenLog.tla"), "utf8"),
  ).get(NAME);
  if (table?.kind !== "set") throw new Error(`${NAME}: expected a set`);
  return table.items
    .map((row) => {
      if (row.kind !== "seq" || row.items.length !== 8)
        throw new Error(`${NAME}: expected rows of 8`);
      return row.items
        .map((cell, i) => (i === 3 ? num(cell, NAME) : str(cell, NAME)))
        .join(" ");
    })
    .sort();
}

const yesNo = (value: boolean) => (value ? "yes" : "no");

async function outcome(
  op: (typeof OPS)[number],
  fault: TokenLogFault,
): Promise<string> {
  const { apiToken } = await mintApiToken({
    userId: "u1",
    name: `${op} ${fault}`,
    expiresInDays: null,
    limits: { repliesOnly: true },
  });
  const id = apiToken.id;
  let accepted = 0;
  const { value, error } = await withTokenLogFault<{ ok: boolean }>(
    id,
    fault,
    () =>
      op === "inbox"
        ? enqueueApiTokenInboxMessage({
            tokenId: id,
            text: "x",
            senderAgentId: "a1",
            sender: () => ({ userId: "u1", name: "Worker", roomName: "Lab" }),
          })
        : sendApiTokenMessage(
            id,
            {
              targetAgentId: "a1",
              targetAgentName: "Worker",
              targetRoomName: "Lab",
              text: "x",
            },
            async () => {
              accepted += 1;
              return { ok: true };
            },
          ),
  );
  if (error === null && !value?.ok) throw new Error("the store refused");
  const heardNow = apiTokenHeardFrom(id, "a1");
  const wroteNow = apiTokenWroteTo(id, "a1");
  _testResetApiTokens();
  const heardAfterRestart = apiTokenHeardFrom(id, "a1");
  const wroteAfterRestart = apiTokenWroteTo(id, "a1");
  const entries = (await drainApiTokenInbox(id))!.entries;
  return [
    op,
    fault,
    error === null ? "ok" : "error",
    op === "inbox" ? entries.length : accepted,
    yesNo(heardNow),
    yesNo(heardAfterRestart),
    yesNo(wroteNow),
    yesNo(wroteAfterRestart),
  ].join(" ");
}

describe(`TokenLog.tla ${NAME}`, () => {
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

  it("equals the store's outcome of each call under each fault", async () => {
    const code: string[] = [];
    for (const op of OPS)
      for (const fault of TOKEN_LOG_FAULTS) code.push(await outcome(op, fault));
    expect(modelRows()).toEqual(code.sort());
  });
});
