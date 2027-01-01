# Voice calls with an agent

Approved by Nil on 2026-12-23 and built in task d49f6630. Since task 349e8c60 the live model only listens, and the page reads the answers. Calls run on Google first; OpenAI is next. Allow and Deny are only on the screen. A call is a new way to chat, and to the member there is one person on the line: the agent they called.

## The parts

```
member's mic   -- WebRTC, sound -->  Google's live model (ears only)
      page    <-- a data channel: the member's written words
      page     -- the member's words, POST /api/agents/:id/messages {call: true} -->  the agent
      page    <-- the agent's text, over the office socket
      page     -- the text, POST /api/voice/speak -->  Google's read-aloud model
      page    <-- its sound, which the page plays
```

- `server/voice-google-live.ts`, `server/routes/handlers/voice-call.ts`: `POST /api/agents/:id/call` creates the session (`store: false`), makes its one-time token and trades the WebRTC offer, with the member's key. Neither the key nor the token reaches the browser. The live model's instruction is here.
- `server/session-wake.ts`: starts the agent's released session when a call opens.
- `ui/voice-call/call.ts`: the state machine, with no DOM and no provider. Its constants are the times and limits.
- `ui/voice-call/google-live.ts`: the live session, which writes down what the member says. OpenAI becomes a second one.
- `ui/voice-call/mic-meter.ts`: what the page measures of the microphone: sound over the noise, and whether it works at all.
- `ui/voice-call/call-devices.ts`: the call's sound (`AudioContext`) and microphone, and how to get them back.
- `ui/voice-call/call-report.ts`: sends the events of the call to the server log.
- `ui/voice-call/speaker.ts`: reads a text out, and can hold it, go on and stop. When Google refuses or stays silent, the browser's own voice takes over for the rest of the call, and the bar says so.
- `ui/voice-call/wait-tone.ts`: the soft tone while the member waits.
- `ui/voice-call/active-call.ts`: the call of the page, outside React, so it goes on in every view.

## Rules

- **The member hears only the agent's text, word for word, and the office's own lines.** The live model answers each turn too, and its sound is never played. As a reader it left out up to 83% of a text, also when told to read word for word, and it answered a text that asked a question. By itself it talked into short pauses and made things up.
- **The agent's own Google voice reads**, else the member's, else the office's (`useAgentVoice`, which read aloud in the chat uses too).
- **Google writes down the member's own language** (task 9c3f2999, Nil's choice): their language setting, else the browser's (`useSpeechLocale`). It goes with each session, so a new setting counts from the next one. With no language, Google guesses one for each turn, and short English turns came out as Catalan. The price is that the member's other languages come out worse when their language is Catalan or Spanish. When Google refuses the language, the call starts without it.
- **Nothing sounds until the member has been quiet for `MEMBER_DONE_MS`**, because people pause for 1 to 2 s inside a paragraph. Their words go to the agent earlier, after about 1 s, so an answer comes no later.
- **A call starts the agent's released session at once** (task b8ae3a53), so the first words do not wait for it. In small test conversations (2026-12-29) the first text came 0.4 s sooner on Claude, 1.5 s on Codex and 2.3 s on OpenCode, whose shared server had stopped (`BackendSession.startEarly`). No message goes to the agent, so a call with no words costs nothing at the model, and the idle sweep releases the session again. For the same reason the call does not warm the prompt cache. Only a conversation that can resume starts, after an idle release, a restart or an environment change; all else waits for the first message, which also starts the session when the early start failed. After a restart, the early start waits for the first access token of the agent's MCP servers, as a message does (`mcpWaitOf`). An engine that dies after the early start shows its error in the chat, as it would later, and the next message still gets its answer. What a wake tells the agent waits for that message.
- **A soft tone says that they were heard**, when no answer is ready yet. **It comes back every `TONE_EVERY_MS` while the agent works on their words** (task 8297f70b), also after a first line was read. It does not come for work that the member did not ask for, or while the bar says something else than "working" (a prompt, a dead microphone). It ends at once when the member speaks, a reading starts or the call ends.
- **The tone never counts as the member.** The meter's sound is ignored from its start until `TONE_ECHO_MS` after its end, but not a sound that went on before it: a gap in a noise would make it the member again. When Google takes a tone for a turn, it does not come back until the member's next words.
- **Speaking over an answer holds it at once.** Real words end it. An echo, or a turn with no words, lets it go on, from where it stopped: 0.3 s back made words sound twice (task fa2ece93). Only the browser's own voice reads the sentence again.
- **A session is deaf when there is sound and no sign from Google**, not when there are no words: the words of a long sentence come at its end. `output.transcript.start` is the sign. After `NO_WORDS_MS` of sound without it, a new session takes over as soon as it is open. When that one gives no sign either, the bar says so, and the page tries again every `REPLACE_RETRY_MS` while there is new sound. A new session that Google wants replaced before it heard the member waits as long.
- **Sound over an answer with no sign from Google holds the answer** after `HOLD_AFTER_MS`. When the sound ends with the voice, it was the voice in the microphone, and the answer goes on. Else the session is replaced, and the answer goes on when the member is quiet, or after `HOLD_MAX_MS` in a loud room.
- **A hidden page hears most of each second, not one moment of it** (task fa2ece93). Its timers run only once a second, also behind the lock of a phone. So each look at the microphone takes the sound since the last one, in slices of `SLICE_MS`, each with its own time. The browser keeps 0.68 s of it at 48 kHz. With one moment a second, speech fell between two looks, and an answer went on while the member still spoke. That is the likely cause on a real phone, not a proven one: a voice under the meter's limit gives the same.
- **A turn with no end does not block the call.** After `WORDS_LATE_MS` with no words and no sound, what was written of it goes to the agent, and the next turn holds the answer again.
- **The bar says when the microphone does not work**: the phone muted or ended its track, or stopped the page's sound (`AudioContext`). No answer is read until it is back, so the member does not talk to nobody. Not when the member muted it.
- **In an iPhone's browser, a call stops while the page is out of sight, and comes back** (task daf8a779). The page cannot tell a locked screen from another app. At once the microphone gives no sound, and a reading stops. When the page is shown, it gets its sound and microphone back and always opens a new session: after a sleep, the state of the old connection proves nothing. Then it reads what came meanwhile, and what was being read, from the start of its sentence. It tries for `BACK_LIMIT_MS`, because the network comes back later than the screen.
- **When that does not work, the call waits for a press on Continue**, with the microphone off. It also does so after `AUTO_BACK_MS` away: a page that was forgotten must not open the microphone by itself. The time away is the larger of two clocks, because `performance.now()` can stand while a phone sleeps.
- **On other devices, and in our iPhone app, a call goes on out of sight.** When its connection breaks there, it opens a new session with the microphone that it still has, and tries again every `AWAY_RETRY_MS`, up to `AUTO_BACK_MS`. A connection that breaks again and again gets no new quiet time, so `SILENCE_ENDS_MS` ends a call that nobody uses. A computer that slept that long waits for Continue. It never asks for a microphone out of sight: one that ended waits until the page is shown. On every device, a connection or a microphone track that breaks up to `JUST_BACK_MS` after the page is shown brings the call back too. How the app does it: [mobile-apps.md](mobile-apps.md), section 4.
- **The live model has no tools and no brief about the member.** The page itself sends every sentence to the agent. A tool to hand work over was worse: in 2 of 12 paused sentences the model promised something and handed nothing over.
- **A call message is only text**, as an ask reply is: never a command, never the answer to a prompt or a picker. The server guards this.
- **`CALL_NOTE`** tells the agent that words can be misheard, that it writes one short line before its first tool call, that its text is read word for word to a listener who cannot skim and may want to step in (so: of several points the most important one and an offer of the rest, and all of it aloud when they ask for a list, the rest or detail), and that a spoken OK is not enough for something hard to undo. This is an instruction, not a lock.
- **The agent can mark a part of its answer as chat only** (task 392b4644), with `<chat-only>` around a link, a list, code or a table. It needs no tool, so it works on every engine. The server takes the mark out where the text becomes a chat entry (`shared/chat-only.ts`), and the entry keeps what the call reads (`metadata.callText`). A tag with no partner hides nothing. The agent says in its own words that the part is in the chat; when all of the answer is marked, the call says that it is on the screen.
- **A typed command is not always a question.** The chat entry of each typed command names its send, and `metadata.starts` (`UserEntryStarts` in `shared/types/chat.ts`) says what it starts. A skill has none: its answer is read out. A command that the office answers itself changes nothing in the turn that runs, and it never makes a working agent look at rest.
- **New words while the agent works.** A running turn that holds nothing but this member's call messages takes them. It is interrupted when it has run no tool: a pause then cut one sentence in two (`CALL_WORDS_NOTE`). When the engine had not taken the first words yet, both messages go in one turn with no note (`server/untaken-send.ts`). Else they go into it at the next step, as an agent's steer does (`steer-delivery-design.md`). They never abort a turn that ran a tool, and in every other turn they wait for its end.
- **Only the answer to the member's last words is told** (task 64774c51). An answer that waits is dropped when newer spoken words go to the agent, and only when the agent is told so. When the office refuses the words, the answer is told after all.
- **Answers with no newer words between them are told once, in order, as one.** What the agent says on its own, or to a typed message, after the member's words went waits up to `JOIN_WAIT_MS` for the answer to them, but not when that turn runs a tool, or ends without an answer. A line of the office ("something went wrong") keeps its place in the order and is told by itself. In a test office, 40 of 50 answers with no tool came within 6 s.
- **The agent learns what was not heard.** When the member speaks over an answer, or before it is read, their message carries `callHeard`: about the last words of the agent that they heard, from the share of the sound that was played. Words that waited behind the member's own call turn were sent before its answer was there. So the office adds `CALL_UNREAD_NOTE` and marks their chat entry (`metadata.lastAnswerUnread`), and the page drops that answer when it gets the entry. The words can come from a page that the agent read, so the server quotes them as data (`callHeardNote`).
- **What is read out:** the text after the last tool step of a turn that this page's messages started, or that the agent started itself. No text is read twice.
- **The first text after the member's words is read at once**, while the turn runs (task d7a4ae03). It comes 1 to 7 s before the tool step, so the page does not wait for that step to know that the text is only a line. With no tool, the first text is the answer. A line that could not be read in time is dropped: the answer alone is told, or the office's line about a prompt. Later texts of a running turn are read after 20 s of silence.
- **A new session of the agent does not end the call.** The office empties the chat (`clear_logs`) while the old session's turn still runs, so the page takes that turn as cut, not as failed. The note that starts the new session (`metadata.handoff`) is the agent's own message, so the first answer after it is read out. The turn in which the agent writes the note is never read out. After a clear, nothing is said until the member speaks.
- **The agent can end the call** when the member says that it is over: `POST /api/agents/:id/end-call`, or the `end_call` tool of an agent with no shell. The agent decides, not a word match, so "end the call with the customer" does not hang up. The office does not see a call, so the route only writes a system entry (`systemEntries.callEnding`), which the page reads in the agent's turn, also after a reconnect. The page reads out what is left, and hangs up. Words of the member that the agent has not answered keep the call open, and the agent decides again.
- **Echo:** the browser cancels it, and a transcript that began while the voice sounded and repeats the words around that place is dropped. The browser needs a moment for it after the voice starts, so the mic can lose the start of a word ("es" of "Yes"): the first word may be the end of one of the voice's words, more than half of it, and a single such word is an echo only in the first `ECHO_START_MS` of a reading. A real "no" over "uno" or "sí" over "así" is lost there. After one echo, the next ones no longer hold that answer.

## Google Live, as measured

- Google opens its own data channel and sends its events there. The page's own channel only has to be in the offer. Listen on both, and send on the last one that opened.
- Connection state `disconnected` can recover; `failed` and `closed` are the end. The member is not heard while it is `disconnected`, so the bar says not to talk yet.
- Google bills the whole session again on each turn, so the page opens a new session after 4 exchanges and switches at a quiet moment.
- `output.transcript.start` comes 0.15 to 0.3 s after the member begins, and their words about 1 s after they stop.
- A session can stay deaf with no error.
- The language (`transcription_config.language_codes`), with synthetic voices, turns of about 1 s and an English with a Catalan accent, exact words right (2026-12-29):

  | Language | English | Catalan | Spanish |
  | --- | --- | --- | --- |
  | none | 39 of 48 | 6 of 16 | 13 of 16 |
  | `en-US` | 44 of 48 | 6 of 16 | 14 of 16 |
  | `ca-ES` | 31 of 48 | 16 of 16 | 5 of 16 |
  | `es-ES`, `en-US` | 33 of 48 | 7 of 16 | 16 of 16 |

  Only the first language of a list has a clear effect. Google takes any code, also one that does not exist, and then guesses as with none. This was measured over Google's WebSocket, not over WebRTC, which calls use. Chinese was not measured.
- In 30 s of speech with no pause, the start came after 0.2 s and the first words after 31 s. Speech in the noise of a shower gave its start after 0.5 s; the noise alone gave none in 40 s. Voices in the background can keep one turn open for 20 s.
- The meter takes a new noise for sound for about 9 s, until its level has learned it. So there is one level for the whole call.
- When the sound stops in the middle of a word, Google ends the turn after 1 s.
- The tone, mixed into the microphone's signal in Chrome with nothing that cancels it, never started a turn, at a `TONE_LEVEL` from 0.017 to 0.5, with and without the browser's sound processing. Speech over it was written down right. The meter takes it for sound, for up to 0.65 s each time. Not tested with a real loudspeaker.

## The microphone and the sound on an iPhone

From WebKit's source, 2026-12-26. Not tested on a phone.

- With no press, `getUserMedia` gives the microphone again with no question only when it was in use less than 1 minute ago (`inactiveMediaCaptureStreamRepromptWithoutUserGestureIntervalInMinutes`), with a press 10 minutes. After that, iOS asks the member. So the page asks by itself only in the first minute, or when the site has the permission for good.
- In a browser, WebKit mutes the microphone of a hidden page on iOS by default (`interruptAudioOnPageVisibilityChangeEnabled`; Safari can override it). So `mic muted` right after `page hidden` in the log is normal.
- `AudioContext` has the state `interrupted`. Others report that `resume()` can have no effect after it, and that the state can say `running` while the clock stands. So the page looks at the clock, and then takes a new context.

## A call in the server log

`agents.callReport` writes a line such as `[voice] call 1a2b3c4d with agent-x: 0 start; 1.8 live; 9.5 turn; 12.1 words sent; 12.8 sent`. The numbers are seconds since the start of the call. The names and reasons are a closed set (`CALL_EVENTS` in `shared/voice.ts`), and the server refuses all else, so no words of the member or the agent get into the log. To read one: `turn` with no `words` is a turn whose end never came; `words echo` was taken for the voice itself; `replace deaf` had sound and no `turn`; `mic` and `page hidden` come from the phone; `back` is the start of a return in a page that is in sight; one out of sight has only `lost`, then `swap`. `woke` says what the page had to replace for it (`press`: it could not), and `stopped` waits for Continue. The line stops at `end`: a message that goes after it has no `sent`.

`heard` comes once for each `turn`, at its first end, just before what it led to. It has only numbers, to tell the member from an echo of the answer and from a noise (task fa2ece93), for example `heard voice 0.8 sound 0.6 after 0.1 peak 0.082 noise 0.004`:

- `voice`: seconds from the first sound of the answer to the turn. Absent when nothing sounded.
- `sound`: seconds of sound over the noise, from up to 1 s before Google's sign. Too low while the page is hidden: it hears 0.68 s of each second there, and the part after its last look is missing at the end of the turn.
- `after`: the part of it while the answer was held; absent with no hold. An echo ends with the voice, but it gives a little here too, because the loudspeaker and the microphone are late.
- `peak` and `noise`: the loudest moment and the noise (RMS, 0 to 1). `peak` can be under the limit for sound (`MEMBER_LEVEL`, or `OVER_NOISE` times the noise). The turns with `words sent` show how loud the member is on the same call.

For a reading that starts late, breaks off or repeats itself:

- `read` is the request, and `sound` the first sound that came out, up to 1 s late in a hidden page.
- `loaded 17.5` came when all sound of the provider's voice was there, 17.5 s of it. The browser's own voice has none.
- `gap` says that the sound ran out before the next piece came: the network or the provider was too slow. The member hears a pause, not the same words again. It comes once for each reading.
- `readEnd` minus `sound`, minus the holds, is how long it sounded. When that is much more than the length after `loaded`, the phone lost time.
- The length alone shows only a large repeat by the provider: the same text, read twice, differed by up to 0.95 s.

## Read aloud on a call, as measured (2026-12-25)

- The first sound comes 0.4 to 0.6 s after the request, as with the live model. In 8 texts no sentence was missing, and no order in a text was obeyed. It drops words in square brackets, so `server/voice-google.ts` takes the brackets out.
- A new paid Google key has 100 requests a day and 10 a minute for each read-aloud model. One answer is one request, a line before the work is one more, and answers that wait are joined. When the first model refuses for its limit, the server asks the second one at once.
- The sound goes through the AudioContext of the microphone's meter: Firefox takes only sound of the same rate out of the microphone's signal.

## Not built

The companion app, the iPhone Action Button, calls to a room, a second transcription for Catalan.
