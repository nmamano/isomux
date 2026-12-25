// What a voice says of an agent's reply: Speak (ui/components/SpeakButton.tsx)
// and a call (ui/voice-call/active-call.ts).

import { currentRedactor } from "./recording-mode.ts";

// The text as the screen shows it, so recording mode's stand-ins are spoken in
// place of what they hide. "" when only punctuation is left.
export function spokenText(reply: string): string {
  const text = stripMarkdown(reply);
  if (!hasWords(text)) return "";
  return currentRedactor()?.(text) ?? text;
}

// A reply that is only code or images leaves punctuation at most ("." between
// two removed blocks): nothing to read aloud, so Speak is disabled.
export function hasWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** Strip markdown syntax to get plain text for speech */
export function stripMarkdown(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[.*?\]\(.*?\)/g, "")
    .replace(/\[([^\]]*)\]\(.*?\)/g, "$1")
    .replace(/(\*{1,3}|_{1,3})(.*?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/^[-*_]{3,}\s*$/gm, "")
    .replace(/^[\s]*[-*+]\s+/gm, "")
    .replace(/^[\s]*\d+\.\s+/gm, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, " ")
    .trim();
}
