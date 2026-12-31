package com.isomux.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * What Google does, from the test computer. Only a shell on the phone may call it:
 *   am broadcast -n com.isomux.app/.TestPush --es phone <a new address of the phone>
 *   am broadcast -n com.isomux.app/.TestPush --es o <id> --es m <encrypted body, base64url>
 */
public class TestPush extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String phone = intent.getStringExtra("phone");
        if (phone != null) {
            PhoneAddress.set(context, phone);
            Push.onAddress(context.getApplicationContext(), phone);
            return;
        }
        PushNotifications.show(context, intent.getStringExtra("o"), intent.getStringExtra("m"));
    }
}
