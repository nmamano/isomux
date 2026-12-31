package com.isomux.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * An address at Google for one office on this phone, from the Play services, by
 * the request with which a browser asks for one. Google takes a message for it only
 * with the signature of that office. Google's pages do not describe this for an app
 * (internal-docs/mobile-apps.md, section 3). Not on the main thread.
 */
final class PhoneAddress {

    private static final long TIMEOUT_S = 10;

    private PhoneAddress() {}

    /** key: the office's public push key. id: the same one gives the same address again, until Google changes it. */
    static String get(Context context, String key, String id) throws GoogleAnswer.None {
        Bundle answer = ask(context, key, id, false);
        return GoogleAnswer.endpoint(answer.getString("registration_id"), answer.getString("error"));
    }

    static void end(Context context, String key, String id) throws GoogleAnswer.None {
        Bundle answer = ask(context, key, id, true);
        GoogleAnswer.ended(answer.containsKey("registration_id") || answer.containsKey("unregistered"), answer.getString("error"));
    }

    private static Bundle ask(Context context, String key, String id, boolean end) throws GoogleAnswer.None {
        Bundle data = new Bundle();
        data.putString("scope", "GCM");
        data.putString("sender", key);
        data.putString("subscription", key);
        data.putString("X-subscription", key);
        data.putString("subtype", PushMessages.SUBTYPE + id);
        data.putString("X-subtype", PushMessages.SUBTYPE + id);
        data.putString("kid", GoogleAnswer.KID);
        if (end) data.putString("delete", "1");
        Bundle request = new Bundle();
        request.putBoolean("oneWay", false);
        request.putString("pkg", context.getPackageName());
        request.putBundle("data", data);

        CompletableFuture<Bundle> answer = new CompletableFuture<>();
        Handler hears = new Handler(Looper.getMainLooper(), (said) -> answer.complete(said.getData()));
        ServiceConnection play = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                Message message = Message.obtain();
                message.what = 1;
                message.arg1 = 1;
                message.replyTo = new Messenger(hears);
                message.setData(request);
                try {
                    new Messenger(binder).send(message);
                } catch (RemoteException gone) {
                    answer.completeExceptionally(gone);
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
                answer.completeExceptionally(new RemoteException("gone"));
            }
        };
        Intent service = new Intent("com.google.android.c2dm.intent.REGISTER").setPackage("com.google.android.gms");
        try {
            if (!context.bindService(service, play, Context.BIND_AUTO_CREATE)) {
                throw new GoogleAnswer.None(GoogleAnswer.NO_GOOGLE, "no Play services");
            }
            Bundle said = answer.get(TIMEOUT_S, TimeUnit.SECONDS);
            Bundle given = said.getBundle("data");
            if (given == null) throw new GoogleAnswer.None(GoogleAnswer.REFUSED, "old Play services");
            return given;
        } catch (SecurityException notForUs) {
            throw new GoogleAnswer.None(GoogleAnswer.NO_GOOGLE, notForUs.getMessage());
        } catch (TimeoutException | ExecutionException | InterruptedException none) {
            throw new GoogleAnswer.None(GoogleAnswer.NO_ANSWER, none.toString());
        } finally {
            try {
                context.unbindService(play);
            } catch (IllegalArgumentException neverBound) {
                // Android refused the connection.
            }
        }
    }
}
