package com.isomux.app;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/** What Google tells the app. */
public class PushService extends FirebaseMessagingService {

    @Override
    public void onRegistered(String address) {
        PhoneAddress.tell(address);
        Push.onAddress(getApplicationContext(), address);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (data.get("o") != null && data.get("m") != null) PushNotifications.show(this, data.get("o"), data.get("m"));
    }
}
