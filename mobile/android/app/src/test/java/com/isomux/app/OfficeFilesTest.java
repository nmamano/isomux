package com.isomux.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.Test;

/** The name that a saved file gets on the phone, and when the camera is there. The rest needs a phone (mobile/test/android.ts). */
public class OfficeFilesTest {

    private static void becomes(String saved, String given) {
        assertEquals(saved, OfficeFiles.clean(given));
    }

    private static int bytes(String name) {
        return name.getBytes(StandardCharsets.UTF_8).length;
    }

    @Test
    public void aNameNamesAFileInDownloads() {
        becomes("Año (2) 报告.tar.gz", "Año (2) 报告.tar.gz");
        // No other folder, no hidden file, and nothing that a memory card refuses.
        becomes("evil.apk", "../../evil.apk");
        becomes("evil.apk", "C:\\Users\\evil.apk");
        becomes("profile", ".profile");
        becomes("ab.txt", "a\n:*?\"<>|\0b.txt");
        for (String none : new String[] { "", " ", "..", "notes/", ":?" }) becomes("file", none);
    }

    /** A camera makes a JPEG, so the page must take one. */
    @Test
    public void theCameraIsThereForAPageThatTakesItsPhoto() {
        for (String types : new String[] { "", "*/*", "image/*", "image/jpeg", "application/pdf image/*", "image/png image/jpeg" }) {
            assertTrue(types, OfficeFiles.takesPhoto(list(types)));
        }
        for (String types : new String[] { "image/png", "application/pdf", "video/*", "text/* image/png" }) {
            assertFalse(types, OfficeFiles.takesPhoto(list(types)));
        }
    }

    private static List<String> list(String types) {
        return types.isEmpty() ? List.of() : List.of(types.split(" "));
    }

    /** With U+202E, "photo[202E]gpj.apk" would read "photokpa.jpg". */
    @Test
    public void aNameShowsItsOwnEnding() {
        becomes("photogpj.apk", "photo\u202Egpj.apk");
    }

    /** A file system counts the bytes: "报" has 3, "😀" has 4. */
    @Test
    public void aLongNameKeepsItsStartAndItsEnding() {
        becomes("x".repeat(196) + ".pdf", "x".repeat(300) + ".pdf");
        becomes("报".repeat(65) + ".pdf", "报".repeat(100) + ".pdf");
        // No half of a sign.
        becomes("a" + "😀".repeat(48) + ".pdf", "a" + "😀".repeat(100) + ".pdf");
        // What comes after this dot is no ending.
        assertEquals(200, bytes(OfficeFiles.clean("a." + "b".repeat(300))));
    }
}
