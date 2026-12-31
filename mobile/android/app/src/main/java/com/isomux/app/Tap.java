package com.isomux.app;

import android.os.Handler;
import android.os.Looper;

/**
 * The notification that the person tapped last, or what they shared last (then path is null, and
 * office too when the app has none), until a screen takes it. Kept
 * only in memory: Android gives an old intent again, and an old tap must not
 * open anything. Call it on the main thread.
 */
record Tap(Origin office, String path) {

    private static Tap waiting;
    /** The screen of ours that shows now. */
    private static Runnable screen;

    static void put(Tap tap) {
        waiting = tap;
        tell();
    }

    /** Null when there is none. */
    static Tap take() {
        Tap taken = waiting;
        waiting = null;
        return taken;
    }

    /** onTap hears of a tap that waits, also of one from before. */
    static void show(Runnable onTap) {
        screen = onTap;
        tell();
    }

    static void hide(Runnable onTap) {
        if (screen == onTap) screen = null;
    }

    private static void tell() {
        if (waiting == null || screen == null) return;
        new Handler(Looper.getMainLooper()).post(() -> {
            if (waiting != null && screen != null) screen.run();
        });
    }
}
