package com.isomux.app;

import android.content.Context;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/**
 * Google's address of this phone, a Firebase Installation ID, and the relay. The
 * phone speaks to Google only after the person wants notifications: the manifest
 * switches the start by itself off. Call get and end one after the other.
 */
final class PhoneAddress {

    /** For good: phones and offices keep addresses of it. */
    static final String RELAY = "https://push.isomux.com";

    private static final long TIMEOUT_S = 10;
    private static volatile CompletableFuture<String> waiting = new CompletableFuture<>();

    private PhoneAddress() {}

    static String get(Context context) throws Exception {
        CompletableFuture<String> address = new CompletableFuture<>();
        waiting = address;
        // It does not give the address itself: PushService hears it, each time.
        Tasks.await(FirebaseMessaging.getInstance().register(), TIMEOUT_S, TimeUnit.SECONDS);
        return address.get(TIMEOUT_S, TimeUnit.SECONDS);
    }

    static void tell(String address) {
        waiting.complete(address);
    }

    static void end(Context context) throws Exception {
        Tasks.await(FirebaseMessaging.getInstance().unregister(), TIMEOUT_S, TimeUnit.SECONDS);
    }
}
