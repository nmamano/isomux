package com.isomux.app;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Reads a text of the page with the phone's own voice, and only with one that needs no network. */
final class Speech {

    interface Office {
        /** False when nobody would expect the sound: the office does not show, and has no call. */
        boolean maySpeak();

        boolean inCall();

        /** Whether the page gets a voice at all. */
        void onUsable(boolean usable);

        void onVoices(JSONArray voices);

        /** "start", then "end" after the last word or "error". */
        void onState(long id, String state);

        /** From the first sound to the last. */
        void onSound(boolean on);
    }

    /** One text of the page. first, last: the engine's ids of its parts. */
    private static final class Reading {

        final long id;
        final List<String> parts;
        final String lang;
        final String voice;
        long first;
        long last;
        boolean started;

        Reading(long id, List<String> parts, String lang, String voice) {
            this.id = id;
            this.parts = parts;
            this.lang = lang;
            this.voice = voice;
        }
    }

    private static final long START_MS = 15_000;
    private static final long LOOK_AGAIN_MS = 1_000;
    private static final Intent ENGINE = new Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE);

    private final Context context;
    private final Office office;
    private final AudioManager audio;
    private final Handler clock = new Handler(Looper.getMainLooper());
    /** An engine has hundreds of voices, and each question to it waits for another app. */
    private final ExecutorService looker = Executors.newSingleThreadExecutor();

    private TextToSpeech engine;
    /** The engine runs, and its voices are known. */
    private boolean ready;
    /** Which engine: what an older one says late does not count. */
    private int starts;
    /** A page that can read asked for it. */
    private boolean wanted;
    private List<PhoneVoice> voices = List.of();
    private Map<String, Voice> byName = Map.of();
    private JSONArray told = new JSONArray();
    private Reading reading;
    /** The engine's ids count on over the pages: a page begins again at 1. */
    private long said;
    private AudioFocusRequest focus;

    Speech(Context context, Office office) {
        this.context = context.getApplicationContext();
        this.office = office;
        this.audio = context.getSystemService(AudioManager.class);
    }

    static boolean isThere(Context context) {
        return !context.getPackageManager().queryIntentServices(ENGINE, 0).isEmpty();
    }

    /** A page that is signed in said hello. */
    void onHello() {
        wanted = true;
        if (ready) office.onVoices(told);
        else if (engine == null) start();
    }

    /** The person comes back, perhaps from the phone's settings with another voice. */
    void onShow() {
        if (ready) look();
        else if (wanted && engine == null) start();
    }

    void speak(long id, List<String> parts, String lang, String voice) {
        silence();
        if (parts.isEmpty() || !office.maySpeak()) {
            office.onState(id, "error");
            return;
        }
        reading = new Reading(id, parts, lang, voice);
        if (ready) say();
        else if (engine == null) start();
    }

    /** The page's wish, or the end of the page: it hears nothing more. */
    void silence() {
        if (reading == null) return;
        if (ready) engine.stop();
        finish(null);
    }

    /** The phone ends the sound. */
    void breakOff() {
        if (reading == null) return;
        if (ready) engine.stop();
        finish("error");
    }

    void close() {
        silence();
        shutDown();
        looker.shutdown();
    }

    // ----- the engine -----

    private void start() {
        if (!isThere(context)) {
            fail();
            return;
        }
        int mine = ++starts;
        // The answers come on other threads, and can come inside the constructor.
        engine = new TextToSpeech(context, (status) -> clock.post(() -> onStarted(mine, status)));
        clock.postDelayed(
            () -> {
                if (mine != starts) return;
                // An engine can make its voices ready one language after the other.
                if (ready) look();
                else fail();
            },
            START_MS
        );
    }

    private void onStarted(int mine, int status) {
        if (mine != starts) return;
        if (status != TextToSpeech.SUCCESS) {
            fail();
            return;
        }
        engine.setOnUtteranceProgressListener(new Progress());
        look();
    }

    private void look() {
        int mine = starts;
        TextToSpeech asked = engine;
        looker.execute(() -> {
            Map<String, Voice> found = new HashMap<>();
            String usual = null;
            try {
                for (Voice voice : asked.getVoices()) {
                    if (PhoneVoice.isOffline(voice.getName(), voice.isNetworkConnectionRequired(), voice.getFeatures()))
                        found.put(voice.getName(), voice);
                }
                Voice theirs = asked.getDefaultVoice();
                if (theirs != null) usual = theirs.getName();
            } catch (RuntimeException ignored) {
                // An engine that ended gives null, and some throw.
            }
            String name = usual;
            clock.post(() -> onVoices(mine, found, name));
        });
    }

    private void onVoices(int mine, Map<String, Voice> found, String usual) {
        if (mine != starts) return;
        if (found.isEmpty() && ready) {
            // Android ended the engine since.
            breakOff();
            shutDown();
            start();
            return;
        }
        if (found.isEmpty()) {
            // An engine that only just runs has not looked at its own voices yet. START_MS ends this.
            clock.postDelayed(
                () -> {
                    if (mine == starts) look();
                },
                LOOK_AGAIN_MS
            );
            return;
        }
        List<PhoneVoice> list = new ArrayList<>();
        for (Voice voice : found.values())
            list.add(new PhoneVoice(voice.getName(), PhoneVoice.tag(voice.getLocale()), voice.getQuality()));
        // The page takes the first one that fits.
        list.sort(Comparator.comparing(PhoneVoice::quality).reversed().thenComparing(PhoneVoice::name));
        voices = list;
        byName = found;
        told = new JSONArray();
        for (PhoneVoice voice : list) told.put(json("name", voice.name(), "lang", voice.lang(), "default", voice.name().equals(usual)));
        boolean first = !ready;
        ready = true;
        office.onUsable(true);
        office.onVoices(told);
        if (first && reading != null) say();
    }

    /** The phone cannot read without a network now. The next page, or the person's return, tries again. */
    private void fail() {
        breakOff();
        shutDown();
        office.onUsable(false);
    }

    private void shutDown() {
        starts++;
        ready = false;
        if (engine != null) engine.shutdown();
        engine = null;
    }

    // ----- one text -----

    private void say() {
        PhoneVoice voice = byName.containsKey(reading.voice) ? null : PhoneVoice.pick(voices, reading.lang);
        Voice theirs = byName.get(voice == null ? reading.voice : voice.name());
        if (theirs == null || !takeSound()) {
            finish("error");
            return;
        }
        engine.setAudioAttributes(attributes());
        boolean takes = engine.setVoice(theirs) == TextToSpeech.SUCCESS;
        reading.first = said + 1;
        reading.last = said + reading.parts.size();
        int how = TextToSpeech.QUEUE_FLUSH;
        for (String part : reading.parts) {
            takes = takes && engine.speak(part, how, null, String.valueOf(++said)) == TextToSpeech.SUCCESS;
            how = TextToSpeech.QUEUE_ADD;
        }
        if (takes) return;
        // The engine's process ended, or it refuses the voice. The next text gets a new engine.
        breakOff();
        shutDown();
    }

    private void onPart(String part, String state) {
        if (reading == null) return;
        long at = Long.parseLong(part);
        if (at < reading.first || at > reading.last) return;
        switch (state) {
            case "start" -> {
                if (reading.started) return;
                reading.started = true;
                office.onSound(true);
                office.onState(reading.id, "start");
            }
            case "end" -> {
                if (at == reading.last) finish("end");
            }
            default -> breakOff();
        }
    }

    /** state: what the page hears, or null. */
    private void finish(String state) {
        Reading done = reading;
        reading = null;
        if (focus != null) audio.abandonAudioFocusRequest(focus);
        focus = null;
        if (done.started) office.onSound(false);
        if (state != null) office.onState(done.id, state);
    }

    /** A call has the sound already. */
    private boolean takeSound() {
        if (office.inCall()) return true;
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes())
            .setOnAudioFocusChangeListener(
                (change) -> {
                    // The sound of a notification is no reason to stop.
                    if (change < 0 && change != AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) breakOff();
                },
                clock
            )
            .build();
        return audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    /** In a call, the loudspeaker and the volume keys are those of the call. */
    private AudioAttributes attributes() {
        return new AudioAttributes.Builder()
            .setUsage(office.inCall() ? AudioAttributes.USAGE_VOICE_COMMUNICATION : AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
    }

    /** The engine calls it on its own thread. */
    private final class Progress extends UtteranceProgressListener {

        @Override
        public void onStart(String part) {
            clock.post(() -> onPart(part, "start"));
        }

        @Override
        public void onDone(String part) {
            clock.post(() -> onPart(part, "end"));
        }

        /** Android wants it, and calls it for the one below. */
        @Override
        public void onError(String part) {
            clock.post(() -> onPart(part, "error"));
        }

        /** Another app can stop it. Ours are over by then. */
        @Override
        public void onStop(String part, boolean started) {
            clock.post(() -> onPart(part, "error"));
        }
    }

    private static JSONObject json(Object... fields) {
        JSONObject made = new JSONObject();
        try {
            for (int at = 0; at < fields.length; at += 2) made.put((String) fields[at], fields[at + 1]);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return made;
    }
}
