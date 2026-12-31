package com.isomux.app;

import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The registrations for notifications: at Google, at the relay, and what the
 * page hears of them (internal-docs/mobile-apps.md, section 7). Call it on the
 * main thread.
 */
final class Push {

    /** How long a page waits for Google and the relay together. */
    private static final long PATIENCE_MS = 20_000;
    private static final long RENEW_MS = 30L * 24 * 60 * 60 * 1000;
    private static final long LOOK_AGAIN_MS = 24L * 60 * 60 * 1000;

    /**
     * All that speaks with Google and the relay, one after the other: "off" and
     * then "on" would else end the new address.
     */
    private static final ExecutorService LINE = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    /** The key for which each office is to be on, by its origin. "Off" takes it out. */
    private static final Map<String, String> wanted = new HashMap<>();
    /** The endpoint of the last answer to each office: the page's "saved" is about that one. */
    private static final Map<String, String> told = new HashMap<>();
    private static Runnable onNewAddress;
    /** When the phone's address was last known to be right, or null. */
    private static volatile Long looked;

    private Push() {}

    /** listener: the page that is open now has an old address. */
    static void listen(Runnable listener) {
        onNewAddress = listener;
    }

    static void stopListening(Runnable listener) {
        if (onNewAddress == listener) onNewAddress = null;
    }

    /** Whether the office has a registration. One for another key goes: the office has new keys. */
    static boolean isOn(Context context, Origin office, String key) {
        PushStore.Registration here = PushStore.get(context, office);
        if (here == null) return false;
        if (here.key().equals(key)) return true;
        turnOff(context, office);
        return false;
    }

    /** done hears "on" or "failed", once, on the main thread. */
    static void turnOn(Context activity, Origin office, String key, java.util.function.Consumer<String> done) {
        Context context = activity.getApplicationContext();
        wanted.put(office.text(), key);
        var once = new Object() {
            boolean said;

            void say(String state) {
                if (said) return;
                said = true;
                done.accept(state);
            }
        };
        MAIN.postDelayed(() -> once.say("failed"), PATIENCE_MS);
        LINE.execute(() -> {
            String state = register(context, office, key) ? "on" : "failed";
            MAIN.post(() -> once.say(state));
        });
    }

    /** One that comes after the page heard "failed" stays: the next "on" finds it. */
    private static boolean register(Context context, Origin office, String key) {
        PushStore.Registration here = PushStore.get(context, office);
        if (here != null && here.key().equals(key)) return true;
        try {
            byte[] id = new byte[16];
            new SecureRandom().nextBytes(id);
            String name = PushKeys.text(id);
            String phone = PhoneAddress.get(context);
            String endpoint = PushRelay.register(phone, key, name);
            var made = new PushStore.Registration(
                office.text(),
                key,
                name,
                PushKeys.make(),
                endpoint,
                phone,
                System.currentTimeMillis(),
                false,
                null
            );
            return onMain(() -> {
                if (!key.equals(wanted.get(office.text()))) return false;
                PushStore.put(context, made);
                return true;
            });
        } catch (Exception failed) {
            Log.w("Isomux", "notifications: no address", failed);
            return false;
        }
    }

    static void turnOff(Context activity, Origin office) {
        Context context = activity.getApplicationContext();
        wanted.remove(office.text());
        told.remove(office.text());
        PushStore.Registration here = PushStore.get(context, office);
        if (here == null) return;
        PushStore.delete(context, office);
        PushNotifications.clear(context, here.id());
        LINE.execute(() -> {
            if (!PushStore.all(context).isEmpty()) return;
            try {
                PhoneAddress.end(context);
            } catch (Exception late) {
                // A message for an office that is off shows nothing.
                Log.w("Isomux", "notifications: the address stays", late);
            }
        });
    }

    /** The page saved the device of the last answer in its office. */
    static void saved(Context context, Origin office, String key) {
        PushStore.Registration here = PushStore.get(context, office);
        String endpoint = told.get(office.text());
        if (here == null || endpoint == null || !here.key().equals(key)) return;
        PushStore.replace(context, here, here.confirm(endpoint));
    }

    /** What the page hears. The device is in it whenever there is one. */
    static JSONObject answer(Context context, Origin office, String want, String state) {
        try {
            JSONObject answer = new JSONObject().put("type", "notifications").put("want", want).put("state", state);
            PushStore.Registration here = PushStore.get(context, office);
            if (here == null || !(state.equals("on") || state.equals("denied"))) return answer;
            told.put(office.text(), here.endpoint());
            answer.put(
                "device",
                new JSONObject()
                    .put("endpoint", here.endpoint())
                    .put("keys", new JSONObject().put("p256dh", here.keys().publicKey()).put("auth", here.keys().secret()))
                    .put("label", Build.MODEL)
            );
            if (here.saved()) return answer;
            answer.put("save", true);
            if (here.confirmed() != null) answer.put("replaces", deviceId(here.confirmed()));
            return answer;
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** An office shows. Google wants to hear from the phone at each start of the app. */
    static void look(Context activity) {
        Context context = activity.getApplicationContext();
        Long last = looked;
        if (last != null && SystemClock.elapsedRealtime() - last < LOOK_AGAIN_MS) return;
        LINE.execute(() -> {
            if (PushStore.all(context).isEmpty()) return;
            try {
                renew(context, PhoneAddress.get(context));
            } catch (Exception later) {
                Log.w("Isomux", "notifications: no look at the address", later);
            }
        });
    }

    /** Google gave the phone this address. */
    static void onAddress(Context context, String phone) {
        LINE.execute(() -> renew(context, phone));
    }

    private static void renew(Context context, String phone) {
        boolean changed = false;
        boolean all = true;
        for (PushStore.Registration old : PushStore.all(context)) {
            long now = System.currentTimeMillis();
            if (phone.equals(old.phone()) && Math.abs(now - old.date()) < RENEW_MS) continue;
            try {
                String endpoint = PushRelay.register(phone, old.key(), old.id());
                changed |= onMain(() -> {
                    PushStore.Registration here = PushStore.get(context, Origin.of(old.office()));
                    return here != null && PushStore.replace(context, old, here.at(endpoint, phone, now));
                });
            } catch (Exception later) {
                all = false;
                Log.w("Isomux", "notifications: no new address", later);
            }
        }
        if (all) looked = SystemClock.elapsedRealtime();
        if (!changed) return;
        MAIN.post(() -> {
            if (onNewAddress != null) onNewAddress.run();
        });
    }

    /** The store changes only on the main thread, so no "off" falls between a look and a write. */
    private static boolean onMain(java.util.concurrent.Callable<Boolean> work) throws Exception {
        var task = new java.util.concurrent.FutureTask<>(work);
        MAIN.post(task);
        return task.get();
    }

    /** pushDeviceId of shared/web-push.ts. */
    private static String deviceId(String endpoint) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(endpoint.getBytes(StandardCharsets.UTF_8));
            StringBuilder id = new StringBuilder();
            for (byte part : Arrays.copyOf(digest, 8)) id.append(String.format("%02x", part));
            return id.toString();
        } catch (GeneralSecurityException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
