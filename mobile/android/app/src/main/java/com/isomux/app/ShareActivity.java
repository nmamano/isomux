package com.isomux.app;

import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Log;
import android.widget.ProgressBar;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.IntentCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Isomux in the share sheet of another app. It copies what the person shares, asks which office
 * gets it, and brings the app to the front, where the share goes the way of a tap on a notification.
 * It is no part of the app's own task, because the other app can start it in its own.
 *
 * Any app can start it with anything: name, type and size are only hints.
 */
public class ShareActivity extends AppCompatActivity {

    private static final int MOST_NAME = 200;

    private final String id = UUID.randomUUID().toString();
    private AlertDialog dialog;
    /** Set on the main thread. The copy looks at it. */
    private volatile boolean over;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        List<Uri> files = List.of();
        String text = "";
        try {
            files = files();
            text = text();
        } catch (RuntimeException broken) {
            Log.w("Isomux", "share: not what it says", broken);
            files = List.of();
        }
        if (files.size() > Share.MOST_FILES) fail(R.string.share_many);
        else if (files.isEmpty() && text.isEmpty()) fail(R.string.share_failed);
        else copy(files, text);
    }

    @Override
    protected void onDestroy() {
        // Android made it again: then the new one copies, from the same intent.
        over = true;
        if (dialog != null) dialog.dismiss();
        super.onDestroy();
    }

    private List<Uri> files() {
        List<Uri> files = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(getIntent().getAction())) {
            List<Uri> given = IntentCompat.getParcelableArrayListExtra(getIntent(), Intent.EXTRA_STREAM, Uri.class);
            if (given != null) files.addAll(given);
        } else {
            Uri given = IntentCompat.getParcelableExtra(getIntent(), Intent.EXTRA_STREAM, Uri.class);
            if (given != null) files.add(given);
        }
        return files;
    }

    /** A browser gives the page's name as the subject. With a file alone, it is often the file's name. */
    private String text() {
        CharSequence given = getIntent().getCharSequenceExtra(Intent.EXTRA_TEXT);
        CharSequence about = getIntent().getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        String text = given == null ? "" : given.toString().strip();
        String subject = about == null ? "" : about.toString().strip();
        return text.isEmpty() || text.contains(subject) ? text : subject + "\n" + text;
    }

    private void copy(List<Uri> files, String text) {
        ProgressBar progress = new ProgressBar(this);
        int space = Math.round(24 * getResources().getDisplayMetrics().density);
        progress.setPadding(space, space, space, space);
        dialog = new AlertDialog.Builder(this)
            .setTitle(R.string.share_copying)
            .setView(progress)
            .setNegativeButton(R.string.cancel, (shown, button) -> drop())
            .setOnCancelListener((shown) -> drop())
            .create();
        dialog.setCanceledOnTouchOutside(false);
        dialog.show();
        new Thread(() -> {
            List<Share.Item> items = new ArrayList<>();
            try {
                for (Uri file : files) items.add(copy(file, items.size()));
            } catch (IOException | RuntimeException broken) {
                // RuntimeException: the other app's provider, or its right to give the file.
                Log.w("Isomux", "share: no copy", broken);
                items = null;
            }
            List<Share.Item> copied = items;
            runOnUiThread(() -> {
                if (over || copied == null) Share.delete(Share.root(this), id);
                if (over) return;
                if (copied == null) fail(R.string.share_failed);
                else askOffice(new Share(id, null, text, copied, System.currentTimeMillis()));
            });
        }).start();
    }

    private Share.Item copy(Uri from, int place) throws IOException {
        if (!"content".equals(from.getScheme()) || isOurs(from)) throw new IOException("not a file of another app");
        String name = "";
        long size = 0;
        try (Cursor about = getContentResolver().query(from, null, null, null, null)) {
            if (about != null && about.moveToFirst()) {
                int nameAt = about.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeAt = about.getColumnIndex(OpenableColumns.SIZE);
                if (nameAt >= 0 && !about.isNull(nameAt)) name = about.getString(nameAt);
                if (sizeAt >= 0 && !about.isNull(sizeAt)) size = about.getLong(sizeAt);
            }
        }
        name = name.replaceAll(".*/|\\p{Cntrl}", "").strip();
        if (name.length() > MOST_NAME) name = name.substring(name.length() - MOST_NAME);
        if (name.isEmpty()) name = "file-" + (place + 1);
        String type = getContentResolver().getType(from);
        if (type == null || type.contains("*")) type = "application/octet-stream";
        if (size > Share.MOST_BYTES) return new Share.Item(name, type, size);

        File to = new File(Share.folder(Share.root(this), id), "" + place);
        to.getParentFile().mkdirs();
        long copied = 0;
        try (InputStream in = getContentResolver().openInputStream(from); OutputStream out = new FileOutputStream(to)) {
            if (in == null) throw new IOException("no file");
            byte[] bytes = new byte[64 * 1024];
            for (int count; (count = in.read(bytes)) >= 0 && copied <= Share.MOST_BYTES; copied += count) {
                if (over) throw new IOException("the person left");
                out.write(bytes, 0, count);
            }
        }
        if (copied > Share.MOST_BYTES) to.delete();
        return new Share.Item(name, type, copied);
    }

    /** Another app must not make us attach what only we can read. */
    private boolean isOurs(Uri file) {
        String authority = file.getAuthority();
        if (authority == null) return true;
        // "0@name" is the same provider, of a user of the phone.
        ProviderInfo provider = getPackageManager().resolveContentProvider(
            authority.substring(authority.lastIndexOf('@') + 1),
            0
        );
        // None: one that Android does not show us. It shows us our own.
        return provider != null && getPackageName().equals(provider.packageName);
    }

    private void askOffice(Share share) {
        List<PushStore.Office> offices = PushStore.offices(this);
        if (offices.size() < 2) {
            send(share, offices.isEmpty() ? null : offices.get(0).origin());
            return;
        }
        dialog.dismiss();
        dialog = new AlertDialog.Builder(this)
            .setTitle(R.string.share_office)
            // The name comes from a server that anyone can run, so the address stands beside it.
            .setItems(
                offices
                    .stream()
                    .map((office) -> office.name() == null ? office.address() : office.name() + "\n" + office.address())
                    .toArray(String[]::new),
                (shown, at) -> send(share, offices.get(at).origin())
            )
            .setNegativeButton(R.string.cancel, (shown, button) -> drop())
            .setOnCancelListener((shown) -> drop())
            .show();
    }

    private void send(Share share, Origin office) {
        try {
            String text = office == null ? null : office.text();
            Share.put(Share.root(this), new Share(share.id(), text, share.text(), share.files(), share.date()));
        } catch (IOException full) {
            Share.delete(Share.root(this), id);
            fail(R.string.share_failed);
            return;
        }
        finish();
        Tap.put(new Tap(office, null));
        // The same as the app's icon: it leaves an open office as it is.
        Intent app = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (app != null) startActivity(app);
    }

    private void drop() {
        over = true;
        Share.delete(Share.root(this), id);
        finish();
    }

    private void fail(int why) {
        if (dialog != null) dialog.dismiss();
        dialog = new AlertDialog.Builder(this)
            .setMessage(why)
            .setPositiveButton(R.string.close, (shown, button) -> finish())
            .setOnCancelListener((shown) -> finish())
            .show();
    }
}
