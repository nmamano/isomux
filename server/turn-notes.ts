// The notes that stand before the messages of a turn (agent-manager's flush),
// or in a notice block of the next one.

// Notes Isomux puts before messages it delivers into or across a busy turn
// (internal-docs/steer-delivery-design.md). The interrupt notes replace the
// "queued while you were processing" note when a send-now cut the turn: the
// backend reports the cut tool call as rejected by the user, and the receiver
// must not read that as a human decision.
export const AGENT_INTERRUPT_NOTE =
  "[Isomux: another agent interrupted your turn to deliver this. Any rejection or interruption text just before it came from that interruption, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]";
// An agent's abort delivers no message to carry the note above, so the
// target's next turn carries this one instead (runAgentTurn's stop-notice).
export const AGENT_STOP_NOTE =
  "[Isomux: another agent stopped your previous turn. Any rejection or interruption text at the end of that turn came from that stop, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]";
// The backend stopped the turn itself (turn_completed.backendStopped): the
// engine may tell the model the user interrupted it.
export const BACKEND_STOP_NOTE =
  "[Isomux: Isomux stopped your previous turn. Any rejection or interruption text at the end of that turn came from that stop, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]";
export const MEMBER_INTERRUPT_NOTE =
  "[Isomux: a member interrupted your turn to deliver this. A tool call cut short may have done partial work: check its effects before you continue.]";
// The member spoke on while the turn that had their first words had run no
// tool (a call, task d49f6630).
export const CALL_WORDS_NOTE =
  "[Isomux: these words came while you worked on the message before, and stopped that turn. At most a part of its answer was read out: answer that message too.]";
// Messages a conversation change carried to the next session (QueuedMessage.
// carried) were written for the context before it.
export const CARRIED_NOTE_ONE =
  "[Note: this message was sent before a conversation change, so it may refer to context you do not have.]";
export const CARRIED_NOTE_OTHER =
  "[Note: these messages were sent before a conversation change, so they may refer to context you do not have.]";
// Messages that waited behind a running turn.
export const QUEUED_NOTE_ONE =
  "[Note: this message was queued while you were processing your previous turn - the sender had not seen your most recent reply when they sent it.]";
export const QUEUED_NOTE_OTHER =
  "[Note: these messages were queued while you were processing your previous turn - the sender had not seen your most recent reply when they sent them.]";

const ONE_MESSAGE_NOTES = [
  CARRIED_NOTE_ONE,
  MEMBER_INTERRUPT_NOTE,
  CALL_WORDS_NOTE,
  QUEUED_NOTE_ONE,
];

// An engine's user message without the notes a turn with one message can start
// with, for the match with the chat's text (edit-target.ts). A turn with
// several messages is one user message for the engine, so an edit cannot find
// one of them with or without its notes.
export function stripTurnNotes(text: string): string {
  const note = ONE_MESSAGE_NOTES.find((n) => text.startsWith(`${n}\n\n`));
  return note ? stripTurnNotes(text.slice(note.length + 2)) : text;
}
