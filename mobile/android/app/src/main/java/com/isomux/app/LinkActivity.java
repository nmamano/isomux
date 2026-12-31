package com.isomux.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/**
 * Where "Open in the Isomux app" goes: it brings the app to the front, and shows nothing itself.
 * Any app can start it with any address. The first screen reads the address, and asks the person.
 * The answer of a company's sign-in comes here too, when the browser has no sign-in tab.
 */
public class LinkActivity extends Activity {

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        finish();
        if (saved != null) return;
        Uri address = getIntent().getData();
        if (address != null && CompanyAnswer.PATH.equals(address.getPath())) {
            // Closes the browser's page, which stands over the office.
            if (CompanySignIn.bring(address.toString())) startActivity(
                new Intent(this, OfficeActivity.class).addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
            );
            return;
        }
        // Without a link in it, an open office stays.
        boolean hasLink = address != null && address.getFragment() != null && !address.getFragment().isEmpty();
        if (hasLink) Tap.put(Tap.ofLink(address.toString()));
        // The same as the app's icon: it leaves an open office as it is.
        Intent app = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (app != null) startActivity(app);
    }
}
