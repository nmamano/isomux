// What the person shared to this office from another app of the phone
// (internal-docs/mobile-apps.md, section 7, "Sharing"): the share that waits
// for its agent, and its files, which the app sends in parts.

import { useSyncExternalStore } from "react";
import { MAX_UPLOAD_BYTES } from "../shared/types.ts";
import { post, readAppMessage } from "./app-channel.ts";
import {
  newDraftId,
  uploadDraftFile,
  type DraftAttachmentAction,
} from "./log-view/draft-attachments.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

export interface AppShare {
  id: string;
  text?: string;
  files: { name: string; mime: string; size?: number }[];
}

type ShareAction =
  | DraftAttachmentAction
  | { type: "append_ask_to_draft"; agentId: string; text: string };

const PART_TIMEOUT_MS = 20_000;

// The one that waits for its agent.
let waiting: AppShare | null = null;
// Sent or cancelled: the app says a share again until it hears "share-end".
const taken = new Set<string>();
const listeners = new Set<() => void>();

interface Part {
  offset: number;
  data?: string;
  last?: boolean;
  error?: boolean;
}

// The part that the page waits for.
let asked: {
  id: string;
  file: number;
  offset: number;
  done: (part: Part | null) => void;
} | null = null;
// One share is read after the other.
let line: Promise<void> = Promise.resolve();

function show(share: AppShare | null): void {
  waiting = share;
  for (const listener of [...listeners]) listener();
}

// The app is ours: only what the page does with it needs a check.
readAppMessage("share", (message) => {
  const share = message as unknown as AppShare;
  if (taken.has(share.id) || share.id === waiting?.id) return;
  show({ ...share, files: share.files ?? [] });
});

readAppMessage("share-part", (message) => {
  const { id, file, ...part } = message as unknown as Part & {
    id: string;
    file: number;
  };
  // A second answer to a part that was asked for twice.
  if (id !== asked?.id || file !== asked.file || part.offset !== asked.offset)
    return;
  asked.done(part);
});

export function useAppShare(): AppShare | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
    () => null,
  );
}

export function cancelShare({ id }: AppShare): void {
  take(id);
  end(id);
}

// Puts the share into the agent's draft. The person sends it.
export function shareToAgent(
  dispatch: (action: ShareAction) => void,
  agentId: string,
  { id, text, files }: AppShare,
): void {
  take(id);
  if (text) dispatch({ type: "append_ask_to_draft", agentId, text });
  const items = files.map(({ name, mime, size = 0 }) => {
    const base = {
      id: newDraftId(),
      filename: "",
      originalName: name,
      mediaType: mime,
      size,
    };
    return size > MAX_UPLOAD_BYTES
      ? {
          ...base,
          uploading: false,
          error: { kind: "key", key: "logView.attachTooLarge" } as const,
        }
      : { ...base, uploading: true };
  });
  if (items.length > 0)
    dispatch({ type: "add_draft_attachments", agentId, items });
  line = line.then(async () => {
    for (const [index, item] of items.entries()) {
      if (!item.uploading) continue;
      const parts = await readParts(id, index);
      if (parts)
        uploadDraftFile(
          dispatch,
          agentId,
          item.id,
          new File(parts, item.originalName, { type: item.mediaType }),
        );
      else
        dispatch({
          type: "patch_draft_attachment",
          agentId,
          id: item.id,
          patch: {
            uploading: false,
            error: { kind: "key", key: "logView.attachNotReceived" },
          },
        });
    }
    end(id);
  });
}

function take(id: string): void {
  taken.add(id);
  if (waiting?.id === id) show(null);
}

function end(id: string): void {
  post({ type: "share-end", id });
}

// Each part is a Blob at once: a file of 200 MB as text is too much for the
// page of an iPhone. Null: the app does not have the file, or does not answer.
async function readParts(id: string, file: number): Promise<Blob[] | null> {
  const parts: Blob[] = [];
  let offset = 0;
  for (;;) {
    // Asked twice: a phone that comes back to the app fires the timer first.
    const part =
      (await askPart(id, file, offset)) ?? (await askPart(id, file, offset));
    if (!part || part.error || part.data === undefined) return null;
    const bytes = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0));
    parts.push(new Blob([bytes]));
    offset += bytes.length;
    if (part.last) return parts;
    if (bytes.length === 0) return null;
  }
}

function askPart(
  id: string,
  file: number,
  offset: number,
): Promise<Part | null> {
  return new Promise((resolve) => {
    const done = (part: Part | null) => {
      clearTimeout(timer);
      asked = null;
      resolve(part);
    };
    const timer = setTimeout(done, PART_TIMEOUT_MS, null);
    asked = { id, file, offset, done };
    post({ type: "share-read", id, file, offset });
  });
}

resetBetweenTestFiles(() => {
  asked?.done(null);
  line = Promise.resolve();
  waiting = null;
  taken.clear();
  listeners.clear();
});
