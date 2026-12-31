package com.isomux.app;

import java.util.Set;

/**
 * What Google's Play services on the phone answer to a request for an address. The
 * words are those of Google's own library (firebase-messaging, GmsRpc).
 * Only java, so that a test on the computer can run it.
 */
final class GoogleAnswer {

    /** Play services put it before the token that they give. */
    static final String KID = "0:office";

    static final String NO_ANSWER = "no-answer";
    static final String NO_GOOGLE = "no-google";
    static final String REFUSED = "refused";

    private static final String PUSH_SERVICE = "https://fcm.googleapis.com/fcm/send/";
    /** For Google these are no last word. */
    private static final Set<String> FOR_NOW = Set.of(
        "SERVICE_NOT_AVAILABLE",
        "INTERNAL_SERVER_ERROR",
        "InternalServerError",
        "TIMEOUT"
    );

    /** There is no address. */
    static final class None extends Exception {

        /** One of the three above: the page has a text for each. */
        final String reason;

        None(String reason, String why) {
            super(why);
            this.reason = reason;
        }
    }

    private GoogleAnswer() {}

    /** Where the office sends its messages. id and error: of the answer, each may be null. */
    static String endpoint(String id, String error) throws None {
        if (id == null) throw none(error);
        String token = id.startsWith(KID + ":") ? id.substring(KID.length() + 1) : id;
        if (!token.matches("[\\w:-]{1,1000}")) throw new None(REFUSED, "no token");
        return PUSH_SERVICE + token;
    }

    /** Returns when the address takes no message any more. */
    static void ended(boolean done, String error) throws None {
        if (!done) throw none(error);
    }

    private static None none(String error) {
        return new None(error == null || FOR_NOW.contains(error) ? NO_ANSWER : REFUSED, String.valueOf(error));
    }
}
