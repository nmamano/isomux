package com.isomux.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;

/**
 * OfficeView for the first screen (mobile/web/main.ts): opens an office over
 * it, and opens other pages in the phone's browser.
 */
@CapacitorPlugin(name = "OfficeView")
public class OfficeViewPlugin extends Plugin {

    /** start() resolves with {as: "open" | "stay"} (PageStart in mobile/web/native.ts). */
    @PluginMethod
    public void start(PluginCall call) {
        JSObject answer = new JSObject();
        boolean isNewStart = ((MainActivity) getActivity()).takeNewStart();
        // An app that ended in a recording: the page of each office says it again.
        if (isNewStart) PushStore.endRecordings(getContext());
        getActivity().runOnUiThread(() -> {
            if (isNewStart) Share.sweep(Share.root(getContext()));
        });
        answer.put("as", isNewStart ? "open" : "stay");
        call.resolve(answer);
    }

    /**
     * open({url, origin, voice, call, notifications}) resolves with {ended: "closed"} when the person
     * went back from the office, or "failed" when a page of it did not load.
     * voice, call and notifications have the words of OfficeActivity.VOICE_WORDS and
     * CALL_WORDS, and of OfficeNotifications.WORDS.
     */
    @PluginMethod
    public void open(PluginCall call) {
        Origin origin = Origin.of(call.getString("origin"));
        String url = call.getString("url");
        if (origin == null || !origin.equals(Origin.of(url))) {
            call.reject("bad address");
            return;
        }
        getActivity().runOnUiThread(() -> Share.give(Share.root(getContext()), origin));
        Intent intent = new Intent(getContext(), OfficeActivity.class);
        intent.putExtra(OfficeActivity.URL, url);
        intent.putExtra(OfficeActivity.ORIGIN, call.getString("origin"));
        intent.putExtra(OfficeActivity.VOICE, words(call, "voice", OfficeActivity.VOICE_WORDS));
        intent.putExtra(OfficeActivity.CALL, words(call, "call", OfficeActivity.CALL_WORDS));
        intent.putExtra(OfficeActivity.NOTIFICATIONS, words(call, "notifications", OfficeNotifications.WORDS));
        startActivityForResult(call, intent, "officeEnded");
    }

    private static Bundle words(PluginCall call, String name, List<String> keys) {
        JSObject given = call.getObject(name, new JSObject());
        Bundle words = new Bundle();
        for (String key : keys) words.putString(key, given.getString(key));
        return words;
    }

    /**
     * For the iPhone. Here the office covers the first screen, and Back leads
     * out of it. A call to a method that a plugin does not have never ends.
     */
    @PluginMethod
    public void closeOffice(PluginCall call) {
        call.resolve();
    }

    @ActivityCallback
    private void officeEnded(PluginCall call, ActivityResult result) {
        // Null when Android ended the app's process while the office was open.
        if (call == null) return;
        boolean failed = result.getResultCode() == OfficeActivity.RESULT_FAILED;
        JSObject answer = new JSObject();
        answer.put("ended", failed ? "failed" : "closed");
        call.resolve(answer);
    }

    /**
     * forget({origin, signOut}) deletes the person's yes for the microphone in
     * that office, its notifications and what waits to be shared to it, and with
     * signOut the office's cookies.
     */
    @PluginMethod
    public void forget(PluginCall call) {
        String address = call.getString("origin");
        Origin origin = Origin.of(address);
        if (origin == null) {
            call.reject("bad address");
            return;
        }
        VoiceConsent.forget(getContext(), origin);
        getActivity().runOnUiThread(() -> {
            Push.turnOff(getContext(), origin);
            PushStore.setRecording(getContext(), origin, false);
            Share.forget(Share.root(getContext()), origin);
        });
        if (!call.getBoolean("signOut", false)) {
            call.resolve();
            return;
        }
        // CookieManager answers on this thread.
        getActivity().runOnUiThread(() -> {
            CookieManager store = CookieManager.getInstance();
            String kept = store.getCookie(address);
            List<String> names = new ArrayList<>();
            if (kept != null) for (String cookie : kept.split(";")) names.add(cookie.split("=", 2)[0].trim());
            if (names.isEmpty()) {
                call.resolve();
                return;
            }
            // A cookie goes only with the attributes that it came with.
            String end = "=; Max-Age=0; Path=/" + (origin.scheme().equals("https") ? "; Secure" : "");
            List<Boolean> answers = new ArrayList<>();
            for (String name : names) {
                store.setCookie(address, name + end, (deleted) -> {
                    answers.add(deleted);
                    if (answers.size() < names.size()) return;
                    store.flush();
                    if (answers.contains(false)) call.reject("a cookie stays");
                    else call.resolve();
                });
            }
        });
    }

    /**
     * keepOffices({offices: [{origin, name}], texts}): what a notification needs
     * when no page is there. texts has the names of PushNotifications.
     */
    @PluginMethod
    public void keepOffices(PluginCall call) {
        PushStore.setList(getContext(), call.getArray("offices", new JSArray()), call.getObject("texts", new JSObject()));
        call.resolve();
    }

    /** Resolves with {waits}: whether something shared waits for the first office. */
    @PluginMethod
    public void hasShare(PluginCall call) {
        getActivity().runOnUiThread(() ->
            call.resolve(new JSObject().put("waits", Share.hasNoOffice(Share.root(getContext()))))
        );
    }

    /** The page hears "tap" when the person tapped a notification or shared something, and takes it here: {origin, path}, or {}. */
    @PluginMethod
    public void takeTap(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Tap tap = Tap.take();
            JSObject answer = new JSObject();
            if (tap != null && tap.link() != null) {
                answer.put("link", tap.link());
            } else if (tap != null && tap.office() != null) {
                answer.put("origin", tap.office().text()).put("path", tap.path() == null ? "/" : tap.path());
            }
            call.resolve(answer);
        });
    }

    void tellOfTap() {
        notifyListeners("tap", new JSObject());
    }

    @PluginMethod
    public void forgetHistory(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getBridge().getWebView().clearHistory();
            call.resolve();
        });
    }

    @PluginMethod
    public void openOutside(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (!"https".equals(url.getScheme())) {
            call.reject("bad address");
            return;
        }
        Outside.open(getActivity(), url);
        call.resolve();
    }
}
