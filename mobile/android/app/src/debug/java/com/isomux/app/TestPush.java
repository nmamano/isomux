package com.isomux.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * What Google does, from the test computer. Only a shell on the phone may call it:
 *   am broadcast -n com.isomux.app/.TestPush --es phone <Google's new name of the phone>
 *   am broadcast -n com.isomux.app/.TestPush --es google answers|no-answer|no-google|refused
 *   am broadcast -n com.isomux.app/.TestPush --es o <id> --es m <encrypted body, base64url>
 */
public class TestPush extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        for (String name : new String[] { "phone", "google" }) {
            String value = intent.getStringExtra(name);
            if (value != null) PhoneAddress.set(context, name, value);
        }
        String id = intent.getStringExtra("o");
        if (id != null) Push.onMessage(context.getApplicationContext(), id, PushKeys.bytes(intent.getStringExtra("m")));
    }
}
