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
import java.util.ArrayList;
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
        put(id, office, System.currentTimeMillis() - hoursAgo * HOUR_MS, items);
    }

    private void put(String id, Origin office, long date, Share.Item... items) throws IOException {
        Share.put(root, new Share(id, office == null ? null : office.text(), "text of " + id, List.of(items), date));
    }

    /** The office's page asks for the agent of each one that comes. */
    private List<String> comes(Origin office) {
        List<String> ids = new ArrayList<>();
        for (String id; (id = waits(office)) != null; Share.end(root, office, id)) ids.add(id);
        return ids;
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
    public void eachOneWaitsForItsOfficeTheOldestFirst() throws Exception {
        assertNull(waits(ANAS));
        share("one", ANAS, 2);
        share("two", OTHER, 1);
        share("three", ANAS, 0);
        // Its copy took longer.
        share("zero", ANAS, 3);
        assertEquals(List.of("one", "three", "two", "zero"), kept());
        // The page can say hello again, and it has the first one already.
        assertEquals("zero", waits(ANAS));
        assertEquals("zero", waits(ANAS));
        assertEquals(List.of("zero", "one", "three"), comes(ANAS));
        assertEquals(List.of("two"), kept());
        assertEquals("two", waits(OTHER));
    }

    /** Else the page would change what it asks about, while the person reads it. */
    @Test
    public void ofOneMomentTheyHaveAnOrderToo() throws Exception {
        long now = System.currentTimeMillis();
        for (String id : List.of("d", "a", "e", "c", "b")) put(id, ANAS, now);
        assertEquals(List.of("a", "b", "c", "d", "e"), comes(ANAS));
    }

    @Test
    public void withNoOfficeTheyWaitForTheFirstOne() throws Exception {
        assertFalse(Share.hasNoOffice(root));
        share("one", null, 2, new byte[] { 7 });
        share("two", null, 1);
        assertTrue(Share.hasNoOffice(root));
        // An office that is in the list, but was not open yet.
        share("three", OTHER, 0);
        assertTrue(Share.hasNoOffice(root));
        assertNull(waits(ANAS));
        Share.give(root, ANAS);
        assertFalse(Share.hasNoOffice(root));
        assertEquals("one", waits(ANAS));
        assertEquals("Bw==", read("one", 0, 0).getString("data"));
        // They have an office now.
        Share.give(root, OTHER);
        assertEquals(List.of("one", "two"), comes(ANAS));
        assertEquals(List.of("three"), comes(OTHER));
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
    public void newOnesWaitWhileThePageReads() throws Exception {
        share("one", ANAS, 2, new byte[] { 7 });
        Share.begin(root, ANAS, "one");
        share("two", ANAS, 1);
        share("three", ANAS, 0);
        assertNull(waits(ANAS));
        assertEquals("Bw==", read("one", 0, 0).getString("data"));
        Share.end(root, ANAS, "one");
        assertEquals(List.of("two", "three"), comes(ANAS));
    }

    /** The next office can be too old to say hello, and the app must see that something waits for it. */
    @Test
    public void whatOnePageReadsHoldsNoOtherOfficeBack() throws Exception {
        share("one", ANAS, 1);
        Share.begin(root, ANAS, "one");
        share("two", OTHER, 0);
        assertEquals("two", waits(OTHER));
        assertNull(waits(ANAS));
    }

    @Test
    public void aNewPageCanReadItAgain() throws Exception {
        share("one", ANAS, 1);
        Share.begin(root, ANAS, "one");
        share("two", ANAS, 0);
        assertNull(waits(ANAS));
        Share.restart(root);
        assertEquals(List.of("one", "two"), comes(ANAS));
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
    public void eachOneGoesAfterADay() throws Exception {
        share("one", ANAS, 23);
        share("two", ANAS, 25);
        share("three", null, 25);
        assertFalse(Share.hasNoOffice(root));
        assertEquals(List.of("one"), kept());
        assertEquals(List.of("one"), comes(ANAS));
    }

    /** A large file can take the page over the end of the day. */
    @Test
    public void notWhileThePageReadsIt() throws Exception {
        share("one", ANAS, 0, new byte[] { 7 });
        Share.begin(root, ANAS, "one");
        put("one", ANAS, System.currentTimeMillis() - 25 * HOUR_MS, new Share.Item("file 0", "text/plain", 1));
        share("two", ANAS, 0);
        assertEquals("Bw==", read("one", 0, 0).getString("data"));
        Share.restart(root);
        assertEquals(List.of("two"), kept());
    }

    /** The office leaves the app, or is too old to take them. */
    @Test
    public void allGoWithTheirOffice() throws Exception {
        share("one", ANAS, 2);
        share("two", OTHER, 1);
        share("three", ANAS, 0);
        Share.begin(root, ANAS, "one");
        Share.forget(root, ANAS);
        assertEquals(List.of("two"), kept());
        assertEquals("two", waits(OTHER));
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
