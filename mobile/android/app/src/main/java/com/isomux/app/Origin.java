package com.isomux.app;

import android.net.Uri;
import java.util.Locale;

/** Scheme, host and port of an address. */
record Origin(String scheme, String host, int port) {

    /** Null for an address that is not http or https. */
    static Origin of(String address) {
        return address == null ? null : of(Uri.parse(address));
    }

    static Origin of(Uri address) {
        if (address.getScheme() == null || address.getHost() == null) return null;
        String scheme = address.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) return null;
        int port = address.getPort();
        if (port == -1) port = scheme.equals("https") ? 443 : 80;
        return new Origin(scheme, address.getHost().toLowerCase(Locale.ROOT), port);
    }

    /** The one written form, for what the app stores. */
    String text() {
        return scheme + "://" + host + ":" + port;
    }
}
