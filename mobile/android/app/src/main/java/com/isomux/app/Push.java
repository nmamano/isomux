package com.isomux.app;

import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.FutureTask;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The registrations for notifications: at Google, and what the page hears of them
 * (internal-docs/mobile-apps.md, section 7). Call it on the main thread, but
 * onMessage on another one.
 */
final class Push {

    /** How long a page waits for Google. */
    private static final long PATIENCE_MS = 20_000;
    private static final long LOOK_AGAIN_MS = 24L * 60 * 60 * 1000;

    /** All that speaks with Google, one after the other. */
    private static final ExecutorService LINE = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    /** The key for which each office is to be on, by its origin. "Off" takes it out. */
    private static final Map<String, String> wanted = new HashMap<>();
    private static Origin open;
    private static Runnable onNewAddress;
    /** When Google was last asked about every address, or null. */
    private static volatile Long looked;

    private Push() {}

    /** listener: the page of this office, which is open now, has an old address. */
    static void listen(Origin office, Runnable listener) {
        open = office;
        onNewAddress = listener;
    }

    static void stopListening(Runnable listener) {
        if (onNewAddress != listener) return;
        open = null;
        onNewAddress = null;
    }

    /** Whether the office has a registration. One for another key goes: the office has new keys. */
    static boolean isOn(Context context, Origin office, String key) {
        PushStore.Registration here = PushStore.get(context, office);
        if (here == null) return false;
        if (here.key().equals(key)) return true;
        turnOff(context, office);
        return false;
    }

    /** done hears null or why not (GoogleAnswer), once, on the main thread. */
    static void turnOn(Context activity, Origin office, String key, Consumer<String> done) {
        Context context = activity.getApplicationContext();
        wanted.put(office.text(), key);
        var once = new Object() {
            boolean said;

            void say(String whyNot) {
                if (said) return;
                said = true;
                done.accept(whyNot);
            }
        };
        MAIN.postDelayed(() -> once.say(GoogleAnswer.NO_ANSWER), PATIENCE_MS);
        LINE.execute(() -> {
            String whyNot = register(context, office, key);
            MAIN.post(() -> once.say(whyNot));
        });
    }

    /** One that comes after the page heard "failed" stays: the next "on" finds it. */
    private static String register(Context context, Origin office, String key) {
        PushStore.Registration here = PushStore.get(context, office);
        if (here != null && here.key().equals(key)) return null;
        byte[] random = new byte[16];
        new SecureRandom().nextBytes(random);
        // A new one each time: right after an end, Google refused messages for the same one.
        String id = PushKeys.text(random);
        try {
            String endpoint = PhoneAddress.get(context, key, id);
            var made = new PushStore.Registration(office.text(), key, id, PushKeys.make(), endpoint);
            boolean kept = onMain(() -> {
                if (!key.equals(wanted.get(office.text()))) return false;
                PushStore.put(context, made);
                return true;
            });
            if (kept) return null;
            PushStore.addEnd(context, new PushStore.End(id, key));
            endAll(context);
            return GoogleAnswer.NO_ANSWER;
        } catch (GoogleAnswer.None none) {
            Log.w("Isomux", "notifications: no address", none);
            return none.reason;
        } catch (GeneralSecurityException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static void turnOff(Context activity, Origin office) {
        Context context = activity.getApplicationContext();
        wanted.remove(office.text());
        PushStore.Registration here = PushStore.get(context, office);
        if (here == null) return;
        // First: Google may not answer now.
        PushStore.addEnd(context, new PushStore.End(here.id(), here.key()));
        PushStore.delete(context, office);
        PushNotifications.clear(context, here.id());
        LINE.execute(() -> endAll(context));
    }

    /**
     * Ends the addresses that are off here. One that Google did not end stays in the list.
     * False when another try soon can help.
     */
    private static boolean endAll(Context context) {
        boolean all = true;
        for (PushStore.End end : PushStore.ends(context)) {
            try {
                PhoneAddress.end(context, end.key(), end.id());
                PushStore.dropEnd(context, end);
            } catch (GoogleAnswer.None none) {
                if (none.reason.equals(GoogleAnswer.NO_ANSWER)) all = false;
                Log.w("Isomux", "notifications: an address stays", none);
            }
        }
        return all;
    }

    /**
     * What the page hears. The device is in it whenever there is one. whyNot: of the
     * state "failed", else null.
     */
    static JSONObject answer(Context context, Origin office, String want, String state, String whyNot) {
        try {
            JSONObject answer = new JSONObject().put("type", "notifications").put("want", want).put("state", state);
            if (whyNot != null) answer.put("reason", whyNot);
            PushStore.Registration here = PushStore.get(context, office);
            if (here == null || !(state.equals("on") || state.equals("denied"))) return answer;
            PushNotifications.clearReopen(context, here.id());
            return answer.put(
                "device",
                new JSONObject()
                    .put("endpoint", here.endpoint())
                    .put("keys", new JSONObject().put("p256dh", here.keys().publicKey()).put("auth", here.keys().secret()))
                    .put("label", Build.MODEL)
            );
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** A message from Google. body may be null. */
    static void onMessage(Context context, String id, byte[] body) {
        for (PushStore.Registration registration : PushStore.all(context)) {
            if (!registration.id().equals(id)) continue;
            PushNotifications.show(context, registration, body);
            return;
        }
        // The office is off here, and Google does not know it yet.
        LINE.execute(() -> endAll(context));
    }

    /** An office shows. Google can give the phone another address, and does not say so. */
    static void look(Context activity) {
        Context context = activity.getApplicationContext();
        Long last = looked;
        if (last != null && SystemClock.elapsedRealtime() - last < LOOK_AGAIN_MS) return;
        LINE.execute(() -> {
            boolean ended = endAll(context);
            if (renewAll(context) && ended) looked = SystemClock.elapsedRealtime();
        });
    }

    /** False when another try soon can help. */
    private static boolean renewAll(Context context) {
        boolean all = true;
        for (PushStore.Registration old : PushStore.all(context)) {
            try {
                String endpoint = PhoneAddress.get(context, old.key(), old.id());
                if (endpoint.equals(old.endpoint())) continue;
                onMain(() -> {
                    if (!PushStore.replace(context, old, old.at(endpoint))) return false;
                    // Only its page can tell the office.
                    if (Origin.of(old.office()).equals(open)) onNewAddress.run();
                    else PushNotifications.askToReopen(context, old);
                    return true;
                });
            } catch (GoogleAnswer.None none) {
                if (none.reason.equals(GoogleAnswer.NO_ANSWER)) all = false;
                Log.w("Isomux", "notifications: no look at an address", none);
            }
        }
        return all;
    }

    /** The registrations change only on the main thread, so no "off" falls between a look and a write. */
    private static boolean onMain(Callable<Boolean> work) {
        var task = new FutureTask<>(work);
        MAIN.post(task);
        try {
            return task.get();
        } catch (Exception broken) {
            throw new IllegalStateException(broken);
        }
    }
}
