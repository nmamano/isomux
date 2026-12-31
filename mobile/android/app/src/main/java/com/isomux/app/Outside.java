package com.isomux.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.net.Uri;

/** The other apps of the phone. */
final class Outside {

    private Outside() {}

    /** In the app that takes the address. */
    static void open(Activity activity, Uri address) {
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, address));
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // No app on this phone takes it.
        }
    }

    /** A "content:" address of our own app. Another app must not make us attach what only we can read. */
    static boolean isOurs(Context app, Uri file) {
        String authority = file.getAuthority();
        if (authority == null) return true;
        // "0@name" is the same provider, of a user of the phone.
        ProviderInfo provider = app.getPackageManager().resolveContentProvider(
            authority.substring(authority.lastIndexOf('@') + 1),
            0
        );
        // None: one that Android does not show us. It shows us our own.
        return provider != null && app.getPackageName().equals(provider.packageName);
    }
}
