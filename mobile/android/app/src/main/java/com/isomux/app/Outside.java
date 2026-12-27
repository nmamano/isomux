package com.isomux.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

/** Opens an address in the app of the phone that takes it. */
final class Outside {

    private Outside() {}

    static void open(Activity activity, Uri address) {
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, address));
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // No app on this phone takes it.
        }
    }
}
