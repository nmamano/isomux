// The browser's own voices: Speak (ui/components/SpeakButton.tsx) and a call
// (ui/voice-call/speaker.ts).

/** "es-ES" -> "es". Voices are matched on the language, not the region: a
 *  Mexican Spanish voice reading Spanish is fine; an English one is not. */
function baseLanguage(locale: string): string {
  return locale.split("-")[0].toLowerCase();
}

// Best voice for a locale, or undefined when the device has none for that
// LANGUAGE. Exact-region matches are preferred, then any voice of the same
// language; within each, Google voices first (they're the good ones on Chrome)
// and then the browser's own default.
export function pickVoice(
  voices: SpeechSynthesisVoice[],
  locale: string,
): SpeechSynthesisVoice | undefined {
  const base = baseLanguage(locale);
  const sameLanguage = voices.filter((v) => baseLanguage(v.lang) === base);
  if (sameLanguage.length === 0) return undefined;
  const exact = sameLanguage.filter(
    (v) => v.lang.replace("_", "-").toLowerCase() === locale.toLowerCase(),
  );
  const best = (pool: SpeechSynthesisVoice[]) =>
    pool.find((v) => /google/i.test(v.name)) ??
    pool.find((v) => v.default) ??
    pool[0];
  return best(exact) ?? best(sameLanguage);
}
