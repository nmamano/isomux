// What the viewer's mic and read aloud use (shared/voice.ts resolveVoice): their
// own pick, else the office default that applies to them, else the browser.
// Every page asks here. Null until the member's own record has arrived.

import { useMemo } from "react";
import { resolveVoice, type ResolvedVoice } from "../../shared/voice.ts";
import { useAppState } from "../store.tsx";
import { useSelfUser } from "./useSelfUser.ts";

export function useVoiceChoice(): ResolvedVoice | null {
  const self = useSelfUser();
  const office = useAppState().sessionContext?.officeVoice;
  return useMemo(() => self && resolveVoice(self, office), [self, office]);
}
