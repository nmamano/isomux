package com.isomux.app;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The messages of the offices, from Google's Play services. The manifest lets nobody else call it. */
public class PushMessages extends BroadcastReceiver {

    /** What stands before the id of a registration, as in a browser. */
    static final String SUBTYPE = "wp:";

    private static final ExecutorService LINE = Executors.newSingleThreadExecutor();

    @Override
    public void onReceive(Context context, Intent intent) {
        // Without this, the Play services note "No response to broadcast" and do not confirm
        // the message to Google. Google's own library does the same.
        if (isOrderedBroadcast()) setResultCode(Activity.RESULT_OK);
        String subtype = intent.getStringExtra("subtype");
        if (subtype == null || !subtype.startsWith(SUBTYPE)) return;
        byte[] body = intent.getByteArrayExtra("rawData");
        // Android gives it 10 seconds, and keeps the phone awake for them.
        PendingResult work = goAsync();
        LINE.execute(() -> {
            try {
                Push.onMessage(context.getApplicationContext(), subtype.substring(SUBTYPE.length()), body);
            } finally {
                work.finish();
            }
        });
    }
}
