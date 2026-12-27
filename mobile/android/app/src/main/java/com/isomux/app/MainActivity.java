package com.isomux.app;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

/** The first screen. */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The icon brings the open app to the front only when the icon also
        // started it. After another start, such as "Open" in the store,
        // Android puts a second first screen over the open office.
        if (!isTaskRoot()) finish();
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
        // Both bars stand on our dark background, also on a phone in light mode.
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
    }

    @Override
    protected void load() {
        if (!isFinishing()) super.load();
    }
}
