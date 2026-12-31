package com.isomux.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.HashSet;
import java.util.Set;

/** The offices where the person agreed to who gets their voice. */
final class VoiceConsent {

    private static final String OFFICES = "voiceOffices";

    private VoiceConsent() {}

    static boolean has(Context context, Origin origin) {
        return offices(context).contains(origin.text());
    }

    static void give(Context context, Origin origin) {
        Set<String> offices = offices(context);
        offices.add(origin.text());
        store(context, offices);
    }

    static void forget(Context context, Origin origin) {
        Set<String> offices = offices(context);
        if (offices.remove(origin.text())) store(context, offices);
    }

    private static SharedPreferences kept(Context context) {
        return context.getSharedPreferences("office", Context.MODE_PRIVATE);
    }

    /** A copy: the set that Android gives must not change. */
    private static Set<String> offices(Context context) {
        return new HashSet<>(kept(context).getStringSet(OFFICES, Set.of()));
    }

    private static void store(Context context, Set<String> offices) {
        kept(context).edit().putStringSet(OFFICES, offices).apply();
    }
}
