package com.isomux.app;

import java.util.List;
import java.util.Locale;
import java.util.MissingResourceException;
import java.util.Set;
import java.util.function.UnaryOperator;

/** A voice of the phone that reads without a network. lang: as a page writes it, "en-US". */
record PhoneVoice(String name, String lang, int quality) {

    /** Google's names for "the voice of this language", which do not say which voice reads then. */
    private static final String ALIAS = "-language";
    private static final Set<String> REFUSED = Set.of("notInstalled", "legacySetLanguageVoice");

    /** Whether the text stays on the phone. features: Voice.getFeatures(), or null. */
    static boolean isOffline(String name, boolean needsNetwork, Set<String> features) {
        if (needsNetwork || name.endsWith(ALIAS)) return false;
        return features == null || features.stream().noneMatch(REFUSED::contains);
    }

    /** Some engines name a language and a country with three letters: eng_USA. */
    static String tag(Locale locale) {
        String language = locale.getLanguage();
        // Mandarin, for which a page says "zh".
        if (language.equals("cmn")) language = "zh";
        if (language.length() == 3)
            language = twoLetters(language, Locale.getISOLanguages(), (two) -> new Locale(two).getISO3Language());
        String country = locale.getCountry();
        if (country.length() == 3)
            country = twoLetters(country, Locale.getISOCountries(), (two) -> new Locale("", two).getISO3Country());
        return new Locale(language, country).toLanguageTag();
    }

    private static String twoLetters(String three, String[] codes, UnaryOperator<String> threeLetters) {
        for (String two : codes) {
            try {
                if (three.equalsIgnoreCase(threeLetters.apply(two))) return two;
            } catch (MissingResourceException ignored) {
                // A code with no three letters.
            }
        }
        return three;
    }

    /** The first one of this region, else of this language. Null: never one language in the voice of another. */
    static PhoneVoice pick(List<PhoneVoice> voices, String lang) {
        for (PhoneVoice voice : voices) if (voice.lang.equalsIgnoreCase(lang)) return voice;
        for (PhoneVoice voice : voices) if (base(voice.lang).equals(base(lang))) return voice;
        return null;
    }

    private static String base(String lang) {
        return lang.split("-", 2)[0].toLowerCase(Locale.ROOT);
    }
}
