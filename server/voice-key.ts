// The keys that the mic (Google or OpenAI, tasks 4481e64b and 29f0c0b1) and
// read aloud (Google) spend. The provider's voice key first, then its general key
// (VOICE_KEY_NAMES in shared/voice.ts), each read from the merged
// env the caller's agents get (buildEnvForUserId: member over office over the
// server's own env). The first name that is set decides. An unowned caller
// (userId null) gets the office and server layers, as its agents do. A secret
// source has no usable value here: the env holds the proxy's placeholder,
// which only the secret proxy swaps.

import type { EnvVariableSource } from "../shared/types.ts";
import {
  VOICE_KEY_NAMES,
  type VoiceKeyName,
  type VoiceKeyStatus,
  type VoiceProvider,
  type VoiceStatusRes,
  voiceKeySourceUsable,
} from "../shared/voice.ts";
import { officeAgentHost } from "./agent-host.ts";
import { buildEnvForUserId, envSourceForUserId } from "./env-loader.ts";

export interface VoiceKey {
  name: VoiceKeyName;
  source: EnvVariableSource;
  // Null when the source is a secret.
  key: string | null;
}

export function voiceKeyForUserId(
  userId: string | null | undefined,
  provider: VoiceProvider,
): VoiceKey | null {
  const env = buildEnvForUserId(userId) ?? officeAgentHost().baseEnv();
  for (const name of VOICE_KEY_NAMES[provider]) {
    const value = env[name];
    if (!value) continue;
    const source = envSourceForUserId(userId, name) ?? "server";
    return { name, source, key: voiceKeySourceUsable(source) ? value : null };
  }
  return null;
}

// Where each provider's key comes from, never a value (voice.status).
export function voiceKeyStatus(
  userId: string | null | undefined,
): VoiceStatusRes {
  const of = (provider: VoiceProvider): VoiceKeyStatus | null => {
    const found = voiceKeyForUserId(userId, provider);
    return found && { source: found.source, name: found.name };
  };
  return { keys: { openai: of("openai"), google: of("google") } };
}
