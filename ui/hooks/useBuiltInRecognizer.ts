import { useEffect, useState, useSyncExternalStore } from "react";
import { onShellHello } from "../app-channel.ts";
import { builtInRecognizer, recognizerModel } from "../voice-input.ts";

// builtInRecognizer(), and again when our phone app says hello. Undefined too
// once the recognizer says that it has nothing for the locale.
export function useBuiltInRecognizer(
  locale: string,
): SpeechRecognitionConstructor | undefined {
  const recognizer = useSyncExternalStore(onShellHello, builtInRecognizer);
  const [missing, setMissing] = useState<{
    recognizer: SpeechRecognitionConstructor;
    locale: string;
  } | null>(null);
  useEffect(() => {
    if (!recognizer) return;
    let old = false;
    void recognizerModel(recognizer, locale).then((model) => {
      if (!old) setMissing(model === "missing" ? { recognizer, locale } : null);
    });
    return () => {
      old = true;
    };
  }, [recognizer, locale]);
  return missing?.recognizer === recognizer && missing?.locale === locale
    ? undefined
    : recognizer;
}
