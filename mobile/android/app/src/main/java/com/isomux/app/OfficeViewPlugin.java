package com.isomux.app;

import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * OfficeView for the first screen (mobile/web/main.ts): opens an office over
 * it, and opens other pages in the phone's browser.
 */
@CapacitorPlugin(name = "OfficeView")
public class OfficeViewPlugin extends Plugin {

    /**
     * open({url, origin}) resolves with {ended: "closed"} when the person went
     * back from the office, or "failed" when a page of it did not load.
     */
    @PluginMethod
    public void open(PluginCall call) {
        Origin origin = Origin.of(call.getString("origin"));
        String url = call.getString("url");
        if (origin == null || !origin.equals(Origin.of(url))) {
            call.reject("bad address");
            return;
        }
        Intent intent = new Intent(getContext(), OfficeActivity.class);
        intent.putExtra(OfficeActivity.URL, url);
        intent.putExtra(OfficeActivity.ORIGIN, call.getString("origin"));
        startActivityForResult(call, intent, "officeEnded");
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
