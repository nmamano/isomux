package com.isomux.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** Where a tap on an office's notification goes: it brings the app to the front, and shows nothing itself. */
public class TapActivity extends Activity {

    /** What the relay calls the office. */
    static final String OFFICE = "office";
    static final String PATH = "path";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        finish();
        if (saved != null) return;
        PushNotifications.tapped(this, getIntent().getData());
        String office = getIntent().getStringExtra(OFFICE);
        String path = getIntent().getStringExtra(PATH);
        // The office comes from the app's own list, never from the message.
        for (PushStore.Registration registration : PushStore.all(this)) {
            if (!registration.id().equals(office)) continue;
            Tap.put(new Tap(Origin.of(registration.office()), path == null ? "/" : path));
        }
        // The same as the app's icon: it leaves an open office as it is.
        Intent app = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (app != null) startActivity(app);
    }
}
