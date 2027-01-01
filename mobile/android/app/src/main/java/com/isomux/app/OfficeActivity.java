package com.isomux.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.SystemClock;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.lifecycle.Lifecycle;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * An office, full screen, in a web view without Capacitor's bridge: the pages
 * come from the member's server, and nothing of the app is open to them. The
 * main frame stays on the office's origin.
 */
public class OfficeActivity extends AppCompatActivity {

    static final String URL = "url";
    static final String ORIGIN = "origin";
    /** The words of our own question for the microphone, by VOICE_WORDS. */
    static final String VOICE = "voice";
    static final List<String> VOICE_WORDS = List.of("title", "text", "agree", "decline", "privacy", "privacyUrl");
    static final int RESULT_FAILED = RESULT_FIRST_USER;

    /** What the page may ask for, and Android's name for it. */
    private static final Map<String, String> PERMISSIONS = Map.of(
        PermissionRequest.RESOURCE_AUDIO_CAPTURE,
        Manifest.permission.RECORD_AUDIO,
        PermissionRequest.RESOURCE_VIDEO_CAPTURE,
        Manifest.permission.CAMERA
    );

    /** The words of a call, by CALL_WORDS: the question before the person leaves it, and its notification. */
    static final String CALL = "call";
    static final List<String> CALL_WORDS = List.of("leave", "end", "stay", "channel");

    /** How long the page may take to end its call before the office goes. */
    private static final long LAST_WORDS_MS = 1_000;
    private static final long FIRST_PAGE_MS = 20_000;
    private static final long MINUTE_MS = 60_000;

    private static final Set<String> CONTACTS = Set.of("mailto", "tel", "sms");

    private Origin origin;
    private FrameLayout frame;
    private WebView webView;
    /** The first page of this web view arrived. */
    private boolean opened;
    /** The last page that said hello was the office itself, not a sign-in page. */
    private boolean entered;
    /** Where the main frame was last told to go. */
    private String next;
    private final Handler clock = new Handler(Looper.getMainLooper());
    /** When the page's process ended, in the last minute. */
    private final List<Long> deaths = new ArrayList<>();
    /** New windows that wait for their address. */
    private final List<WebView> windows = new ArrayList<>();
    /** The page's question that waits for the person: first our dialog, then Android's. */
    private PermissionRequest asked;
    private AlertDialog dialog;
    private final ActivityResultLauncher<String[]> askForPhone = registerForActivityResult(
        new ActivityResultContracts.RequestMultiplePermissions(),
        (answers) -> {
            if (asked != null) answer(asked);
            asked = null;
        }
    );

    private AppChannel channel;
    /** The line of the notification while a call of the page has the microphone. */
    private String call;
    private AlertDialog leaveDialog;
    /** The person hung up: this comes when the page has ended its call. */
    private Runnable afterCall;
    /** What a tap on a notification waits for, while the question stands: it goes on when the call ends by itself. */
    private Runnable tapped;
    private NotificationPermission permission;
    /** The words of our own question for notifications, by OfficeNotifications.WORDS. */
    static final String NOTIFICATIONS = "notifications";
    private OfficeNotifications notifications;
    private OfficeFiles files;
    private Speech speech;
    private final Runnable onTap = this::takeTap;
    private final Runnable onNewAddress = () -> channel.greet();
    /** Its own clock: show() empties the other one. */
    private final Handler shareClock = new Handler(Looper.getMainLooper());
    private final ExecutorService shareReader = Executors.newSingleThreadExecutor();
    private AlertDialog tooOld;
    private AlertDialog otherAddress;
    private CompanySignIn company;
    private File shares;
    /** The page of a locked office has no script, so it says no hello. Until the next hello. */
    private boolean locked;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // Both bars stand on our dark background, also on a phone in light mode.
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
        origin = Origin.of(getIntent().getStringExtra(ORIGIN));
        if (origin == null) {
            finish();
            return;
        }
        company = new CompanySignIn(this, origin, new CompanyOffice());
        shares = Share.root(this);
        channel = new AppChannel(
            origin,
            Recognizer.isThere(this),
            new AppChannel.Shell() {
                @Override
                public void onTheme(int color) {
                    fill(color);
                }

                @Override
                public void onCall(String text) {
                    showCall(text);
                }

                @Override
                public void onNotifications(AppChannel.Question question, String key) {
                    notifications.take(question, key);
                }

                @Override
                public void onNotificationsOff(AppChannel.Question open) {
                    notifications.turnOff(open);
                }

                @Override
                public void onRecording(boolean on) {
                    PushStore.setRecording(OfficeActivity.this, origin, on);
                }

                @Override
                public void onHello() {
                    locked = false;
                    // Back must not lead to the sign-in page: the new load would end a call.
                    if (channel.isSignedIn() && !entered) webView.clearHistory();
                    entered = channel.isSignedIn();
                    Share.restart(shares);
                    share();
                    speech.silence();
                    if (channel.isSignedIn()) speech.onHello();
                }

                @Override
                public void onShareRead(String id, int file, long offset) {
                    Share.begin(shares, origin, id);
                    shareReader.execute(() -> {
                        JSONObject part = Share.read(shares, origin, id, file, offset);
                        runOnUiThread(() -> channel.share(part));
                    });
                }

                @Override
                public void onShareEnd(String id) {
                    Share.end(shares, origin, id);
                    share();
                }

                @Override
                public void onSave(String name, String type, String text) {
                    files.save(name, type, text);
                }

                @Override
                public void onSpeak(long id, List<String> parts, String lang, String voice) {
                    speech.speak(id, parts, lang, voice);
                }

                @Override
                public void onSpeakStop() {
                    speech.silence();
                }

                @Override
                public void onOpen(String path) {
                    // The office's address stands before it, so it leads to no other place.
                    String start = page(getIntent().getStringExtra(ORIGIN));
                    if (webView != null) load(path.startsWith("/") ? start + path.substring(1) : start);
                }
            }
        );
        speech = new Speech(this, new SpeechOffice());
        channel.setSpeaks(Speech.isThere(this));
        files = new OfficeFiles(this, origin);
        permission = new NotificationPermission(this);
        notifications = new OfficeNotifications(
            this,
            origin,
            getIntent().getBundleExtra(NOTIFICATIONS),
            channel,
            permission
        );
        Push.listen(origin, onNewAddress);
        frame = new FrameLayout(this);
        frame.setBackgroundColor(getColor(R.color.office_background));
        setContentView(frame);
        // The page gets the space that the bars, the camera and the keyboard leave.
        ViewCompat.setOnApplyWindowInsetsListener(frame, (view, insets) -> {
            Insets taken = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() |
                    WindowInsetsCompat.Type.displayCutout() |
                    WindowInsetsCompat.Type.ime()
            );
            view.setPadding(taken.left, taken.top, taken.right, taken.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    if (webView != null && webView.canGoBack()) webView.goBack();
                    else leaveOffice();
                }
            }
        );
        // When Android made this screen again, the first address can be a
        // sign-in link that is spent.
        show(getIntent().getStringExtra(saved == null ? URL : ORIGIN));
    }

    /** A new web view that loads the address. */
    private void show(String address) {
        opened = false;
        entered = false;
        webView = new WebView(this);
        webView.setBackgroundColor(Color.TRANSPARENT);
        setUp(webView);
        channel.listen(webView);
        frame.addView(webView);
        load(address);
        // A server can take the call and never answer.
        clock.removeCallbacksAndMessages(null);
        clock.postDelayed(
            () -> {
                if (!opened) fail();
            },
            FIRST_PAGE_MS
        );
    }

    /** The address as the web view gives it back: "https://host" gets its slash. */
    private static String page(String address) {
        Uri uri = Uri.parse(address);
        String path = uri.getEncodedPath();
        return uri.buildUpon().encodedPath(path == null || path.isEmpty() ? "/" : path).fragment(null).toString();
    }

    /** A touch or a key. */
    @Override
    public void onUserInteraction() {
        super.onUserInteraction();
        if (company != null) company.used();
    }

    /** The way back from a company's sign-in: the pending sign-in is in the web view. */
    private final class CompanyOffice implements CompanySignIn.Office {

        @Override
        public void onAnswer(String query) {
            if (webView != null) load(origin.text() + "/auth/company/callback?" + query);
        }

        @Override
        public void onOtherAddress(String address) {
            if (isFinishing()) return;
            otherAddress = new AlertDialog.Builder(OfficeActivity.this)
                .setMessage(getString(R.string.company_address).replace("{address}", address))
                .setPositiveButton(R.string.close, null)
                .show();
        }
    }

    private final class SpeechOffice implements Speech.Office {

        @Override
        public boolean maySpeak() {
            return call != null || getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED);
        }

        @Override
        public boolean inCall() {
            return call != null;
        }

        @Override
        public void onUsable(boolean usable) {
            channel.setSpeaks(usable);
        }

        @Override
        public void onVoices(JSONArray voices) {
            channel.voices(voices);
        }

        @Override
        public void onState(long id, String state) {
            channel.spoken(id, state);
        }

        /** The phone would lock in a long text, and that ends the sound. */
        @Override
        public void onSound(boolean on) {
            frame.setKeepScreenOn(on && call == null);
        }
    }

    private void load(String address) {
        next = address;
        webView.loadUrl(address);
    }

    @Override
    protected void onStart() {
        super.onStart();
        // Android takes the service only from an app that shows.
        if (call != null) startCallService();
        if (notifications != null) notifications.onStart();
        if (speech != null) speech.onShow();
    }

    @Override
    protected void onResume() {
        super.onResume();
        Tap.show(onTap);
        // On a return Android can take a view's wish for the screen as the window's own, and
        // then the screen stays on for good. This gives the window its own flags again, and
        // Android adds the wish of a view that still has one. It must run after the resume.
        frame.post(() -> getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON));
    }

    @Override
    protected void onPause() {
        Tap.hide(onTap);
        super.onPause();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (notifications != null) notifications.onStop();
        if (speech != null && call == null) speech.breakOff();
        // An office can set a cookie with no new page.
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        clock.removeCallbacksAndMessages(null);
        shareClock.removeCallbacksAndMessages(null);
        shareReader.shutdown();
        if (tooOld != null) tooOld.dismiss();
        if (otherAddress != null) otherAddress.dismiss();
        if (company != null) company.end();
        if (files != null) files.closeQuestion();
        Push.stopListening(onNewAddress);
        refuse();
        afterCall = null;
        tapped = null;
        showCall(null);
        if (notifications != null) notifications.closeQuestion();
        if (speech != null) speech.close();
        if (channel != null) channel.end();
        if (webView != null) webView.destroy();
        for (WebView window : windows) window.destroy();
        super.onDestroy();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setUp(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        // An office tells people to leave a web view, which "wv" marks
        // (shared/in-app-view.ts).
        settings.setUserAgentString(
            settings.getUserAgentString().replace("; wv)", ")") + " IsomuxApp/" + BuildConfig.VERSION_NAME
        );
        view.setWebViewClient(new OfficeClient());
        view.setWebChromeClient(new OfficeChrome());
        view.setDownloadListener((address, agent, disposition, type, size) -> files.download(address, agent, disposition, type));
    }

    private void fail() {
        if (isFinishing()) return;
        setResult(RESULT_FAILED);
        finish();
    }

    /**
     * Another site opens in the phone's browser. A mail address or a number
     * opens its app, but only from a tap. No other app opens.
     */
    private void leave(Uri address, boolean tapped) {
        String state = CompanyAnswer.stateOf(address.toString());
        if (state != null) {
            company.open(address, state);
            return;
        }
        boolean contact = address.getScheme() != null && CONTACTS.contains(address.getScheme().toLowerCase(Locale.ROOT));
        if (Origin.of(address) != null || (contact && tapped)) Outside.open(this, address);
    }

    private class OfficeClient extends WebViewClient {

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return false;
            if (origin.equals(Origin.of(request.getUrl()))) {
                next = request.getUrl().toString();
                return false;
            }
            leave(request.getUrl(), request.hasGesture());
            return true;
        }

        /** Comes when the new page takes the place of the old one. */
        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            refuse();
            notifications.closeQuestion();
            speech.silence();
            fill(getColor(R.color.office_background));
            channel.onLoad();
            // After onLoad(): a tap that goes on now waits for the new page.
            showCall(null);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            // A page that said hello has it already.
            if (!channel.heard()) share();
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            opened = true;
            // The web view writes its cookies late, and Android can end the app
            // before onStop(): a person who just signed in would be signed out.
            CookieManager.getInstance().flush();
        }

        // Android puts its own error page over the office's, so each failure of
        // the main frame ends the view.
        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) fail();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (!request.isForMainFrame() || response.getStatusCode() < 500) return;
            // A proxy answers for an office that is down. A locked office has a page.
            for (String header : response.getResponseHeaders().keySet()) {
                if (!"X-Isomux-Locked".equalsIgnoreCase(header)) continue;
                locked = true;
                return;
            }
            fail();
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            // A picture's certificate comes here too, and that is no failure.
            if (page(error.getUrl()).equals(page(next))) fail();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Android can end the page's process, for example for its memory.
            refuse();
            channel.close();
            showCall(null);
            notifications.closeQuestion();
            speech.silence();
            frame.removeView(view);
            view.destroy();
            webView = null;
            long now = SystemClock.elapsedRealtime();
            deaths.removeIf((death) -> now - death > MINUTE_MS);
            deaths.add(now);
            if (!opened || deaths.size() > 3) fail();
            else show(getIntent().getStringExtra(ORIGIN));
            return true;
        }
    }

    private class OfficeChrome extends WebChromeClient {

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> page, FileChooserParams wanted) {
            files.choose(page, wanted);
            return true;
        }

        /** For the office's own page only, never a page of another site inside it. */
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            if (!origin.equals(Origin.of(request.getOrigin())) || asked != null || isFinishing()) {
                request.deny();
                return;
            }
            asked = request;
            if (VoiceConsent.has(OfficeActivity.this, origin)) askPhone();
            else askPerson();
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request != asked) return;
            // It takes no answer any more.
            asked = null;
            closeDialog();
        }

        /** A new window: Android gives its address only to a web view. */
        @Override
        public boolean onCreateWindow(WebView view, boolean dialog, boolean tapped, Message result) {
            if (!tapped) return false;
            // A sign-in at a provider opens an empty window in the tap, and
            // gives it the address after a request.
            WebView window = new WebView(OfficeActivity.this);
            window.getSettings().setJavaScriptEnabled(true);
            windows.add(window);
            window.setWebViewClient(
                new WebViewClient() {
                    @Override
                    public void onPageStarted(WebView started, String url, Bitmap icon) {
                        take(Uri.parse(url));
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView started, WebResourceRequest request) {
                        take(request.getUrl());
                        return true;
                    }

                    // Android ends the app when one of its web views does not answer.
                    @Override
                    public boolean onRenderProcessGone(WebView gone, RenderProcessGoneDetail detail) {
                        if (windows.remove(window)) window.destroy();
                        return true;
                    }

                    private boolean taken;

                    private void take(Uri address) {
                        if (taken || "about".equals(address.getScheme())) return;
                        taken = true;
                        window.stopLoading();
                        // Not window.post(): it waits until the view is on the screen.
                        // Not the clock: show() empties it.
                        new Handler(Looper.getMainLooper()).post(
                            () -> {
                                if (windows.remove(window)) window.destroy();
                            }
                        );
                        // The phone's browser does not hold the office's sign-in.
                        if (origin.equals(Origin.of(address))) {
                            if (webView != null) load(address.toString());
                        } else leave(address, true);
                    }
                }
            );
            ((WebView.WebViewTransport) result.obj).setWebView(window);
            result.sendToTarget();
            return true;
        }
    }

    /** The space beside the page takes the page's color, and the signs in the bars stand on it. */
    private void fill(int color) {
        frame.setBackgroundColor(color);
        double light = 0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), frame);
        bars.setAppearanceLightStatusBars(light > 127);
        bars.setAppearanceLightNavigationBars(light > 127);
    }

    private void showCall(String text) {
        if (text == null) {
            if (call == null) return;
            call = null;
            CallService.stop(this);
            if (!getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) speech.breakOff();
            if (leaveDialog != null) leaveDialog.dismiss();
            leaveDialog = null;
            Runnable goesOn = tapped;
            tapped = null;
            goAfterCall();
            if (goesOn != null) goesOn.run();
            return;
        }
        call = text;
        if (!getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) return;
        startCallService();
        SharedPreferences kept = getSharedPreferences("office", MODE_PRIVATE);
        if (kept.getBoolean("askedNotifications", false)) return;
        kept.edit().putBoolean("askedNotifications", true).apply();
        permission.ask(() -> {
            // The one from before the yes does not show.
            if (call != null) startCallService();
        });
    }

    private void startCallService() {
        Bundle words = getIntent().getBundleExtra(CALL);
        String end = channel.canEndCall() ? words.getString("end") : null;
        CallService.start(this, call, words.getString("channel"), end, channel::endCall);
    }

    private void leaveOffice() {
        afterHangUp(this::finish, null);
    }

    /** With a call, it asks the person first. ifItEnds: what comes when the call ends by itself under the question, or null. */
    private void afterHangUp(Runnable then, Runnable ifItEnds) {
        if (call == null) {
            then.run();
            return;
        }
        // The person hung up a moment ago.
        if (afterCall != null) return;
        if (leaveDialog != null) leaveDialog.dismiss();
        tapped = ifItEnds;
        Bundle words = getIntent().getBundleExtra(CALL);
        leaveDialog = new AlertDialog.Builder(this)
            .setTitle(words.getString("leave"))
            .setPositiveButton(words.getString("end"), (shown, button) -> {
                tapped = null;
                hangUp(then);
            })
            .setNegativeButton(words.getString("stay"), (shown, button) -> tapped = null)
            .setOnCancelListener((shown) -> tapped = null)
            .show();
    }

    /** The page first sends what the person said last. */
    private void hangUp(Runnable then) {
        if (call == null) {
            then.run();
            return;
        }
        afterCall = then;
        if (channel.endCall()) new Handler(Looper.getMainLooper()).postDelayed(this::goAfterCall, LAST_WORDS_MS);
        else goAfterCall();
    }

    private void goAfterCall() {
        Runnable then = afterCall;
        afterCall = null;
        if (then != null) then.run();
    }

    /** Gives the page what the person shared to this office, now or when it says hello. */
    private void share() {
        shareClock.removeCallbacksAndMessages(null);
        Share share = Share.waiting(shares, origin);
        if (share == null) return;
        if (channel.isSignedIn() && channel.takesShare()) channel.share(share.message());
        else if (channel.isSignedIn()) refuseShares();
        else if (!channel.heard() && !locked && webView != null && webView.getProgress() == 100) {
            shareClock.postDelayed(
                () -> {
                    if (!channel.heard()) refuseShares();
                },
                AppChannel.HELLO_MS
            );
        }
    }

    /** The office is older than this. */
    private void refuseShares() {
        Share.forget(shares, origin);
        tooOld = new AlertDialog.Builder(this)
            .setMessage(R.string.share_too_old)
            .setPositiveButton(R.string.close, null)
            .show();
    }

    /** The person tapped a notification, of this office or of another one, shared something, or opened a link. */
    private void takeTap() {
        if (isFinishing()) return;
        Tap tap = Tap.take();
        if (tap == null || (tap.office() == null && tap.link() == null)) return;
        // The first screen asks before it opens a link, also one of this office.
        boolean isHere = tap.link() == null && origin.equals(tap.office());
        if (isHere && tap.path() == null) {
            share();
            return;
        }
        Runnable go = () -> {
            if (isHere) {
                channel.open(tap.path());
                return;
            }
            // The first screen opens it.
            Tap.put(tap);
            finish();
        };
        afterHangUp(go, go);
    }

    /** Who gets the person's voice in this office. */
    private void askPerson() {
        Bundle words = getIntent().getBundleExtra(VOICE);
        dialog = new AlertDialog.Builder(this)
            .setTitle(words.getString("title"))
            .setMessage(words.getString("text"))
            .setPositiveButton(words.getString("agree"), (shown, button) -> {
                VoiceConsent.give(this, origin);
                askPhone();
            })
            .setNegativeButton(words.getString("decline"), (shown, button) -> refuse())
            .setNeutralButton(words.getString("privacy"), null)
            .setOnCancelListener((shown) -> refuse())
            .create();
        // A tap beside it is no answer.
        dialog.setCanceledOnTouchOutside(false);
        dialog.show();
        // Set here, so that the dialog stays behind the phone's browser.
        dialog
            .getButton(AlertDialog.BUTTON_NEUTRAL)
            .setOnClickListener((button) -> Outside.open(this, Uri.parse(words.getString("privacyUrl"))));
    }

    /** Android's own question, for what the person did not allow the app yet. */
    private void askPhone() {
        if (asked == null) return;
        List<String> missing = new ArrayList<>();
        for (String resource : asked.getResources()) {
            String permission = PERMISSIONS.get(resource);
            if (permission != null && !has(permission)) missing.add(permission);
        }
        if (missing.isEmpty()) {
            answer(asked);
            asked = null;
        } else askForPhone.launch(missing.toArray(new String[0]));
    }

    private void refuse() {
        if (asked != null) asked.deny();
        asked = null;
        closeDialog();
    }

    private void closeDialog() {
        if (dialog != null) dialog.dismiss();
        dialog = null;
    }

    private boolean has(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    /** Gives the page what the person allowed the app. */
    private void answer(PermissionRequest request) {
        List<String> allowed = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = PERMISSIONS.get(resource);
            if (permission != null && has(permission)) allowed.add(resource);
        }
        if (allowed.isEmpty()) request.deny();
        else request.grant(allowed.toArray(new String[0]));
    }
}
