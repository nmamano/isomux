// The office's voice default as it applies to one member (task d1333d7b):
// session_context, memberVoice.get and the preferences ask read it here.

import type { UserRecord } from "../shared/types.ts";
import {
  officeVoiceFor,
  type VoiceChoice,
  type VoiceProvider,
} from "../shared/voice.ts";
import { loadOfficeVoice } from "./persistence.ts";
import { voiceKeyForUserId } from "./voice-key.ts";

// Empty for a member whose permission pack has no voice (the voice routes
// refuse them), and when their variables cannot be read: never a throw, since
// session_context is the first frame of a connection.
export function officeVoiceForMember(
  user: Pick<UserRecord, "id" | "role" | "pack"> | null | undefined,
): VoiceChoice {
  if (!user) return {};
  if (user.role === "member" && user.pack && user.pack.areas.voice !== "write")
    return {};
  try {
    const office = loadOfficeVoice();
    // The variables are read only for an engine the office picked.
    const usable = (provider: VoiceProvider) =>
      (office.voiceInput === provider || office.voiceOutput === provider) &&
      Boolean(voiceKeyForUserId(user.id, provider)?.key);
    return officeVoiceFor(office, {
      google: usable("google"),
      openai: usable("openai"),
    });
  } catch {
    return {};
  }
}
