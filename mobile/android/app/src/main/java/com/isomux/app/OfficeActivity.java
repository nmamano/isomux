package com.isomux.app;

import android.Manifest;
import android.annotation.SuppressLint;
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
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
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
import androidx.core.view.WindowInsetsCompat;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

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

    private static final long FIRST_PAGE_MS = 20_000;
    private static final long MINUTE_MS = 60_000;

    private static final Set<String> CONTACTS = Set.of("mailto", "tel", "sms");

    private Origin origin;
    private FrameLayout frame;
    private WebView webView;
    /** The first page of this web view arrived. */
    private boolean opened;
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
                    else finish();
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
        webView = new WebView(this);
        webView.setBackgroundColor(Color.TRANSPARENT);
        setUp(webView);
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

    private void load(String address) {
        next = address;
        webView.loadUrl(address);
    }

    @Override
    protected void onStop() {
        super.onStop();
        // An office can set a cookie with no new page.
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        clock.removeCallbacksAndMessages(null);
        refuse();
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
                if ("X-Isomux-Locked".equalsIgnoreCase(header)) return;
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
