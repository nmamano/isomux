// Test support: the office's Telegram API client replaced by a fake, so a
// poll loop the office starts (telegramSupervisor.boot) reaches nothing.
// getUpdates hands out the queued batch once, and holds a poll with none
// open until a batch is queued or the loop aborts it; the calls are
// recorded.

import { spyOn } from "bun:test";
import * as telegramApi from "../telegram/api.ts";
import type { TelegramUpdate } from "../telegram/api.ts";

export interface FakeTelegramApi {
  // Updates for the next poll.
  queue(updates: TelegramUpdate[]): void;
  // The polls made so far.
  polls(): number;
  // Whether the last queued batch went out and the loop polled again after
  // it: the batch is handled.
  handled(): boolean;
  // The file ids asked for (a saved attachment).
  files: string[];
  // From now on no download ends.
  holdDownloads(): void;
  restore(): void;
}

export function fakeTelegramApi(): FakeTelegramApi {
  let pending: TelegramUpdate[] = [];
  let polls = 0;
  let held = false;
  const files: string[] = [];
  // The open poll, answered by the next queue.
  let open: ((updates: TelegramUpdate[]) => void) | null = null;
  // The poll that carried the last batch.
  let carriedBy = 0;
  const spy = spyOn(telegramApi, "createTelegramApi").mockImplementation(
    () => ({
      getMe: async () => ({
        id: 555000111,
        is_bot: true,
        first_name: "Office",
      }),
      getUpdates: (_offset, _seconds, signal) => {
        polls += 1;
        if (pending.length > 0) {
          const batch = pending;
          pending = [];
          carriedBy = polls;
          return Promise.resolve(batch);
        }
        return new Promise((resolve) => {
          if (signal?.aborted) return resolve([]);
          open = resolve;
          signal?.addEventListener("abort", () => {
            if (open === resolve) open = null;
            resolve([]);
          });
        });
      },
      sendMessage: async () => ({ messageId: 1, messageIds: [1] }),
      sendFiles: async () => ({ messageId: 1, messageIds: [1] }),
      editMessage: async () => {},
      deleteMessages: async () => {},
      getFile: async (fileId) => {
        files.push(fileId);
        return { file_id: fileId, file_path: `documents/${fileId}.txt` };
      },
      downloadFile: async () =>
        held
          ? new Promise<never>(() => {})
          : new TextEncoder().encode("file body"),
    }),
  );
  return {
    queue(updates) {
      const answer = open;
      open = null;
      if (answer) {
        carriedBy = polls;
        answer(updates);
      } else pending = [...pending, ...updates];
    },
    polls: () => polls,
    handled: () => pending.length === 0 && carriedBy > 0 && polls > carriedBy,
    files,
    holdDownloads: () => {
      held = true;
    },
    restore: () => spy.mockRestore(),
  };
}
