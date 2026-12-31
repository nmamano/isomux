package com.isomux.app;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;

/**
 * The way back of a sign-in with a company account (internal-docs/mobile-apps.md, section 2). The
 * office marks the sign-in in its "state", and its answer comes to the phone's sign-in tab at an
 * address that only our app can take.
 *
 * @param office the office that gave the answer, as it names itself
 * @param query the query of the office's callback, as it came
 * @param state null when the answer has none
 */
record CompanyAnswer(String office, String query, String state) {

    static final String HOST = "isomux.com";
    static final String PATH = "/app/signed-in";

    /** The state of a sign-in that an office began for this app. Null for any other address. */
    static String stateOf(String address) {
        URI parts = read(address);
        String state = parts == null ? null : value("state", parts.getRawQuery());
        return state != null && state.startsWith("app.") ? state : null;
    }

    /** Null for an address that is no answer. */
    static CompanyAnswer of(String address) {
        URI parts = read(address);
        if (parts == null || !HOST.equalsIgnoreCase(parts.getHost()) || !PATH.equals(parts.getPath())) return null;
        String office = value("office", parts.getRawFragment());
        String query = value("answer", parts.getRawFragment());
        return office == null || query == null ? null : new CompanyAnswer(office, query, value("state", query));
    }

    private static URI read(String address) {
        if (address == null) return null;
        try {
            URI parts = new URI(address);
            return "https".equalsIgnoreCase(parts.getScheme()) && parts.getHost() != null ? parts : null;
        } catch (URISyntaxException wrong) {
            return null;
        }
    }

    /** The one with this name, decoded. Null when it is missing or stands twice. */
    private static String value(String name, String query) {
        String found = null;
        for (String pair : query == null ? new String[0] : query.split("&")) {
            if (!pair.startsWith(name + "=")) continue;
            if (found != null) return null;
            try {
                found = URLDecoder.decode(pair.substring(name.length() + 1), StandardCharsets.UTF_8.name());
            } catch (IllegalArgumentException | java.io.UnsupportedEncodingException wrong) {
                return null;
            }
        }
        return found;
    }
}
