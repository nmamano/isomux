// What the viewer's mic and read aloud use (shared/voice.ts resolveVoice): their
// own pick, else the office default that applies to them, else the browser.
// Every page asks here. Null until the member's own record has arrived.

import { useMemo } from "react";
import {
  resolveVoice,
  voiceNameFor,
  type AgentVoiceNames,
  type ResolvedVoice,
  type VoiceNameOf,
  type VoiceProvider,
} from "../../shared/voice.ts";
import { useAppState } from "../store.tsx";
import { useSelfUser } from "./useSelfUser.ts";

export function useVoiceChoice(): ResolvedVoice | null {
  const self = useSelfUser();
  const office = useAppState().sessionContext?.officeVoice;
  return useMemo(() => self && resolveVoice(self, office), [self, office]);
}

// The voice in which the viewer hears an agent on a provider, in the chat and
// in a call: the agent's own, else the viewer's, else the office's.
export function useAgentVoice(): <P extends VoiceProvider>(
  provider: P,
  agentVoices: AgentVoiceNames | undefined,
) => VoiceNameOf<P> {
  const own = useSelfUser()?.voiceName;
  const office = useAppState().sessionContext?.officeVoice?.voiceName;
  return (provider, agentVoices) =>
    voiceNameFor(provider, agentVoices?.[provider], own, office);
}
