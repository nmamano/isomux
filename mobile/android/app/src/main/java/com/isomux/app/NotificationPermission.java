package com.isomux.app;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import java.util.ArrayList;
import java.util.List;

/** Android's own question for notifications. It asks once for the whole app, and at most twice. */
final class NotificationPermission {

    private static final String REFUSED = "refusedNotifications";

    private final AppCompatActivity activity;
    private final ActivityResultLauncher<String> question;
    /** Who hears that the person answered. */
    private final List<Runnable> waiting = new ArrayList<>();
    private boolean refusedBefore;

    /** Make it in onCreate: Android takes the question only from there. */
    NotificationPermission(AppCompatActivity activity) {
        this.activity = activity;
        question = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), this::answered);
    }

    /** Android does not ask any more: only its settings change the answer. */
    boolean isRefused() {
        if (!PushNotifications.areOff(activity)) return false;
        return !canBeAsked() || (kept().getBoolean(REFUSED, false) && !refusedOnce());
    }

    /** answered runs when the person has given an answer, or when Android has no question. */
    void ask(Runnable answered) {
        if (!canBeAsked()) {
            answered.run();
            return;
        }
        waiting.add(answered);
        if (waiting.size() > 1) return;
        refusedBefore = refusedOnce();
        question.launch(Manifest.permission.POST_NOTIFICATIONS);
    }

    private void answered(boolean allowed) {
        // The first no lets the app ask once more, the second one does not. A
        // person who only closes the question changes nothing.
        if (allowed) kept().edit().remove(REFUSED).commit();
        else if (refusedBefore && !refusedOnce()) kept().edit().putBoolean(REFUSED, true).commit();
        List<Runnable> told = new ArrayList<>(waiting);
        waiting.clear();
        for (Runnable one : told) one.run();
    }

    private boolean canBeAsked() {
        return (
            Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        );
    }

    private boolean refusedOnce() {
        return Build.VERSION.SDK_INT >= 33 && activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
    }

    private SharedPreferences kept() {
        return activity.getSharedPreferences("office", Context.MODE_PRIVATE);
    }
}
