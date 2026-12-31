package com.isomux.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResultCaller;
import androidx.activity.result.ActivityResultLauncher;
import androidx.browser.auth.AuthTabIntent;

/** The browser's sign-in tab. It ends at the address of CompanyAnswer. */
final class SignInTab {

    private final ActivityResultLauncher<Intent> launcher;

    /** Before the screen starts. */
    SignInTab(ActivityResultCaller screen, CompanySignIn.Tab tab) {
        launcher = AuthTabIntent.registerActivityResultLauncher(screen, (result) -> {
            boolean isAnswer = result.resultCode == AuthTabIntent.RESULT_OK && result.resultUri != null;
            tab.ended(isAnswer ? result.resultUri.toString() : null, result.resultCode == AuthTabIntent.RESULT_CANCELED);
        });
    }

    /** False when the phone has no browser. */
    boolean launch(Uri address) {
        try {
            new AuthTabIntent.Builder().build().launch(launcher, address, CompanyAnswer.HOST, CompanyAnswer.PATH);
            return true;
        } catch (ActivityNotFoundException none) {
            return false;
        }
    }
}
