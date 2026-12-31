package com.isomux.app;

import android.Manifest;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.widget.Toast;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The files of an office's page: the ones that the person attaches, and the ones that they save. */
final class OfficeFiles {

    private static final Pattern EXACT_NAME = Pattern.compile("filename\\*=UTF-8''([^;]+)", Pattern.CASE_INSENSITIVE);
    /** In bytes. A file system takes 255, and Android can put a number into the name. */
    private static final int MOST_NAME = 200;
    private static final int MOST_ENDING = 20;

    private final AppCompatActivity activity;
    private final Origin office;
    private final ActivityResultLauncher<Intent> picker;
    private final ActivityResultLauncher<String> permission;
    /** The page that waits for the person's files. A web view takes one answer to each question. */
    private ValueCallback<Uri[]> chosen;
    /** What waits for Android's question about the phone's storage. */
    private final List<Runnable> waiting = new ArrayList<>();

    /** Make it in onCreate: Android takes the questions only from there. */
    OfficeFiles(AppCompatActivity activity, Origin office) {
        this.activity = activity;
        this.office = office;
        picker = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), this::picked);
        permission = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), (allowed) -> {
            List<Runnable> now = new ArrayList<>(waiting);
            waiting.clear();
            if (!allowed) say(R.string.file_failed);
            else for (Runnable one : now) one.run();
        });
    }

    // Attach

    void choose(ValueCallback<Uri[]> page, FileChooserParams wanted) {
        answer(null);
        chosen = page;
        List<String> types = types(wanted.getAcceptTypes());
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(types.size() == 1 ? types.get(0) : "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, wanted.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
        if (types.size() > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        try {
            picker.launch(pick);
        } catch (ActivityNotFoundException none) {
            answer(null);
        }
    }

    /** What accept="..." of the page names: types, or endings such as ".pdf". */
    private static List<String> types(String[] accepted) {
        List<String> types = new ArrayList<>();
        for (String one : accepted) {
            String type = one.strip();
            if (type.isEmpty()) continue;
            if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1).toLowerCase());
            // One that Android does not know: the person sees all files.
            if (type == null || !type.contains("/")) return List.of();
            types.add(type);
        }
        return types;
    }

    private void picked(ActivityResult result) {
        Intent data = result.getData();
        List<Uri> files = new ArrayList<>();
        ClipData several = data == null ? null : data.getClipData();
        if (several != null) {
            for (int at = 0; at < several.getItemCount(); at++) files.add(several.getItemAt(at).getUri());
        } else if (data != null) files.add(data.getData());
        // Any app can offer itself as the picker.
        files.removeIf((file) -> file == null || !"content".equals(file.getScheme()) || Outside.isOurs(activity, file));
        answer(files.isEmpty() ? null : files.toArray(new Uri[0]));
    }

    private void answer(Uri[] files) {
        ValueCallback<Uri[]> page = chosen;
        chosen = null;
        if (page != null) page.onReceiveValue(files);
    }

    // Save

    /** A file on the office's server. Android loads it, with the person's sign-in. */
    void download(String address, String userAgent, String disposition, String type) {
        Uri from = Uri.parse(address);
        // No sign-in for another site, and a "blob:" is nothing that Android can load.
        if (!office.equals(Origin.of(from))) return;
        Matcher exact = EXACT_NAME.matcher(disposition == null ? "" : disposition);
        String name = clean(exact.find() ? Uri.decode(exact.group(1)) : URLUtil.guessFileName(address, disposition, type));
        whenAllowed(() -> {
            try {
                DownloadManager.Request file = new DownloadManager.Request(from)
                    .setTitle(name)
                    .setMimeType(type)
                    .addRequestHeader("User-Agent", userAgent)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                String signIn = CookieManager.getInstance().getCookie(address);
                if (signIn != null) file.addRequestHeader("Cookie", signIn);
                activity.getSystemService(DownloadManager.class).enqueue(file);
                say(R.string.file_saving);
            } catch (RuntimeException refused) {
                // The person switched Android's downloads off, or the phone has no such folder.
                Log.w("Isomux", "file: no download", refused);
                say(R.string.file_failed);
            }
        });
    }

    /** A file that the page made itself. */
    void save(String given, String type, String text) {
        String name = clean(given);
        whenAllowed(() -> {
            byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            new Thread(() -> {
                boolean saved = write(name, type, bytes);
                activity.runOnUiThread(() -> say(saved ? R.string.file_saved : R.string.file_failed));
            }).start();
        });
    }

    private boolean write(String name, String type, byte[] bytes) {
        try {
            if (Build.VERSION.SDK_INT < 29) {
                File folder = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                folder.mkdirs();
                File to = new File(folder, name);
                for (int count = 1; !to.createNewFile(); count++) to = new File(folder, count + "-" + name);
                boolean saved = write(new FileOutputStream(to), bytes);
                if (!saved) to.delete();
                return saved;
            }
            ContentValues about = new ContentValues();
            about.put(MediaStore.Downloads.DISPLAY_NAME, name);
            about.put(MediaStore.Downloads.MIME_TYPE, type);
            ContentResolver phone = activity.getContentResolver();
            Uri to = phone.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, about);
            if (to == null) return false;
            boolean saved = false;
            try {
                saved = write(phone.openOutputStream(to), bytes);
            } finally {
                if (!saved) phone.delete(to, null, null);
            }
            return saved;
        } catch (IOException | RuntimeException broken) {
            Log.w("Isomux", "file: not saved", broken);
            return false;
        }
    }

    private static boolean write(OutputStream to, byte[] bytes) {
        try (to) {
            to.write(bytes);
            return true;
        } catch (IOException full) {
            Log.w("Isomux", "file: not written", full);
            return false;
        }
    }

    /** Up to Android 9, an app needs the person's yes to write into Downloads. */
    private void whenAllowed(Runnable save) {
        String storage = Manifest.permission.WRITE_EXTERNAL_STORAGE;
        if (Build.VERSION.SDK_INT >= 29 || activity.checkSelfPermission(storage) == PackageManager.PERMISSION_GRANTED) {
            save.run();
            return;
        }
        waiting.add(save);
        if (waiting.size() == 1) permission.launch(storage);
    }

    /** A name that each file system takes, and that shows the ending that it has. */
    static String clean(String given) {
        // Cf: signs that turn the direction of the letters after them.
        String name = given.replaceAll(".*[/\\\\]|[\\p{Cntrl}\\p{Cf}:*?\"<>|]", "").replaceAll("^\\.+", "").strip();
        int dot = name.lastIndexOf('.');
        String ending = dot > 0 && bytes(name.substring(dot)) <= MOST_ENDING ? name.substring(dot) : "";
        String start = name.substring(0, name.length() - ending.length());
        while (bytes(start) + bytes(ending) > MOST_NAME) start = start.substring(0, start.offsetByCodePoints(start.length(), -1));
        return start.isEmpty() ? "file" + ending : start + ending;
    }

    private static int bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }

    private void say(int text) {
        Toast.makeText(activity, text, Toast.LENGTH_SHORT).show();
    }
}
