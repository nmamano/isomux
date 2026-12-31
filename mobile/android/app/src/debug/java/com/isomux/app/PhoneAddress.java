package com.isomux.app;

import android.content.Context;

/** In the test build: a stand-in for Google, and the relay on the test computer. This build has nothing of Google. */
final class PhoneAddress {

    static final String RELAY = "http://localhost:4176";

    private PhoneAddress() {}

    static String get(Context context) {
        return context.getSharedPreferences("test", Context.MODE_PRIVATE).getString("phone", "test-phone-1");
    }

    static void set(Context context, String phone) {
        context.getSharedPreferences("test", Context.MODE_PRIVATE).edit().putString("phone", phone).commit();
    }

    static void end(Context context) {}
}
