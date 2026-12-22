// The input of a Codex turn.

import { INLINE_IMAGE_TYPES } from "../../../shared/agent-access.ts";
import {
  type AttachmentNotice,
  copyAttachmentsInto,
  formatAttachmentLines,
  resolveAttachmentNotices,
} from "../../attachment-prompt.ts";
import type { AttachmentSpec } from "../types.ts";

// Build the UserInput[] for turn/start from plain text + Isomux attachments.
// Attachments are NEVER inlined (no localImage, no text-file contents) - each
// becomes one path-notice line from the shared attachment convention
// (server/attachment-prompt.ts), identical across backends; the agent opens
// files on demand (view_image for images, shell tools otherwise). This
// wrapper only puts the shared lines into Codex UserInput text items.
// `folder`: at folder and web, each file is copied into the agent's folder
// (copyAttachmentsInto) and the lines name the copies; an image also goes as
// an image item, since read_file reads text and view_image is off.
export function buildCodexUserInput(
  text: string,
  attachments: AttachmentSpec[] | undefined,
  agentId: string,
  belowStandard = false,
  folder: string | null = null,
  // The copies a member's runner made (prepareDelivery), in place of the
  // office's copy into `folder`.
  copies: AttachmentNotice[] | null = null,
): Array<Record<string, unknown>> {
  const inputs: Array<Record<string, unknown>> = [];
  if (text) {
    inputs.push({ type: "text", text, text_elements: [] });
  }
  if (belowStandard && folder !== null) {
    const made =
      copies ?? copyAttachmentsInto(agentId, attachments ?? [], folder);
    const lines = formatAttachmentLines(made);
    if (lines.length > 0)
      inputs.push({ type: "text", text: lines.join("\n"), text_elements: [] });
    for (const copy of made)
      if (INLINE_IMAGE_TYPES.has(copy.mediaType))
        inputs.push({ type: "localImage", path: copy.path });
    if (inputs.length === 0)
      inputs.push({ type: "text", text: "", text_elements: [] });
    return inputs;
  }
  const notices = resolveAttachmentNotices(agentId, attachments ?? []);
  if (belowStandard) {
    // Chat and office have no file tools: an image goes as an image item
    // (Codex reads the file itself), any other file is left out, and no
    // path reaches the model.
    for (const notice of notices)
      if (INLINE_IMAGE_TYPES.has(notice.mediaType))
        inputs.push({ type: "localImage", path: notice.path });
  } else {
    const lines = formatAttachmentLines(notices);
    if (lines.length > 0) {
      inputs.push({
        type: "text",
        text: lines.join("\n"),
        text_elements: [],
      });
    }
  }
  // Keep an ordinary blank send as an explicit user turn. Capacity retries do
  // not use this builder: Codex accepts input: [] as a history continuation.
  if (inputs.length === 0) {
    inputs.push({ type: "text", text: "", text_elements: [] });
  }
  return inputs;
}
