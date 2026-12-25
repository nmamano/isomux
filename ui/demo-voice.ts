// The demo's voice settings: a member's choices (memberVoice.*), kept on the
// user record, and the office's default (officeVoice.*). The demo has no voice
// key, so the default reaches no member, as in an office without one.

import {
  changedVoice,
  resolveVoice,
  type VoiceChange,
  type VoiceChoice,
  type VoiceStatusRes,
} from "../shared/voice.ts";
import type {
  MemberVoiceRes,
  OfficeVoiceRes,
} from "../shared/contract-shapes.ts";
import type { UserRecord } from "../shared/types.ts";

export const DEMO_VOICE_KEYS: VoiceStatusRes = {
  keys: { openai: null, google: null },
};

let officeVoice: VoiceChoice = {};

export function demoOfficeVoice(): OfficeVoiceRes {
  return {
    voiceInput: officeVoice.voiceInput ?? "browser",
    voiceOutput: officeVoice.voiceOutput ?? "browser",
    voiceName: officeVoice.voiceName ?? null,
    ...DEMO_VOICE_KEYS,
  };
}

export function setDemoOfficeVoice(change: VoiceChange): void {
  const next = changedVoice(officeVoice, change);
  if (next.voiceInput === "browser") delete next.voiceInput;
  if (next.voiceOutput === "browser") delete next.voiceOutput;
  officeVoice = next;
}

export function demoMemberVoice(user: UserRecord): MemberVoiceRes {
  return {
    ...resolveVoice(user, undefined),
    picked: {
      voiceInput: user.voiceInput ?? null,
      voiceOutput: user.voiceOutput ?? null,
      voiceName: user.voiceName ?? null,
    },
    office: {},
    ...DEMO_VOICE_KEYS,
  };
}

// The record after a change of its voice choices; null clears one.
export function withDemoVoice(
  user: UserRecord,
  change: VoiceChange,
): UserRecord {
  const { voiceInput: _i, voiceOutput: _o, voiceName: _n, ...rest } = user;
  return { ...rest, ...changedVoice(user, change) };
}
