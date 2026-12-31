import { useSyncExternalStore } from "react";
import { onShellHello } from "../app-channel.ts";
import { builtInRecognizer } from "../voice-input.ts";

// builtInRecognizer(), and again when our phone app says hello.
export function useBuiltInRecognizer():
  SpeechRecognitionConstructor | undefined {
  return useSyncExternalStore(onShellHello, builtInRecognizer);
}
