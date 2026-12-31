package com.isomux.app;

import android.net.Uri;
import android.view.accessibility.AccessibilityManager;
import androidx.appcompat.app.AppCompatActivity;

/**
 * The person at their company's provider, in the browser's sign-in tab (SignInTab). The web view keeps the
 * pending sign-in, and gets only the office's answer. One tab at a time.
 */
final class CompanySignIn {

    interface Office {
        /** Loads the office's callback with this query. */
        void onAnswer(String query);

        /** The office signs people in at another address of its own, this one. */
        void onOtherAddress(String address);
    }

    interface Tab {
        /** address: where the tab ended, or null. isClosed: the person closed it. */
        void ended(String address, boolean isClosed);
    }

    /** The one with an open tab. LinkActivity brings the answer of a browser that has no sign-in tab. */
    private static CompanySignIn open;

    private final AppCompatActivity screen;
    private final Origin origin;
    private final Office office;
    private final SignInTab tab;
    /** How many ends still come: one for each launch, also after the answer came through LinkActivity. */
    private int ends;
    private String state;
    /** The person closed the last tab and did nothing since. An office could open one after the other. */
    private boolean unwanted;

    /** Before the screen starts. */
    CompanySignIn(AppCompatActivity screen, Origin origin, Office office) {
        this.screen = screen;
        this.origin = origin;
        this.office = office;
        tab = new SignInTab(screen, (address, isClosed) -> {
            // The late end of an older tab, or nothing waits any more.
            if (--ends > 0 || state == null) return;
            if (address == null || !take(address)) {
                unwanted = isClosed;
                end();
            }
        });
    }

    /** The person did something in the app. */
    void used() {
        unwanted = false;
    }

    void open(Uri address, String itsState) {
        if (state != null || (unwanted && !hasScreenReader())) return;
        if (!tab.launch(address)) return;
        ends++;
        state = itsState;
        open = this;
    }

    /** It presses a button of the page with no touch, so used() does not hear of it. */
    private boolean hasScreenReader() {
        return screen.getSystemService(AccessibilityManager.class).isTouchExplorationEnabled();
    }

    /** Any app can call it, through LinkActivity. False when no tab waits for this answer. */
    static boolean bring(String address) {
        return open != null && open.take(address);
    }

    private boolean take(String address) {
        CompanyAnswer answer = CompanyAnswer.of(address);
        if (answer == null || !state.equals(answer.state())) return false;
        end();
        // Without this, a hostile office could open the sign-in of another one and get its code.
        if (origin.equals(Origin.of(answer.office()))) office.onAnswer(answer.query());
        else office.onOtherAddress(answer.office());
        return true;
    }

    /** Nothing comes after it. */
    void end() {
        state = null;
        if (open == this) open = null;
    }
}
