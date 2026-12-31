package com.isomux.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

/** In the test build: a stand-in for Google's Play services. This build has nothing of Google. */
final class PhoneAddress {

    /** The lines that the test reads. */
    private static final String LOG = "TestGoogle";

    private PhoneAddress() {}

    static String get(Context context, String key, String id) throws GoogleAnswer.None {
        Log.i(LOG, "get " + id + " " + key);
        answer(context);
        return GoogleAnswer.endpoint(kept(context).getString("phone", "test-phone-1") + ":" + id, null);
    }

    static void end(Context context, String key, String id) throws GoogleAnswer.None {
        answer(context);
        Log.i(LOG, "end " + id + " " + key);
    }

    private static void answer(Context context) throws GoogleAnswer.None {
        String none = kept(context).getString("google", "answers");
        if (!none.equals("answers")) throw new GoogleAnswer.None(none, "the test");
    }

    /** name: "phone", the name of the phone at Google, or "google", with "answers" or why there is no answer. */
    static void set(Context context, String name, String value) {
        kept(context).edit().putString(name, value).commit();
    }

    private static SharedPreferences kept(Context context) {
        return context.getSharedPreferences("test", Context.MODE_PRIVATE);
    }
}
