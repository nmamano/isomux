package com.isomux.app;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.activity.result.ActivityResultCaller;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * In the test build: a stand-in for the browser's sign-in tab. The test computer
 * (mobile/test/office.ts) says at which address the tab ends, or that the person closed it.
 */
final class SignInTab {

    private static final String DOOR = "http://localhost:4171/sheet?";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final CompanySignIn.Tab tab;

    SignInTab(ActivityResultCaller screen, CompanySignIn.Tab tab) {
        this.tab = tab;
    }

    boolean launch(Uri address) {
        new Thread(() -> {
            String end = ask(address);
            main.post(() -> tab.ended(end, end == null));
        }).start();
        return true;
    }

    private static String ask(Uri address) {
        try {
            var connection = (HttpURLConnection) new URL(DOOR + Uri.encode(address.toString())).openConnection();
            if (connection.getResponseCode() != 200) return null;
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                in.transferTo(text);
            }
            return text.toString(StandardCharsets.UTF_8);
        } catch (IOException none) {
            Log.w("Isomux", "no test computer", none);
            return null;
        }
    }
}
