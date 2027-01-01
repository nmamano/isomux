package com.isomux.app;

import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.ArrayList;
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

        /** "on" or "state". It takes one answer(), and none when the page is gone. */
        void onNotifications(Question question, String key);

        /** open: the question that still waits, or null. */
        void onNotificationsOff(Question open);

        void onRecording(boolean on);

        /** The page said hello: it can take what waits for it. */
        void onHello();

        void onShareRead(String id, int file, long offset);

        void onShareEnd(String id);

        /** The person saves a file that the page made. */
        void onSave(String name, String type, String text);

        /** The phone's own voice reads the text. voice: one of voices(), or null. */
        void onSpeak(long id, List<String> parts, String lang, String voice);

        void onSpeakStop();

        /** A page that does not take "open" goes there with a new load. */
        void onOpen(String path);
    }

    /** One question of the page about its notifications. Each one is another object. */
    static final class Question {

        private final String want;

        private Question(String want) {
            this.want = want;
        }

        String want() {
            return want;
        }
    }

    private static final List<String> TAKES = List.of("theme", "call", "notifications", "recording", "share", "save");
    private static final int MOST_TEXT = 200;
    private static final int MOST_KEY = 200;
    /** A page that says nothing for this long has no channel. */
    static final long HELLO_MS = 20_000;

    private final Origin office;
    private final Shell shell;
    private final boolean dictates;
    private boolean speaks;
    /** The page that said hello last. Android drops what goes to a page that is gone. */
    private JavaScriptReplyProxy page;
    private boolean pageTakesEnd;
    private boolean pageTakesOpen;
    private boolean pageTakesShare;
    /** An office's own page, and no page of the sign-in. */
    private boolean signedIn;
    /** A page takes the place of the old one, and has said nothing yet. */
    private boolean loading = true;
    private Question question;
    /** Where the newest tap leads, until a page hears of it. */
    private String path;
    private final Handler clock = new Handler(Looper.getMainLooper());

    /** dictates: the page may use the web view's own recognizer. */
    AppChannel(Origin office, boolean dictates, Shell shell) {
        this.office = office;
        this.shell = shell;
        this.dictates = dictates;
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
        loading = false;
        switch (message.optString("type")) {
            case "hello" -> {
                page = from;
                pageTakesEnd = has(message.optJSONArray("takes"), "call-end");
                pageTakesOpen = has(message.optJSONArray("takes"), "open");
                pageTakesShare = has(message.optJSONArray("takes"), "share");
                signedIn = message.optBoolean("signedIn");
                question = null;
                shell.onCall(null);
                greet();
                shell.onHello();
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
            case "recording" -> shell.onRecording(message.optBoolean("on"));
            case "share-read" -> shell.onShareRead(message.optString("id"), message.optInt("file", -1), message.optLong("offset", -1));
            case "share-end" -> shell.onShareEnd(message.optString("id"));
            case "save" -> shell.onSave(message.optString("name"), message.optString("mime"), message.optString("text"));
            case "speak" -> shell.onSpeak(
                message.optLong("id"),
                texts(message.optJSONArray("parts")),
                message.optString("lang"),
                message.has("voice") ? message.optString("voice") : null
            );
            case "speak-stop" -> shell.onSpeakStop();
            case "notifications" -> readNotifications(message.optString("want"), message.optString("key"));
            default -> {
                // A newer office knows more.
            }
        }
        sendPath();
    }

    private void readNotifications(String want, String key) {
        if (want.equals("off")) {
            shell.onNotificationsOff(question);
            send("{\"type\":\"notifications\",\"want\":\"off\",\"state\":\"off\"}");
            return;
        }
        if (key.isEmpty() || key.length() > MOST_KEY) return;
        switch (want) {
            case "on", "state" -> {
                question = new Question(want);
                shell.onNotifications(question, key);
            }
            default -> {
                // A newer office knows more.
            }
        }
    }

    /** False when the page asked again, or said hello again. */
    boolean waitsFor(Question asked) {
        return question == asked;
    }

    void answer(Question asked, JSONObject answer) {
        if (question != asked) return;
        question = null;
        send(answer.toString());
    }

    /** Whether the page that shows now said hello. */
    boolean heard() {
        return page != null && !loading;
    }

    boolean isSignedIn() {
        return heard() && signedIn;
    }

    boolean takesShare() {
        return pageTakesShare;
    }

    /** share: Share.message(), or a part of its files. */
    void share(JSONObject message) {
        send(message.toString());
    }

    /** The page goes to a path of its office: now, or when it says hello. */
    void open(String to) {
        path = to;
        clock.removeCallbacksAndMessages(null);
        clock.postDelayed(
            () -> {
                if (path != null) shell.onOpen(takePath());
            },
            HELLO_MS
        );
        sendPath();
    }

    private void sendPath() {
        if (path == null || page == null || loading) return;
        String to = takePath();
        if (!pageTakesOpen) {
            shell.onOpen(to);
            return;
        }
        try {
            send(new JSONObject().put("type", "open").put("path", to).toString());
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private String takePath() {
        String taken = path;
        path = null;
        clock.removeCallbacksAndMessages(null);
        return taken;
    }

    /** A new page takes the place of the old one. It can have spoken already: this comes late. */
    void onLoad() {
        loading = true;
        greet();
    }

    /**
     * Says hello. The page answers with its color and its call, so a second hello
     * brings back what a new load took away.
     */
    void greet() {
        JSONObject hello = new JSONObject();
        List<String> takes = new ArrayList<>(TAKES);
        if (dictates) takes.add("dictate");
        if (speaks) takes.add("speak");
        try {
            hello.put("type", "hello").put("phone", "android").put("takes", new JSONArray(takes));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        send(hello.toString());
    }

    /** Whether the phone has a voice for the page. A change goes to the page at once. */
    void setSpeaks(boolean now) {
        if (speaks == now) return;
        speaks = now;
        greet();
    }

    /** list: each with its name and lang, and the phone's usual one with default. */
    void voices(JSONArray list) {
        try {
            send(new JSONObject().put("type", "voices").put("voices", list).toString());
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** state: "start", "end" or "error". */
    void spoken(long id, String state) {
        send("{\"type\":\"speak\",\"id\":" + id + ",\"state\":\"" + state + "\"}");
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
        pageTakesOpen = false;
        pageTakesShare = false;
        signedIn = false;
        question = null;
    }

    /** The office is gone from the screen. */
    void end() {
        close();
        path = null;
        clock.removeCallbacksAndMessages(null);
    }

    private boolean send(String text) {
        if (page == null) return false;
        page.postMessage(text);
        return true;
    }

    private static List<String> texts(JSONArray list) {
        List<String> texts = new ArrayList<>();
        for (int at = 0; list != null && at < list.length(); at++) texts.add(list.optString(at));
        return texts;
    }

    private static boolean has(JSONArray list, String type) {
        for (int at = 0; list != null && at < list.length(); at++) {
            if (type.equals(list.optString(at))) return true;
        }
        return false;
    }
}
