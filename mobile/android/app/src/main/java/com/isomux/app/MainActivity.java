package com.isomux.app;

import android.graphics.Color;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;

/** The first screen. */
public class MainActivity extends BridgeActivity {

    private boolean newStart;
    private final Runnable onTap = this::tellOfTap;

    /**
     * True once, and only when the person started the app. Android also makes
     * this screen again, under an open office or after the person left it.
     */
    boolean takeNewStart() {
        boolean taken = newStart;
        newStart = false;
        return taken;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The icon brings the open app to the front only when the icon also
        // started it. After another start, such as "Open" in the store,
        // Android puts a second first screen over the open office.
        if (!isTaskRoot()) finish();
        newStart = savedInstanceState == null;
        registerPlugin(OfficeViewPlugin.class);
        bridgeBuilder.addWebViewListener(
            new WebViewListener() {
                /**
                 * The app's web views share one page process, so an office's
                 * crash ends this page too. Without an answer, Android then
                 * ends the app. A new first screen starts under the office,
                 * with that office as the stored one, and the old page's
                 * OfficeView.open has nobody left to answer.
                 */
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    if (!isFinishing() && !isDestroyed()) recreate();
                    return true;
                }
            }
        );
        super.onCreate(savedInstanceState);
        if (!isFinishing()) {
            getOnBackPressedDispatcher().addCallback(
                this,
                new OnBackPressedCallback(true) {
                    /** Only the demo has steps to go back through. */
                    @Override
                    public void handleOnBackPressed() {
                        if (getBridge().getWebView().canGoBack()) {
                            getBridge().getWebView().goBack();
                            return;
                        }
                        setEnabled(false);
                        getOnBackPressedDispatcher().onBackPressed();
                        setEnabled(true);
                    }
                }
            );
        }
        // Both bars stand on our dark background, also on a phone in light mode.
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
    }

    @Override
    public void onResume() {
        super.onResume();
        Tap.show(onTap);
    }

    @Override
    public void onPause() {
        Tap.hide(onTap);
        super.onPause();
    }

    private void tellOfTap() {
        PluginHandle office = getBridge() == null ? null : getBridge().getPlugin("OfficeView");
        if (office != null) ((OfficeViewPlugin) office.getInstance()).tellOfTap();
    }

    @Override
    protected void load() {
        if (!isFinishing()) {
            super.load();
            return;
        }
        // Capacitor made the web view before this. Left alone, it has no answer
        // when the shared page process ends, and Android then ends the app.
        WebView unused = findViewById(com.getcapacitor.android.R.id.webview);
        if (unused == null) return;
        ((ViewGroup) unused.getParent()).removeView(unused);
        unused.destroy();
    }
}
