package com.isomux.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.junit.Test;

public class PhoneVoiceTest {

    /** What a page compares with its own "en-US". Some engines write eng_USA. */
    @Test
    public void namesALanguageAsAPageDoes() {
        for (String[] one : new String[][] {
            { "en", "US", "en-US" },
            { "eng", "USA", "en-US" },
            { "spa", "ESP", "es-ES" },
            { "zho", "CHN", "zh-CN" },
            { "cmn", "CN", "zh-CN" },
            { "ca", "", "ca" },
            { "es", "419", "es-419" },
            { "yue", "HK", "yue-HK" },
        }) assertEquals(one[2], PhoneVoice.tag(new Locale(one[0], one[1])));
        assertEquals("en-GB", PhoneVoice.tag(new Locale("eng", "GBR", "f00")));
    }

    /** The text of a reply goes to no server. */
    @Test
    public void offersOnlyAVoiceThatIsOnThePhone() {
        assertTrue(PhoneVoice.isOffline("en-us-x-sfg-local", false, Set.of("networkTimeoutMs")));
        assertTrue(PhoneVoice.isOffline("en-us-x-sfg-local", false, null));
        assertFalse(PhoneVoice.isOffline("en-us-x-sfg-network", true, Set.of()));
        assertFalse(PhoneVoice.isOffline("es-es-x-eea-local", false, Set.of("notInstalled")));
        // Each of the two alone: which voice reads then is open.
        assertFalse(PhoneVoice.isOffline("en-US-language", false, null));
        assertFalse(PhoneVoice.isOffline("en-us", false, Set.of("legacySetLanguageVoice")));
    }

    @Test
    public void readsNoLanguageInTheVoiceOfAnother() {
        PhoneVoice british = new PhoneVoice("b", "en-GB", 500);
        PhoneVoice american = new PhoneVoice("a", "en-US", 400);
        PhoneVoice catalan = new PhoneVoice("c", "ca-ES", 300);
        List<PhoneVoice> voices = List.of(british, american, catalan);
        assertEquals(american, PhoneVoice.pick(voices, "en-US"));
        assertEquals(british, PhoneVoice.pick(voices, "en-AU"));
        assertEquals(catalan, PhoneVoice.pick(voices, "ca"));
        for (String lang : new String[] { "es-ES", "" }) assertNull(PhoneVoice.pick(voices, lang));
    }
}
