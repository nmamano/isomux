package com.isomux.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the app keeps for notifications: one registration for each office, and
 * what a message needs when no page is there. Each write is on the disk when it
 * returns, because Android can end the app right after.
 */
final class PushStore {

    /**
     * office: Origin.text(). key: the office's public push key. id: what the relay
     * calls this office. phone: Google's address of the phone, for which the relay
     * gave the endpoint, at the time of date. saved: the page said that the office
     * has this endpoint. confirmed: the last endpoint of which it said so, or null.
     */
    record Registration(
        String office,
        String key,
        String id,
        PushKeys keys,
        String endpoint,
        String phone,
        long date,
        boolean saved,
        String confirmed
    ) {
        Registration at(String newEndpoint, String newPhone, long now) {
            return new Registration(office, key, id, keys, newEndpoint, newPhone, now, false, confirmed);
        }

        Registration confirm(String told) {
            return new Registration(office, key, id, keys, endpoint, phone, date, told.equals(endpoint), told);
        }
    }

    private static final String REGISTRATION = "registration ";
    private static final String RECORDING = "recording";
    private static final String OFFICES = "offices";
    private static final String TEXTS = "texts";

    private PushStore() {}

    static synchronized Registration get(Context context, Origin office) {
        return read(kept(context).getString(REGISTRATION + office.text(), null));
    }

    static synchronized List<Registration> all(Context context) {
        List<Registration> all = new ArrayList<>();
        for (var entry : kept(context).getAll().entrySet()) {
            if (!entry.getKey().startsWith(REGISTRATION)) continue;
            Registration found = read((String) entry.getValue());
            if (found != null) all.add(found);
        }
        return all;
    }

    static synchronized void put(Context context, Registration registration) {
        kept(context).edit().putString(REGISTRATION + registration.office(), write(registration)).commit();
    }

    /** Changes nothing when the person turned it off, or on again, in between. */
    static synchronized boolean replace(Context context, Registration old, Registration now) {
        Registration here = read(kept(context).getString(REGISTRATION + old.office(), null));
        if (here == null || !here.id().equals(old.id())) return false;
        put(context, now);
        return true;
    }

    static synchronized void delete(Context context, Origin office) {
        kept(context).edit().remove(REGISTRATION + office.text()).commit();
    }

    /** While an office is recorded, its notifications say nothing. */
    static synchronized boolean recording(Context context, String office) {
        return kept(context).getStringSet(RECORDING, Set.of()).contains(office);
    }

    static synchronized void setRecording(Context context, Origin office, boolean on) {
        // A copy: the set that Android gives must not change.
        Set<String> offices = new HashSet<>(kept(context).getStringSet(RECORDING, Set.of()));
        if (on ? offices.add(office.text()) : offices.remove(office.text())) {
            kept(context).edit().putStringSet(RECORDING, offices).commit();
        }
    }

    static synchronized void endRecordings(Context context) {
        kept(context).edit().remove(RECORDING).commit();
    }

    /** offices: [{origin, name}], the list of the first screen. texts: by PushNotifications.TEXTS. */
    static synchronized void setList(Context context, JSONArray offices, JSONObject texts) {
        kept(context).edit().putString(OFFICES, offices.toString()).putString(TEXTS, texts.toString()).commit();
    }

    static synchronized String text(Context context, String name) {
        try {
            return new JSONObject(kept(context).getString(TEXTS, "{}")).getString(name);
        } catch (JSONException none) {
            return context.getString(R.string.app_name);
        }
    }

    /** An office of the first screen's list. address: the origin as the person sees it. name: may be null. */
    record Office(Origin origin, String address, String name) {}

    static synchronized List<Office> offices(Context context) {
        List<Office> all = new ArrayList<>();
        try {
            JSONArray offices = new JSONArray(kept(context).getString(OFFICES, "[]"));
            for (int at = 0; at < offices.length(); at++) {
                JSONObject entry = offices.getJSONObject(at);
                String address = entry.getString("origin");
                Origin origin = Origin.of(address);
                if (origin != null) all.add(new Office(origin, address, entry.isNull("name") ? null : entry.getString("name")));
            }
        } catch (JSONException broken) {
            // The offices before it stand.
        }
        return all;
    }

    /** What the list calls the office, or null when it has no other one. office: Origin.text(). */
    static synchronized String nameAmongOthers(Context context, String office) {
        List<Office> offices = offices(context);
        if (offices.size() < 2) return null;
        for (Office one : offices) {
            if (one.origin().text().equals(office)) return one.name() == null ? one.address() : one.name();
        }
        return null;
    }

    private static SharedPreferences kept(Context context) {
        return context.getSharedPreferences("push", Context.MODE_PRIVATE);
    }

    private static String write(Registration of) {
        try {
            return new JSONObject()
                .put("office", of.office())
                .put("key", of.key())
                .put("id", of.id())
                .put("public", of.keys().publicKey())
                .put("private", of.keys().privateKey())
                .put("secret", of.keys().secret())
                .put("endpoint", of.endpoint())
                .put("phone", of.phone())
                .put("date", of.date())
                .put("saved", of.saved())
                .putOpt("confirmed", of.confirmed())
                .toString();
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static Registration read(String text) {
        if (text == null) return null;
        try {
            JSONObject from = new JSONObject(text);
            return new Registration(
                from.getString("office"),
                from.getString("key"),
                from.getString("id"),
                new PushKeys(from.getString("public"), from.getString("private"), from.getString("secret")),
                from.getString("endpoint"),
                from.getString("phone"),
                from.getLong("date"),
                from.getBoolean("saved"),
                from.has("confirmed") ? from.getString("confirmed") : null
            );
        } catch (JSONException broken) {
            return null;
        }
    }
}
