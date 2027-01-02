package com.isomux.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;

/**
 * Keeps the microphone and the sound of a call while the app is out of sight.
 * Android gives them only to a service that started while the app showed.
 */
public class CallService extends Service {

    private static final String TEXT = "text";
    private static final String END = "end";
    private static final String CHANNEL_NAME = "channel";
    private static final String CHANNEL = "calls";
    private static final int NOTIFICATION = 1;
    private static final int IMMUTABLE = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

    /** What the button in the notification does. The service has the app's process. */
    private static Runnable onEnd = () -> {};

    /**
     * Call it while the app shows. A second call posts the notification again.
     * end: the word on its button, or null for no button.
     */
    static void start(Context context, String text, String channel, String end, Runnable ended) {
        onEnd = ended;
        Intent intent = new Intent(context, CallService.class);
        intent.putExtra(TEXT, text);
        intent.putExtra(CHANNEL_NAME, channel);
        intent.putExtra(END, end);
        try {
            context.startService(intent);
        } catch (IllegalStateException ignored) {
            // The app is out of sight: the call goes on without the service.
        }
    }

    static void stop(Context context) {
        onEnd = () -> {};
        context.stopService(new Intent(context, CallService.class));
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Only the button sends an intent with no text.
        if (intent.getStringExtra(TEXT) == null) {
            onEnd.run();
            return START_NOT_STICKY;
        }
        // Not LOW: Android leaves those out on the lock screen, and then nobody can end the call there.
        NotificationManagerCompat.from(this).createNotificationChannel(
            new NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_DEFAULT)
                .setSound(null, null)
                .setName(intent.getStringExtra(CHANNEL_NAME))
                .build()
        );
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION,
                notification(intent.getStringExtra(TEXT), intent.getStringExtra(END)),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            );
        } catch (RuntimeException refused) {
            // No permission for the microphone, or the app went out of sight.
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private Notification notification(String text, String end) {
        // A locked phone that hides content still can end the call.
        Notification hidden = builder(end).build();
        return builder(end)
            .setContentText(text)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(hidden)
            .build();
    }

    private NotificationCompat.Builder builder(String end) {
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_call)
            .setContentTitle(getString(R.string.app_name))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        // The app's own start brings it to the front as it is.
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) builder.setContentIntent(PendingIntent.getActivity(this, 0, open, IMMUTABLE));
        if (end != null) {
            Intent press = new Intent(this, CallService.class);
            builder.addAction(0, end, PendingIntent.getService(this, 1, press, IMMUTABLE));
        }
        return builder;
    }
}
