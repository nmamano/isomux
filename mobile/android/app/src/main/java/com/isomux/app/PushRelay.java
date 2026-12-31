package com.isomux.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

/** Our server between the offices and Google (internal-docs/mobile-apps.md, section 7). */
final class PushRelay {

    private static final int TIMEOUT_MS = 10_000;
    private static final int LONGEST_ENDPOINT = 2_048;
    private static final int LONGEST_ANSWER = 8_192;

    private PushRelay() {}

    /** The address where the office of this key sends its messages for this phone. */
    static String register(String phone, String key, String id) throws IOException, JSONException {
        JSONObject body = new JSONObject().put("phone", "android").put("token", phone).put("key", key).put("id", id);
        HttpURLConnection connection = (HttpURLConnection) new URL(PhoneAddress.RELAY + "/register").openConnection();
        try {
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setDoOutput(true);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (connection.getResponseCode() != 201) throw new IOException("the relay: " + connection.getResponseCode());
            String endpoint = new JSONObject(read(connection)).getString("endpoint");
            if (endpoint.length() > LONGEST_ENDPOINT || !endpoint.startsWith(PhoneAddress.RELAY + "/")) {
                throw new IOException("not an address of the relay");
            }
            return endpoint;
        } finally {
            connection.disconnect();
        }
    }

    private static String read(HttpURLConnection connection) throws IOException {
        ByteArrayOutputStream answer = new ByteArrayOutputStream();
        byte[] part = new byte[1024];
        try (InputStream in = connection.getInputStream()) {
            for (int length = in.read(part); length >= 0; length = in.read(part)) {
                answer.write(part, 0, length);
                if (answer.size() > LONGEST_ANSWER) throw new IOException("a long answer");
            }
        }
        return new String(answer.toByteArray(), StandardCharsets.UTF_8);
    }
}
