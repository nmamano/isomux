// The composer mic, for the full chat (LogView) and the widget's chat
// (WidgetChat, task 4e18b327). The member's choice in Integrations > Voice
// picks the source: the browser's recognizer writes words as they come; with
// Google or OpenAI, a clip records and the office server gets its text on stop.
// A spoken "submit" sends the draft: said alone on the browser path, at the end
// of the clip on the others. Ctrl+Space holds the mic while pushToTalk is on.
// A clip that records, uploads or waits for Retry stays in charge of the mic,
// and a new choice counts from the next recording.
// On WebKit the page asks for the mic itself before the recognizer starts
// (mic-permission.ts).
// On a device where the browser cannot listen, or not in the member's language,
// the button opens Integrations > Voice instead (setUp, task b198ae59).
// Between the press and the start the browser can ask the person, and Firefox
// downloads a model there: it sends no event meanwhile, so the page says that
// the mic waits.
//
// The composer owns its draft and its send; the hook reads and writes them
// through the options, which it keeps in a ref, so its handlers always see the
// latest ones.

import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  advanceDictationSession,
  joinSpoken,
  reconcileDictationEdit,
  splitSpokenSubmit,
  startDictationSession,
} from "../spoken-punctuation.ts";
import {
  micAvailable,
  pickRecorderMimeType,
  recognizerModel,
} from "../voice-input.ts";
import {
  isWebKit,
  micProblemMessage,
  micProblemOf,
  recognizerNeedsGrant,
  setRecognizerAllowed,
} from "../mic-permission.ts";
import { claimMic, micIsHeld, releaseMic, useMicIsHeld } from "../mic-claim.ts";
import { voiceInputErrorMessage } from "../voice-input-error.ts";
import { useI18n } from "../i18n.tsx";
import { isIsomuxApp } from "../../shared/in-app-view.ts";
import { recordingProvider } from "../../shared/voice.ts";
import {
  useRecordedDictation,
  type RecordedDictation,
} from "./useRecordedDictation.ts";
import { useBuiltInRecognizer } from "./useBuiltInRecognizer.ts";
import { useVoiceChoice } from "./useVoiceChoice.ts";
import { useSpeechLocale } from "./useSpeechLocale.ts";
import { useSelfUser } from "./useSelfUser.ts";
import { canUse } from "./useCan.ts";
import { useFeatures } from "../store.tsx";
import { OfficeLinkOpener } from "../office-link.tsx";

export interface ComposerVoiceOptions {
  // Words the transcriber should expect (the agents' names).
  keywords: string[];
  // The composer's text now.
  draft: () => string;
  // Writes dictated text to the composer.
  setDraft: (text: string) => void;
  // Sends text; true when the send went ahead. keepListening keeps the
  // browser recognizer open (a spoken "submit" mid-dictation).
  send: (opts: { text: string; keepListening?: boolean }) => boolean;
  // After each dictated write, for the composer's size and scroll.
  onDictated?: () => void;
  // Whether Ctrl+Space dictates.
  pushToTalk: boolean;
}

export interface ComposerVoice {
  // What the mic button and the line above the composer stand for now.
  path: "browser" | "recorded";
  // A working mic, and a mic this browser would have but for plain HTTP.
  micShown: boolean;
  micNeedsHttps: boolean;
  // The mic button's click while dictation is not set up for this device: it
  // opens Integrations > Voice, where the member can pick an engine that works
  // here. Null in every other case.
  setUp: (() => void) | null;
  listening: boolean;
  transcribing: boolean;
  // The recorded path, for VoiceInputAlert.
  recorded: RecordedDictation;
  // The browser path: pressed a second ago, and the recognizer has not started.
  waiting: boolean;
  // The browser path's error line.
  error: string | null;
  // The mic button's click.
  toggle: () => void;
  start: () => void;
  // discard drops the recognizer's pending words (a send just cleared the
  // composer). A recording is transcribed either way.
  stop: (discard?: boolean) => void;
  // A composer edit that is not dictation: while the recognizer listens, it
  // joins the session, so the next result does not write over it.
  reconcileEdit: (text: string) => string;
  // The composer's words were replaced as a whole, not edited: while the
  // recognizer listens, the next result goes after `text`.
  restartFrom: (text: string) => void;
}

// The browser's mic. asking: our own question for the mic is open. starting:
// the recognizer got its start and has not said that it listens.
type BrowserMic = "idle" | "asking" | "starting" | "listening";
const isOn = (mic: BrowserMic) => mic === "starting" || mic === "listening";
// A start that takes longer than this gets the line that the mic waits.
const WAIT_LINE_MS = 1000;
// A person who stops the browser's mic after this long meant to say something.
const MEANT_TO_TALK_MS = 5000;

export function useComposerVoice(opts: ComposerVoiceOptions): ComposerVoice {
  const i18n = useI18n();
  const optsRef = useRef(opts);
  const speechLocale = useSpeechLocale();
  const choice = useVoiceChoice();
  const [browserMic, setBrowserMic] = useState<BrowserMic>("idle");
  const browserMicRef = useRef<BrowserMic>("idle");
  // The recognizer that the member or the page stopped, and whether the member
  // gets the line about no words all the same.
  const stoppedRef = useRef<{
    recognition: object;
    wantsWords: boolean;
  } | null>(null);
  const listeningSinceRef = useRef(0);
  // The latest press on the browser's mic. An answer or an error line that
  // belongs to an older one is dropped.
  const pressRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  // The draft text before voice started + every finalized speech segment since.
  const dictationRef = useRef(startDictationSession(""));

  const SpeechRecognition = useBuiltInRecognizer(speechLocale);
  // A recorded engine never falls back to the browser's recognizer, which would
  // send the audio to the browser vendor. Until the member's own record arrives
  // the choice is unknown, so there is no mic.
  const voiceInput = choice?.voiceInput ?? "browser";
  const recorderMimeType =
    typeof MediaRecorder !== "undefined" && navigator.mediaDevices
      ? pickRecorderMimeType((type) => MediaRecorder.isTypeSupported(type))
      : null;
  // A call has the mic.
  const held = useMicIsHeld();

  function showDictated(text: string) {
    optsRef.current.setDraft(text);
    const after = optsRef.current.onDictated;
    if (after) requestAnimationFrame(after);
  }

  const recorded = useRecordedDictation({
    voiceInput,
    locale: speechLocale,
    keywords: opts.keywords,
    onTranscript(text) {
      const spoken = splitSpokenSubmit(text, speechLocale);
      // Google and OpenAI write the punctuation themselves, so a mark's name in
      // their text is a word the member said: no spoken marks here.
      const dictated = joinSpoken(optsRef.current.draft(), spoken.text);
      // A send that cannot go ahead (offline, an upload in flight) keeps the
      // words on the draft.
      if (spoken.submit && optsRef.current.send({ text: dictated })) return;
      showDictated(dictated);
    },
  });
  // The member can pick the browser on another device while a clip records,
  // uploads or is kept: that clip keeps its line and its button.
  const path =
    recordingProvider(voiceInput) !== null || recorded.state !== "idle"
      ? "recorded"
      : "browser";
  const micShown =
    !held &&
    choice !== null &&
    micAvailable({
      speechRecognition: Boolean(SpeechRecognition),
      recorded: path === "recorded",
      secureContext: window.isSecureContext,
      recorderMimeType,
    });
  const micNeedsHttps =
    choice !== null &&
    !window.isSecureContext &&
    (path === "recorded"
      ? recorderMimeType !== null
      : Boolean(SpeechRecognition));
  // Only where the page can help: this device records, and the member may use
  // Google or OpenAI (the transcribe route refuses the others). The demo has
  // neither.
  const self = useSelfUser();
  const { llmConnected } = useFeatures();
  const openLink = useContext(OfficeLinkOpener);
  const canSetUp =
    llmConnected &&
    !held &&
    choice !== null &&
    window.isSecureContext &&
    path === "browser" &&
    !SpeechRecognition &&
    recorderMimeType !== null &&
    canUse(self, "voice", "write");
  // The app widget has no opener: a new tab keeps the app's page.
  function openVoiceSettings() {
    if (openLink)
      openLink({ page: "integrations", tab: "voice", voiceRow: "mic" });
    else window.open("/integrations/voice", "_blank", "noopener");
  }
  const micShownRef = useRef(micShown);
  const listening =
    path === "recorded" ? recorded.state === "recording" : isOn(browserMic);
  const pending = browserMic === "asking" || browserMic === "starting";
  const [pendingLong, setPendingLong] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPendingLong(true), WAIT_LINE_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  // The latest start and stop, for Ctrl+Space and for another mic's start.
  const startRef = useRef(start);
  const stopRef = useRef(stop);
  const stopByMemberRef = useRef(stopByMember);
  // This instance's stop as the page's running mic, the same function on
  // every render. It reaches the latest stop through the ref.
  const stopFromOther = useCallback(() => stopRef.current(), []);

  function start() {
    // The latest state: a press can come before the button goes.
    if (micIsHeld()) return;
    if (path === "recorded") {
      // Any other state starts no recording, a kept clip too.
      if (recorded.state === "idle") claimMic(stopFromOther);
      recorded.start();
      return;
    }
    if (browserMicRef.current !== "idle" || !SpeechRecognition) return;
    claimMic(stopFromOther);
    setError(null);
    setPendingLong(false);
    const press = ++pressRef.current;
    if (!recognizerNeedsGrant()) {
      listen(SpeechRecognition, press);
      return;
    }
    moveBrowserMic("asking");
    // In the press itself: WebKit asks again after a refusal only there.
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      (stream) => {
        stream.getTracks().forEach((track) => track.stop());
        if (pressRef.current === press) listen(SpeechRecognition, press);
      },
      (err: unknown) => {
        if (pressRef.current !== press) return;
        moveBrowserMic("idle");
        void showLine(press, micProblemLine((err as Error).name));
      },
    );
  }

  function moveBrowserMic(next: BrowserMic) {
    browserMicRef.current = next;
    setBrowserMic(next);
  }

  async function showLine(press: number, line: Promise<string>) {
    const message = await line;
    if (pressRef.current === press) setError(message);
  }

  async function micProblemLine(errorName: string) {
    return i18n.t(micProblemMessage(await micProblemOf(errorName)));
  }

  // The line for a recognizer's error. line: the one for its code alone.
  async function recognizerLine(
    Recognition: SpeechRecognitionConstructor,
    code: string,
    line: string,
  ): Promise<string> {
    if (code === "not-allowed") {
      // WebKit's recognizer keeps this refusal, so "press to ask again"
      // would be false. In our app its own question came before.
      if (isWebKit(navigator.vendor) && !isIsomuxApp(navigator.userAgent))
        return i18n.t(micProblemMessage("blocked"));
      const problem = await micProblemOf("NotAllowedError");
      // Firefox has one code for a refused microphone and a refused download,
      // and asks for the download first.
      return problem === "refused" &&
        (await recognizerModel(Recognition, speechLocale)) === "download"
        ? i18n.t("logView.voice.needsDownload")
        : i18n.t(micProblemMessage(problem));
    }
    // Firefox: a download that was cancelled or failed.
    if (
      code === "network" &&
      (await recognizerModel(Recognition, speechLocale)) === "download"
    )
      return i18n.t("logView.voice.needsDownload");
    if (
      code === "service-not-allowed" &&
      (await recognizerModel(Recognition, speechLocale)) === "missing"
    )
      return i18n.t("logView.voice.language");
    return line;
  }

  function listen(Recognition: SpeechRecognitionConstructor, press: number) {
    dictationRef.current = startDictationSession(
      optsRef.current.draft(),
      speechLocale,
    );
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    // The Web Speech API has no auto-detect: it transcribes whatever locale it
    // is told and mangles anything else, so this has to come from somewhere.
    // The user's language preference if they have set one, otherwise whatever
    // the browser reports; it was pinned to en-US before.
    recognition.lang = speechLocale;
    let heardWords = false;
    let saidWhy = false;
    const started = () => {
      if (browserMicRef.current !== "starting") return;
      listeningSinceRef.current = Date.now();
      moveBrowserMic("listening");
    };
    recognition.onstart = () => {
      setRecognizerAllowed(true);
      // Stopped before it started: nothing listens behind a button that is off.
      if (pressRef.current !== press) recognition.abort();
      else started();
    };
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      if (pressRef.current === press) started();
      let interimRaw = "";
      let session = dictationRef.current;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (t.trim()) heardWords = true;
        if (event.results[i].isFinal) {
          // A stand-alone submit only: a recognizer fragment ends at a pause.
          const spoken = splitSpokenSubmit(t, speechLocale);
          if (spoken.submit && !spoken.text) {
            const finalizedSession = advanceDictationSession(session, [], "");
            dictationRef.current = finalizedSession;
            const sent = optsRef.current.send({
              text: finalizedSession.display,
              keepListening: true,
            });
            if (sent) session = startDictationSession("", speechLocale);
          } else {
            session = advanceDictationSession(session, [t], "");
          }
        } else {
          interimRaw = joinSpoken(interimRaw, t);
        }
      }
      dictationRef.current = advanceDictationSession(session, [], interimRaw);
      showDictated(dictationRef.current.display);
    };
    recognition.onend = () => {
      if (pressRef.current !== press) return;
      moveBrowserMic("idle");
      // WebKit has one code, "aborted", for each failure at Apple, for example
      // in a language that the phone does not know, and for silence.
      // For a language that Apple hears on its servers, a failure comes only
      // after the stop.
      const stopped = stoppedRef.current;
      const wantsWords =
        stopped?.recognition !== recognition || stopped.wantsWords;
      if (!heardWords && !saidWhy && wantsWords)
        setError(i18n.t("logView.voice.noWords"));
    };
    recognition.onerror = (event) => {
      if (event.error === "not-allowed") setRecognizerAllowed(false);
      if (pressRef.current !== press) return;
      moveBrowserMic("idle");
      const line = voiceInputErrorMessage(i18n, event.error);
      if (!line) return;
      saidWhy = true;
      void showLine(press, recognizerLine(Recognition, event.error, line));
    };
    recognitionRef.current = recognition;
    // Before the start: Firefox can fail inside it, with no end after.
    moveBrowserMic("starting");
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      moveBrowserMic("idle");
      const message = voiceInputErrorMessage(i18n, "start-failed");
      if (message) setError(message);
    }
  }

  function stop(discard?: boolean, wantsWords = false) {
    // A recording is transcribed, never dropped: its words are not on the
    // draft yet.
    recorded.stop();
    if (browserMicRef.current === "asking") {
      // The answer comes later, and only releases the mic.
      pressRef.current++;
      moveBrowserMic("idle");
      return;
    }
    const recognition = recognitionRef.current;
    if (!recognition) return;
    if (browserMicRef.current === "starting") {
      // No end is sure to come, and there are no words to wait for.
      pressRef.current++;
      moveBrowserMic("idle");
      recognition.onresult = null;
      recognition.abort();
      return;
    }
    stoppedRef.current = { recognition, wantsWords };
    if (discard) {
      // Send path: the composer was just cleared, so drop any pending final
      // result. abort() discards it, and detaching onresult stops a trailing
      // event from repopulating the box. onend still resets the listening flag.
      recognition.onresult = null;
      recognition.abort();
    } else {
      recognition.stop();
    }
  }

  // The mic button and the end of push-to-talk. The first of them counts.
  function stopByMember() {
    const stopped = stoppedRef.current;
    stop(
      false,
      stopped !== null && stopped.recognition === recognitionRef.current
        ? stopped.wantsWords
        : Date.now() - listeningSinceRef.current >= MEANT_TO_TALK_MS,
    );
  }

  function toggle() {
    if (path === "recorded") {
      if (recorded.state === "recording") recorded.stop();
      else if (recorded.state !== "transcribing") start();
    } else if (isOn(browserMicRef.current)) stopByMember();
    else start();
  }

  function reconcileEdit(text: string): string {
    if (!isOn(browserMicRef.current)) return text;
    dictationRef.current = reconcileDictationEdit(dictationRef.current, text);
    return dictationRef.current.display;
  }

  function restartFrom(text: string) {
    if (isOn(browserMicRef.current))
      dictationRef.current = startDictationSession(text, speechLocale);
  }

  // Ctrl+Space push-to-talk. Latest-ref the handlers so the listener started
  // with pushToTalk dispatches to the current composer.
  useLayoutEffect(() => {
    optsRef.current = opts;
    micShownRef.current = micShown;
    startRef.current = start;
    stopRef.current = stop;
    stopByMemberRef.current = stopByMember;
  });
  // The engine can change while the mic runs: the member picks another one on
  // another device, or an owner changes the office default. A recording goes on.
  // The recognizer stops, since the button no longer stands for it, and its
  // words stay.
  const pathRef = useRef(path);
  useEffect(() => {
    const before = pathRef.current;
    pathRef.current = path;
    if (before === "browser" && path === "recorded") stopRef.current();
  }, [path]);
  // So does one that turns out to have nothing for the member's new language.
  const canListen = SpeechRecognition !== undefined;
  useEffect(() => {
    if (!canListen && browserMicRef.current !== "idle") stopRef.current();
  }, [canListen]);
  const { pushToTalk } = opts;
  useEffect(() => {
    if (!pushToTalk || !window.isSecureContext) return;
    // Any other Space, in the text or on a button, ends no hold.
    let holding = false;
    function onKeyDown(e: KeyboardEvent) {
      if (
        micShownRef.current &&
        e.code === "Space" &&
        e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.repeat
      ) {
        e.preventDefault();
        holding = true;
        startRef.current();
      }
    }
    function onKeyUp(e: KeyboardEvent) {
      if (holding && e.code === "Space") {
        holding = false;
        stopByMemberRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [pushToTalk]);
  // In our app the recognizer never listens behind another app or the lock.
  useEffect(() => {
    if (!isIsomuxApp(navigator.userAgent)) return;
    function onVisibilityChange() {
      if (!isOn(browserMicRef.current)) return;
      if (document.hidden) stopRef.current();
      // The stop had no end: the button would stay on.
      else if (stoppedRef.current?.recognition === recognitionRef.current)
        recognitionRef.current?.abort();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);
  // The recognizer ends with the composer, and so does an open question.
  useEffect(
    () => () => {
      pressRef.current++;
      recognitionRef.current?.stop();
      releaseMic(stopFromOther);
    },
    [stopFromOther],
  );

  return {
    path,
    micShown,
    micNeedsHttps,
    setUp: canSetUp ? openVoiceSettings : null,
    listening,
    transcribing: recorded.state === "transcribing",
    recorded,
    waiting: pending && pendingLong,
    error,
    toggle,
    start,
    stop,
    reconcileEdit,
    restartFrom,
  };
}
