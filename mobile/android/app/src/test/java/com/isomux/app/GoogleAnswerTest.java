package com.isomux.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import org.junit.Test;

public class GoogleAnswerTest {

    private static final String TOKEN = "name-of-the_phone:not-A-real_token-0123456789";

    private static String whyNot(String id, String error) {
        return assertThrows(GoogleAnswer.None.class, () -> GoogleAnswer.endpoint(id, error)).reason;
    }

    @Test
    public void givesTheAddressOfAToken() throws Exception {
        String endpoint = "https://fcm.googleapis.com/fcm/send/" + TOKEN;
        assertEquals(endpoint, GoogleAnswer.endpoint(GoogleAnswer.KID + ":" + TOKEN, null));
        assertEquals(endpoint, GoogleAnswer.endpoint(TOKEN, null));
    }

    @Test
    public void takesOnlyATokenIntoTheAddress() {
        for (String id : new String[] { "", GoogleAnswer.KID + ":", "a/../b", "a?b", "a b", "|ID|1|:" + TOKEN }) {
            assertEquals(id, GoogleAnswer.REFUSED, whyNot(id, null));
        }
    }

    @Test
    public void saysWhetherAnotherTryCanHelp() {
        for (String error : new String[] { null, "SERVICE_NOT_AVAILABLE", "INTERNAL_SERVER_ERROR", "TIMEOUT" }) {
            assertEquals(error, GoogleAnswer.NO_ANSWER, whyNot(null, error));
        }
        assertEquals(GoogleAnswer.REFUSED, whyNot(null, "INVALID_SENDER"));
        assertThrows(GoogleAnswer.None.class, () -> GoogleAnswer.ended(false, null));
    }
}
