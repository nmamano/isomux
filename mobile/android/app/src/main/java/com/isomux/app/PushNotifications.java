package com.isomux.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.UUID;
import java.util.function.Predicate;
import org.json.JSONObject;

/** The offices' notifications on the screen (internal-docs/mobile-apps.md, section 7). */
final class PushNotifications {

    /**
     * The words that the first screen gives: when a message has no words of its own or does not
     * open, when the office needs the phone's new address, and Android's name for all of them.
     */
    static final String UNREADABLE = "unreadable";
    static final String REOPEN = "reopen";
    static final String CHANNEL_NAME = "channel";

    /**
     * Android never raises what a channel that exists may do. So this one has another id than the
     * first one, which showed no banner.
     */
    private static final String CHANNEL = "alerts";
    private static final String OLD_CHANNEL = "messages";
    private static final int NOTIFICATION = 2;
    private static final int HEADER = 3;
    /**
     * All of ours are one group with a header. Android 16 makes a bundle of two that have none,
     * and gives each later one no sound (NotificationManagerService.addAutogroupKeyLocked).
     */
    private static final String GROUP = "messages";

    private PushNotifications() {}

    /** body: the encrypted message, or null. */
    static void show(Context context, PushStore.Registration from, byte[] body) {
        String title;
        String text = "";
        // Null: each message stands for itself.
        String tag = null;
        String path = "/";
        boolean again = true;
        try {
            JSONObject message = new JSONObject(from.keys().open(body));
            title = message.opt("title") instanceof String given && !given.isEmpty() ? given : PushStore.text(context, UNREADABLE);
            text = message.optString("body");
            path = message.optString("url", "/");
            if (message.has("tag")) {
                tag = message.getString("tag");
                again = message.optBoolean("renotify");
            }
        } catch (Exception broken) {
            Log.w("Isomux", "notifications: a message does not open", broken);
            title = PushStore.text(context, UNREADABLE);
        }
        // The id stands first, so that no office replaces the notification of another.
        String name = from.id() + (tag == null ? UUID.randomUUID().toString() : tag);
        put(context, from, name, title, text, path, again);
    }

    /** The office has an old address of this phone, and gets the new one when it opens. */
    static void askToReopen(Context context, PushStore.Registration office) {
        put(context, office, reopen(office.id()), PushStore.text(context, REOPEN), "", "/", true);
    }

    static void clearReopen(Context context, String id) {
        cancel(context, reopen(id)::equals);
    }

    private static String reopen(String id) {
        return id + " " + REOPEN;
    }

    private static synchronized void put(
        Context context,
        PushStore.Registration from,
        String name,
        String title,
        String text,
        String path,
        boolean again
    ) {
        boolean hidden = PushStore.recording(context, from.office());
        if (hidden) {
            title = context.getString(R.string.app_name);
            text = "";
        }

        makeChannel(context);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setLargeIcon(Icon.createWithResource(context, R.mipmap.ic_launcher))
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setGroup(GROUP)
            .setSilent(!again)
            .setAutoCancel(true)
            .setContentIntent(tap(context, from.id(), path, name));
        if (!hidden) builder.setSubText(PushStore.nameAmongOthers(context, from.office()));
        try {
            NotificationManagerCompat phone = NotificationManagerCompat.from(context);
            // First: a group is only whole with it.
            phone.notify(HEADER, header(context));
            phone.notify(name, NOTIFICATION, builder.build());
        } catch (SecurityException refused) {
            // The person took the permission away.
        }
    }

    /** It never makes a sound itself. Android takes it away when the person takes away the last one under it. */
    private static Notification header(Context context) {
        Intent app = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        return new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setGroup(GROUP)
            .setGroupSummary(true)
            // Sets GROUP_ALERT_CHILDREN for a header.
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, HEADER, app, PendingIntent.FLAG_IMMUTABLE))
            .build();
    }

    /** Android keeps one intent for each address: with the same one, the newest message would win. */
    private static PendingIntent tap(Context context, String id, String path, String name) {
        Intent intent = new Intent(context, TapActivity.class)
            .setData(new Uri.Builder().scheme("isomux-tap").opaquePart(name).build())
            .putExtra(TapActivity.OFFICE, id)
            .putExtra(TapActivity.PATH, path);
        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    /** Takes the notifications of an office off the screen. */
    static void clear(Context context, String id) {
        cancel(context, (name) -> name.startsWith(id));
    }

    /**
     * The person tapped this one. Android takes the header away about a second after the last one,
     * with a message that comes in between. So it goes now.
     */
    static void tapped(Context context, Uri name) {
        cancel(context, name.getSchemeSpecificPart()::equals);
    }

    /** Not at the same time as put(): a new one goes with the header too. */
    private static synchronized void cancel(Context context, Predicate<String> which) {
        NotificationManager shown = context.getSystemService(NotificationManager.class);
        boolean others = false;
        for (StatusBarNotification one : shown.getActiveNotifications()) {
            if (one.getId() != NOTIFICATION) continue;
            if (which.test(one.getTag())) shown.cancel(one.getTag(), NOTIFICATION);
            else others = true;
        }
        if (!others) shown.cancel(HEADER);
    }

    /** Whether the person switched off the app's notifications, or only these. */
    static boolean areOff(Context context) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        if (!phone.areNotificationsEnabled()) return true;
        NotificationChannelCompat channel = phone.getNotificationChannelCompat(CHANNEL);
        return channel != null && channel.getImportance() == NotificationManagerCompat.IMPORTANCE_NONE;
    }

    private static void makeChannel(Context context) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        phone.deleteNotificationChannel(OLD_CHANNEL);
        // HIGH: a banner over what is on the screen.
        phone.createNotificationChannel(
            new NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName(PushStore.text(context, CHANNEL_NAME))
                .setVibrationEnabled(true)
                .build()
        );
    }
}
