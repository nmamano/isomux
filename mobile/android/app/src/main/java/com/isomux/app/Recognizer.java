package com.isomux.app;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.speech.RecognitionService;

/** The phone's speech recognition, as the web view finds it (Chromium's SpeechRecognitionImpl): only Google's. */
final class Recognizer {

    private static final String GOOGLE = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
        ? "com.google.android.tts"
        : "com.google.android.googlequicksearchbox";

    private Recognizer() {}

    static boolean isThere(Context context) {
        Intent asked = new Intent(RecognitionService.SERVICE_INTERFACE).setPackage(GOOGLE);
        return !context.getPackageManager().queryIntentServices(asked, 0).isEmpty();
    }
}
