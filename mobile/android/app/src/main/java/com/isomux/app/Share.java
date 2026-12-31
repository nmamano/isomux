package com.isomux.app;

import android.content.Context;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the person shared from another app, until an office's page has read it (internal-docs/
 * mobile-apps.md, section 7, "Sharing"). Each one is a folder: its files are 0, 1 and so on, and
 * ABOUT, which comes last. Call it on the main thread, but for read(). root: root().
 *
 * office: Origin.text(), or null when the app has none yet. text: may be empty.
 */
record Share(String id, String office, String text, List<Item> files, long date) {

    /** size: more than MOST_BYTES when the file is too large, and then it is not kept. */
    record Item(String name, String type, long size) {}

    static final int MOST_FILES = 20;
    /** MAX_UPLOAD_BYTES of shared/types/chat.ts. */
    static final long MOST_BYTES = 200L * 1024 * 1024;

    private static final int PART_BYTES = 256 * 1024;
    private static final long KEPT_MS = 24 * 60 * 60 * 1_000L;
    private static final String ABOUT = "about.json";

    /** The one that a page reads now. */
    private static String reading;

    static File root(Context context) {
        return new File(context.getFilesDir(), "shares");
    }

    /** Where the files of a new one go, before put(). */
    static File folder(File root, String id) {
        return new File(root, id);
    }

    /** It waits behind the older ones. */
    static void put(File root, Share share) throws IOException {
        try {
            JSONArray files = new JSONArray();
            for (Item file : share.files) {
                files.put(new JSONObject().put("name", file.name).put("type", file.type).put("size", file.size));
            }
            JSONObject about = new JSONObject()
                .putOpt("office", share.office)
                .put("text", share.text)
                .put("files", files)
                .put("date", share.date);
            File folder = folder(root, share.id);
            folder.mkdirs();
            Files.write(new File(folder, ABOUT).toPath(), about.toString().getBytes(StandardCharsets.UTF_8));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        tidy(root);
    }

    /** All that wait, the oldest first. */
    private static Stream<Share> waiting(File root) {
        return all(root)
            .stream()
            .filter((share) -> !share.id.equals(reading) && !share.isOld())
            .sorted(Comparator.comparingLong(Share::date).thenComparing(Share::id));
    }

    /** The one that the office's page can have now, or null: the next one comes after its end. */
    static Share waiting(File root, Origin office) {
        if (isOf(root, office, reading)) return null;
        return waiting(root).filter((share) -> office.text().equals(share.office)).findFirst().orElse(null);
    }

    /** Whether one waits for the first office of the app. */
    static boolean hasNoOffice(File root) {
        return waiting(root).anyMatch((share) -> share.office == null);
    }

    /** The person opens an office, which gets all that waits for the first one. */
    static void give(File root, Origin office) {
        for (Share share : waiting(root).collect(Collectors.toList())) {
            if (share.office != null) continue;
            try {
                put(root, new Share(share.id, office.text(), share.text, share.files, share.date));
            } catch (IOException full) {
                delete(root, share.id);
            }
        }
    }

    /** The page of an office says hello: what the one before read is over. */
    static void restart(File root) {
        reading = null;
        tidy(root);
    }

    /** The page of an office reads it. The id comes from the page: only one of its office counts. */
    static void begin(File root, Origin office, String id) {
        if (isOf(root, office, id)) reading = id;
    }

    static void end(File root, Origin office, String id) {
        if (!isOf(root, office, id)) return;
        if (id.equals(reading)) reading = null;
        delete(root, id);
    }

    private static boolean isOf(File root, Origin office, String id) {
        return all(root).stream().anyMatch((share) -> share.id.equals(id) && office.text().equals(share.office));
    }

    /** The office leaves the app, or is too old to take them. */
    static void forget(File root, Origin office) {
        for (Share share : all(root)) if (office.text().equals(share.office)) delete(root, share.id);
    }

    static void delete(File root, String id) {
        File folder = folder(root, id);
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) file.delete();
        folder.delete();
    }

    /** At a new start of the app: also what a copy that Android ended left, but not one that still goes on. */
    static void sweep(File root) {
        reading = null;
        tidy(root);
        String[] folders = root.list();
        if (folders == null) return;
        for (String id : folders) {
            if (System.currentTimeMillis() - folder(root, id).lastModified() > KEPT_MS) delete(root, id);
        }
    }

    JSONObject message() {
        try {
            JSONArray given = new JSONArray();
            for (Item file : files) {
                given.put(new JSONObject().put("name", file.name).put("mime", file.type).put("size", file.size));
            }
            JSONObject message = new JSONObject().put("type", "share").put("id", id).put("files", given);
            if (!text.isEmpty()) message.put("text", text);
            return message;
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** One part of a file, for the page of the office. On any thread. */
    static JSONObject read(File root, Origin office, String id, int file, long offset) {
        try {
            JSONObject part = new JSONObject()
                .put("type", "share-part")
                .put("id", id)
                .put("file", file)
                .put("offset", offset);
            for (Share share : all(root)) {
                if (!share.id.equals(id) || !office.text().equals(share.office)) continue;
                if (file < 0 || file >= share.files.size() || offset < 0) break;
                try (RandomAccessFile from = new RandomAccessFile(new File(folder(root, id), "" + file), "r")) {
                    if (offset > from.length()) break;
                    byte[] bytes = new byte[(int) Math.min(PART_BYTES, from.length() - offset)];
                    from.seek(offset);
                    from.readFully(bytes);
                    return part
                        .put("data", Base64.getEncoder().encodeToString(bytes))
                        .put("last", offset + bytes.length == from.length());
                } catch (IOException gone) {
                    break;
                }
            }
            return part.put("error", true);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static void tidy(File root) {
        for (Share share : all(root)) if (share.isOld() && !share.id.equals(reading)) delete(root, share.id);
    }

    private boolean isOld() {
        return Math.abs(System.currentTimeMillis() - date) > KEPT_MS;
    }

    private static List<Share> all(File root) {
        List<Share> all = new ArrayList<>();
        String[] folders = root.list();
        if (folders == null) return all;
        for (String id : folders) {
            try {
                byte[] bytes = Files.readAllBytes(new File(folder(root, id), ABOUT).toPath());
                JSONObject about = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                List<Item> files = new ArrayList<>();
                JSONArray given = about.getJSONArray("files");
                for (int at = 0; at < given.length(); at++) {
                    JSONObject file = given.getJSONObject(at);
                    files.add(new Item(file.getString("name"), file.getString("type"), file.getLong("size")));
                }
                String office = about.has("office") ? about.getString("office") : null;
                all.add(new Share(id, office, about.getString("text"), files, about.getLong("date")));
            } catch (IOException | JSONException notWhole) {
                // The files of one that still comes.
            }
        }
        return all;
    }
}
