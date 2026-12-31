package com.isomux.app;

import android.os.Bundle;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import java.util.List;

/** The answers to an open office's questions about its notifications (internal-docs/mobile-apps.md, section 7). */
final class OfficeNotifications {

    /** The words of our own question. */
    static final List<String> WORDS = List.of("title", "agree", "decline");

    private final AppCompatActivity activity;
    private final Origin office;
    private final Bundle words;
    private final AppChannel channel;
    private final NotificationPermission permission;
    private AlertDialog dialog;
    /** What the page last heard, or could have asked, of the phone's settings. */
    private boolean wereOff;

    OfficeNotifications(
        AppCompatActivity activity,
        Origin office,
        Bundle words,
        AppChannel channel,
        NotificationPermission permission
    ) {
        this.activity = activity;
        this.office = office;
        this.words = words;
        this.channel = channel;
        this.permission = permission;
    }

    void take(AppChannel.Question question, String key) {
        // It takes the place of the one before.
        closeQuestion();
        boolean on = Push.isOn(activity, office, key);
        if (question.want().equals("state")) answer(question, on);
        else if (permission.isRefused()) answer(question, on);
        else if (on) permission.ask(() -> answer(question, true));
        else askPerson(question, key);
    }

    /** The phone asks only once for the whole app: without this question, a second office could turn itself on. */
    private void askPerson(AppChannel.Question question, String key) {
        dialog = new AlertDialog.Builder(activity)
            .setTitle(words.getString("title"))
            .setPositiveButton(words.getString("agree"), (shown, button) -> permission.ask(() -> turnOn(question, key)))
            .setNegativeButton(words.getString("decline"), (shown, button) -> answer(question, false))
            .setOnCancelListener((shown) -> answer(question, false))
            .create();
        // A tap beside it is no answer.
        dialog.setCanceledOnTouchOutside(false);
        dialog.show();
    }

    private void turnOn(AppChannel.Question question, String key) {
        // An "off" or a new load can come under Android's question.
        if (!channel.waitsFor(question)) return;
        if (PushNotifications.areOff(activity)) answer(question, false);
        else Push.turnOn(activity, office, key, (whyNot) -> say(question, whyNot == null ? "on" : "failed", whyNot));
    }

    private void answer(AppChannel.Question question, boolean on) {
        boolean off = PushNotifications.areOff(activity);
        say(question, on ? (off ? "denied" : "on") : (permission.isRefused() ? "denied" : "off"), null);
    }

    private void say(AppChannel.Question question, String state, String whyNot) {
        if (channel.waitsFor(question)) channel.answer(question, Push.answer(activity, office, question.want(), state, whyNot));
    }

    /** "Off" also ends a question that waits for the person. */
    void turnOff(AppChannel.Question open) {
        closeQuestion();
        Push.turnOff(activity, office);
        if (open != null) say(open, "off", null);
    }

    /** The page is gone, or asks something else. */
    void closeQuestion() {
        if (dialog != null) dialog.dismiss();
        dialog = null;
    }

    void onStop() {
        wereOff = PushNotifications.areOff(activity);
    }

    /** The person can come back from the phone's settings with another choice. */
    void onStart() {
        if (wereOff != PushNotifications.areOff(activity)) channel.greet();
        Push.look(activity);
    }
}
