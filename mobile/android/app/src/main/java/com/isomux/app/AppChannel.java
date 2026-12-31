package com.isomux.app;

import android.graphics.Color;
import android.net.Uri;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The messages between the office's page and the app (internal-docs/mobile-apps.md, section 7). */
final class AppChannel {

    interface Shell {
        void onTheme(int color);

        /** The line of the call's notification, or null when no call has the microphone. */
        void onCall(String text);
    }

    private static final List<String> TAKES = List.of("theme", "call");
    private static final int MOST_TEXT = 200;

    private final Origin office;
    private final Shell shell;
    /** The page that said hello last. Android drops what goes to a page that is gone. */
    private JavaScriptReplyProxy page;
    private boolean pageTakesEnd;

    AppChannel(Origin office, Shell shell) {
        this.office = office;
        this.shell = shell;
    }

    /** Call it before the first load. An old web view has no channel. */
    void listen(WebView view) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "isomuxApp", Set.of(office.text()), this::take);
    }

    private void take(WebView view, WebMessageCompat message, Uri from, boolean isMainFrame, JavaScriptReplyProxy reply) {
        // An agent's file has the office's address and an opaque origin.
        if (!isMainFrame || !office.equals(Origin.of(from))) return;
        if (message.getType() != WebMessageCompat.TYPE_STRING || message.getData() == null) return;
        try {
            read(new JSONObject(message.getData()), reply);
        } catch (JSONException ignored) {
            // Not a message of ours.
        }
    }

    private void read(JSONObject message, JavaScriptReplyProxy from) throws JSONException {
        switch (message.optString("type")) {
            case "hello" -> {
                page = from;
                pageTakesEnd = has(message.optJSONArray("takes"), "call-end");
                shell.onCall(null);
                greet();
            }
            case "theme" -> {
                String color = message.optString("color");
                if (color.matches("#[0-9a-fA-F]{6}")) shell.onTheme(Color.parseColor(color));
            }
            case "call" -> {
                String text = message.optString("text");
                if (text.length() > MOST_TEXT) text = text.substring(0, MOST_TEXT);
                shell.onCall(message.optBoolean("on") ? text : null);
            }
            default -> {
                // A newer office knows more.
            }
        }
    }

    /**
     * Says hello. The page answers with its color and its call, so a second hello
     * brings back what a new load took away.
     */
    void greet() {
        JSONObject hello = new JSONObject();
        try {
            hello.put("type", "hello").put("phone", "android").put("takes", new JSONArray(TAKES));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        send(hello.toString());
    }

    /** False when the page does not hear it. */
    boolean endCall() {
        return pageTakesEnd && send("{\"type\":\"call-end\"}");
    }

    boolean canEndCall() {
        return pageTakesEnd;
    }

    /** The page's process ended. */
    void close() {
        page = null;
        pageTakesEnd = false;
    }

    private boolean send(String text) {
        if (page == null) return false;
        page.postMessage(text);
        return true;
    }

    private static boolean has(JSONArray list, String type) {
        for (int at = 0; list != null && at < list.length(); at++) {
            if (type.equals(list.optString(at))) return true;
        }
        return false;
    }
}
