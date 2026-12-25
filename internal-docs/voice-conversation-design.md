# Voice calls with an agent

Approved by Nil on 2026-12-23 and built in task d49f6630. Calls run on Google first; OpenAI is next. Allow and Deny are only on the screen. A call is a new way to chat, and to the member there is one person on the line: the agent they called.

## The parts

```
member's mic  <-- WebRTC, sound -->  Google (ears, mouth, the quick word)
      page    <-- a data channel: the written words of both sides
      page     -- the member's words, POST /api/agents/:id/messages {call: true} -->  the agent
      page    <-- the agent's text, over the office socket
      page     -- "ANSWER: ..." on the data channel -->  Google says it
```

- `server/voice-google-live.ts`, `server/routes/handlers/voice-call.ts`: `POST /api/agents/:id/call` creates the session (`store: false`), makes its one-time token and trades the WebRTC offer, with the member's key. Neither the key nor the token reaches the browser. The voice's instructions are here.
- `ui/voice-call/call.ts`: the state machine, with no DOM and no provider. Its constants are the times and limits.
- `ui/voice-call/google-live.ts`: the provider part. OpenAI becomes a second one.
- `ui/voice-call/active-call.ts`: the call of the page, outside React, so it goes on in every view.

## Rules

- **The voice has no tools and no brief about the member.** It says a quick word ("Got it"), and later the agent's answer. A tool to hand work over was worse: in 2 of 12 paused sentences the voice promised something and handed nothing over. So the page itself sends every sentence to the agent.
- **A call message is only text**, as an ask reply is: never a command, never the answer to a prompt or a picker. The server guards this.
- **`CALL_NOTE`** tells the agent that words can be misheard, that its answer is read aloud, and that a spoken OK is not enough for something hard to undo. This is an instruction, not a lock.
- **New words while the agent works.** A running turn that holds nothing but this member's call messages takes them. It is interrupted when it has run no tool: a pause then cut one sentence in two (`CALL_WORDS_NOTE`). When the engine had not taken the first words yet, both messages go in one turn with no note (`server/untaken-send.ts`). Else they go into it at the next step, as an agent's steer does (`steer-delivery-design.md`). They never abort a turn that ran a tool, and in every other turn they wait for its end.
- **Every finished answer is told once, in order, and answers that wait are told as one.** An answer that is ready while newer words are with the agent waits up to `JOIN_WAIT_MS` for the newer answer, but not when that turn runs a tool, or ends without an answer. A line of the office ("something went wrong") keeps its place in the order and is told by itself: Google left out an answer that followed it in one text. In a test office, 40 of 50 answers with no tool came within 6 s.
- **The chat shows the quick word** under the member's message (`callSaid`, sent with the words). The agent does not read it.
- **The agent learns what was heard.** When the member speaks over an answer, their next message carries `callHeard`: about the last words that they heard. Google writes the words 1 to 2.6 s before their sound, so the page leaves out the last 2 s. The words can come from a page that the agent read, so the server quotes them as data (`callHeardNote`).
- **What is read out:** the text after the last tool step of a turn that this page's messages started, or that the agent started itself. During a long turn, the newest text after 20 s of silence.
- **Echo:** the browser cancels it, and a transcript that began while the voice sounded and repeats its words is dropped.

## Google Live, as measured

- Google opens its own data channel and sends its events there. The page's own channel only has to be in the offer. Listen on both, and send on the last one that opened.
- Connection state `disconnected` can recover; `failed` and `closed` are the end. The member is not heard while it is `disconnected`, so the bar says not to talk yet.
- Text sent while the member speaks gets lost, so an answer waits until neither side speaks.
- Google bills the whole session again on each turn, so the page opens a new session after 4 exchanges and switches at a quiet moment.
- Google sometimes leaves a turn of the voice open (no `output.audio.stop`): 3 of about 35 quick words. An answer sent into it is lost or comes out as nonsense. After 1.5 s with no sound, a new session takes over and tells the answer.
- By itself, the voice sometimes says more than a quick word, and makes up a fact. Past 48 characters or 4 s of sound, the page makes it silent and replaces the session.
- A session can stay deaf with no error. After 8 s of sound with no words, the page replaces it once, and then the bar says so.

## Not built

The companion app, the iPhone Action Button, a locked phone, calls to a room, a second transcription for Catalan.
