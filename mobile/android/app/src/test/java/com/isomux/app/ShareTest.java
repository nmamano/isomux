package com.isomux.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Random;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** What a share does between two apps comes in the phone test (mobile/test/android.ts). */
public class ShareTest {

    private static final Origin ANAS = new Origin("https", "office.example.com", 443);
    private static final Origin OTHER = new Origin("https", "other.example.com", 443);
    private static final long HOUR_MS = 60 * 60 * 1_000L;

    @Rule
    public TemporaryFolder temporary = new TemporaryFolder();

    private File root;

    @Before
    public void start() {
        root = new File(temporary.getRoot(), "shares");
        Share.restart(root);
    }

    /** As ShareActivity: first the files, then put(). */
    private void share(String id, Origin office, long hoursAgo, byte[]... files) throws IOException {
        File folder = Share.folder(root, id);
        assertTrue(folder.mkdirs());
        Share.Item[] items = new Share.Item[files.length];
        for (int at = 0; at < files.length; at++) {
            Files.write(new File(folder, "" + at).toPath(), files[at]);
            items[at] = new Share.Item("file " + at, "text/plain", files[at].length);
        }
        long date = System.currentTimeMillis() - hoursAgo * HOUR_MS;
        Share.put(root, new Share(id, office == null ? null : office.text(), "text of " + id, List.of(items), date));
    }

    private String waits(Origin office) {
        Share share = Share.waiting(root, office);
        return share == null ? null : share.id();
    }

    private List<String> kept() {
        String[] ids = root.list();
        Arrays.sort(ids);
        return List.of(ids);
    }

    private JSONObject read(String id, int file, long offset) {
        return Share.read(root, ANAS, id, file, offset);
    }

    private void refuses(JSONObject part) throws JSONException {
        assertTrue(part.toString(), part.getBoolean("error"));
        assertFalse(part.has("data"));
    }

    @Test
    public void onlyTheNewestWaitsAndOnlyForItsOffice() throws Exception {
        share("one", ANAS, 1);
        assertEquals("one", waits(ANAS));
        assertNull(waits(OTHER));
        share("two", OTHER, 0);
        assertNull(waits(ANAS));
        assertEquals("two", waits(OTHER));
        assertEquals(List.of("two"), kept());
    }

    @Test
    public void withNoOfficeItWaitsForTheFirstOne() throws Exception {
        assertFalse(Share.hasNoOffice(root));
        share("one", null, 0, new byte[] { 7 });
        assertTrue(Share.hasNoOffice(root));
        assertNull(waits(ANAS));
        Share.give(root, ANAS);
        assertFalse(Share.hasNoOffice(root));
        assertEquals("one", waits(ANAS));
        assertEquals("Bw==", read("one", 0, 0).getString("data"));
        // It has an office now.
        Share.give(root, OTHER);
        assertEquals("one", waits(ANAS));
    }

    @Test
    public void thePageGetsNameTypeSizeAndText() throws Exception {
        share("one", ANAS, 0, new byte[3]);
        JSONObject message = Share.waiting(root, ANAS).message();
        assertEquals("share", message.getString("type"));
        assertEquals("one", message.getString("id"));
        assertEquals("text of one", message.getString("text"));
        assertEquals(1, message.getJSONArray("files").length());
        JSONObject file = message.getJSONArray("files").getJSONObject(0);
        assertEquals("file 0", file.getString("name"));
        assertEquals("text/plain", file.getString("mime"));
        assertEquals(3, file.getInt("size"));
        assertFalse(new Share("two", null, "", List.of(), 0).message().has("text"));
    }

    @Test
    public void aNewOneWaitsWhileThePageReads() throws Exception {
        share("one", ANAS, 2, new byte[] { 7 });
        Share.begin(root, ANAS, "one");
        share("two", ANAS, 1);
        share("three", ANAS, 0);
        assertNull(waits(ANAS));
        assertEquals(List.of("one", "three"), kept());
        assertEquals("Bw==", read("one", 0, 0).getString("data"));
        Share.end(root, ANAS, "one");
        assertEquals("three", waits(ANAS));
        assertEquals(List.of("three"), kept());
    }

    @Test
    public void aNewPageCanReadItAgain() throws Exception {
        share("one", ANAS, 1);
        Share.begin(root, ANAS, "one");
        assertNull(waits(ANAS));
        Share.restart(root);
        assertEquals("one", waits(ANAS));
        // But not when a newer one came.
        Share.begin(root, ANAS, "one");
        share("two", ANAS, 0);
        Share.restart(root);
        assertEquals("two", waits(ANAS));
        assertEquals(List.of("two"), kept());
    }

    /** The id comes from the page. */
    @Test
    public void anIdOfAnotherOfficeIsUnknown() throws Exception {
        share("one", OTHER, 0, new byte[] { 7 });
        for (String id : new String[] { "one", "none", "", "../shares/one" }) {
            Share.begin(root, ANAS, id);
            assertEquals(id, "one", waits(OTHER));
            refuses(Share.read(root, ANAS, id, 0, 0));
            Share.end(root, ANAS, id);
            assertEquals(id, "one", waits(OTHER));
        }
        assertEquals("Bw==", Share.read(root, OTHER, "one", 0, 0).getString("data"));
    }

    @Test
    public void thePartsMakeTheFile() throws Exception {
        byte[] file = new byte[600 * 1024];
        new Random(1).nextBytes(file);
        share("one", ANAS, 0, new byte[0], file);
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        int parts = 0;
        for (boolean last = false; !last; parts++) {
            JSONObject part = read("one", 1, all.size());
            assertEquals("share-part", part.getString("type"));
            assertEquals("one", part.getString("id"));
            assertEquals(1, part.getInt("file"));
            assertEquals(all.size(), part.getLong("offset"));
            byte[] bytes = Base64.getDecoder().decode(part.getString("data"));
            assertTrue(bytes.length > 0 && bytes.length <= 256 * 1024);
            all.write(bytes);
            last = part.getBoolean("last");
        }
        assertArrayEquals(file, all.toByteArray());
        assertEquals(3, parts);
        JSONObject empty = read("one", 0, 0);
        assertEquals("", empty.getString("data"));
        assertTrue(empty.getBoolean("last"));
    }

    @Test
    public void noPartOfWhatIsNotThere() throws Exception {
        share("one", ANAS, 0, new byte[3], new byte[3]);
        // As a file that is too large: the page knows its size only.
        assertTrue(new File(Share.folder(root, "one"), "1").delete());
        for (long[] at : new long[][] { { -1, 0 }, { 2, 0 }, { 1, 0 }, { 0, -1 }, { 0, 4 } }) {
            JSONObject part = read("one", (int) at[0], at[1]);
            refuses(part);
            assertEquals("one", part.getString("id"));
            assertEquals(at[0], part.getLong("file"));
            assertEquals(at[1], part.getLong("offset"));
        }
    }

    @Test
    public void itGoesAfterADay() throws Exception {
        share("one", ANAS, 23);
        assertEquals("one", waits(ANAS));
        Share.end(root, ANAS, "one");
        share("two", ANAS, 25);
        assertNull(waits(ANAS));
        Share.restart(root);
        assertEquals(List.of(), kept());
    }

    @Test
    public void itGoesWithItsOffice() throws Exception {
        share("one", ANAS, 1);
        Share.forget(root, OTHER);
        assertEquals("one", waits(ANAS));
        Share.begin(root, ANAS, "one");
        share("two", OTHER, 0);
        Share.forget(root, ANAS);
        assertEquals(List.of("two"), kept());
    }

    /** ShareActivity still copies files when the app starts, or it ended in the middle. */
    @Test
    public void aNewStartKeepsACopyThatGoesOn() throws Exception {
        share("one", ANAS, 0);
        Share.begin(root, ANAS, "one");
        File goesOn = Share.folder(root, "goes on");
        File ended = Share.folder(root, "ended");
        for (File folder : List.of(goesOn, ended)) {
            assertTrue(folder.mkdirs());
            Files.write(new File(folder, "0").toPath(), new byte[1]);
        }
        assertTrue(ended.setLastModified(System.currentTimeMillis() - 25 * HOUR_MS));
        Share.sweep(root);
        assertEquals("one", waits(ANAS));
        assertEquals(List.of("goes on", "one"), kept());
    }
}
