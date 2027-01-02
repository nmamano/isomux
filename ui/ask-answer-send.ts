// An answer to an ask on its way to the office. It lives outside the card that
// sent it, which unmounts while the answer goes: the store says where the
// answer stands (answeredAsks, askErrors), and every card draws that.
//
// With no answer from the office, the same try goes out again until the
// office answers or ASK_RESEND_WINDOW_MS is over. The try keeps its
// clientMessageId, so the office takes it once, and its updatedAt, so an ask
// that changed meanwhile refuses it. In memory only: a page reload ends it, and
// the ask is still open.

import type { Dispatch } from "react";
import type {
  AskDraftedRes,
  AskQuestionRes,
  AskRewriteReq,
} from "../shared/contract-shapes.ts";
import { apiFetch, ApiError, NoConnectionError } from "./api.ts";
import { errorReason } from "./error-text.ts";
import type { AnswerBody, AnswerKind } from "./log-view/ask-answer.ts";
import type { Action } from "./store-state.ts";

// How long after the first failure an answer goes out again by itself. A page
// that slept longer makes one last try when it wakes.
export const ASK_RESEND_WINDOW_MS = 2 * 60_000;
// The waits between the tries; the last one repeats.
const RESEND_DELAYS_MS = [1_000, 2_000, 4_000, 5_000];

// keepalive's body limit is 64 KiB over all of a page's keepalive requests
// in flight; fetch refuses a larger body at once. Over this, an answer goes
// without keepalive.
const KEEPALIVE_MAX_BYTES = 60_000;

export interface AskAnswerTry {
  askId: string;
  // The agent the ask is from, for the "answered first" notice when the ask is
  // gone from the store by then.
  agentId: string;
  kind: AnswerKind | "rewrite";
  body: (AnswerBody | AskRewriteReq) & { clientMessageId: string };
  // The ask stays open once the agent has the answer: a rewrite, or an answer
  // that goes to the rule stage.
  staysOpen: boolean;
}

const onTheirWay = new Set<string>();

// Whether an answer to this ask is on its way or waits for the connection.
export function isAskAnswerSending(askId: string): boolean {
  return onTheirWay.has(askId);
}

// Sends the answer and says in the store how it ended; true once the agent has
// it. False too when the draft's app asks a question first: the ask stays open
// with an empty field. Never rejects. The first request starts in the same task as the call: a
// page event must start it before the page goes.
export async function sendAskAnswer(
  dispatch: Dispatch<Action>,
  answer: AskAnswerTry,
  // The first try outlives the page (a send on pagehide).
  opts?: { keepalive?: boolean },
): Promise<boolean> {
  const { askId: id, agentId } = answer;
  if (onTheirWay.has(id)) return false;
  onTheirWay.add(id);
  let failure: { err: unknown } | null = null;
  let end: AnswerEnd;
  try {
    end = await postUntilAnswered(answer, opts?.keepalive === true, () =>
      dispatch({ type: "ask_answered", id, phase: "waiting" }),
    );
  } catch (err) {
    failure = { err };
  }
  onTheirWay.delete(id);

  if (!failure) {
    const asksBack = end?.status === "question";
    dispatch(
      answer.staysOpen || asksBack
        ? { type: "ask_answer_taken", id }
        : { type: "ask_removed", id },
    );
    if (end?.status === "drafted")
      dispatch({
        type: "ask_result_shown",
        askId: id,
        result: {
          kind: "gmail-draft",
          agentId,
          ...(end.url === undefined ? {} : { url: end.url }),
        },
      });
    return !asksBack;
  }
  const { err } = failure;
  // Another member answered first (task 9461c464): the ask is closed, and the
  // notice names them, also when the ask left this page before.
  if (
    err instanceof ApiError &&
    err.code === "ask_closed" &&
    typeof err.detail?.by === "string"
  ) {
    dispatch({ type: "ask_removed", id });
    dispatch({
      type: "ask_result_shown",
      askId: id,
      result: { kind: "answered-first", agentId, by: err.detail.by },
    });
    return false;
  }
  const reason = errorReason(err);
  dispatch({
    type: "ask_answer_failed",
    id,
    error: reason.kind === "network" ? { ...reason, retry: answer } : reason,
  });
  return false;
}

// What the office answers with, beside 204: a question of the draft's app, or a
// draft in Gmail.
type AnswerEnd = AskQuestionRes | AskDraftedRes | undefined;

// Posts the try until the office answers it: with its error, that is thrown.
// `onNoAnswer` runs after each try that got no answer and is not the last one.
async function postUntilAnswered(
  { askId, kind, body }: AskAnswerTry,
  keepalive: boolean,
  onNoAnswer: () => void,
): Promise<AnswerEnd> {
  const bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  let outlivesPage = keepalive && bytes <= KEEPALIVE_MAX_BYTES;
  // What the network or the page coming back does now: it cuts the wait, or
  // replaces a try that may hang on the old connection. The office takes both
  // as one.
  let goNow = () => {};
  const onOnline = () => goNow();
  const onVisibility = () => {
    if (document.visibilityState === "visible") goNow();
  };
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisibility);
  try {
    let firstFailure: number | null = null;
    for (let failures = 0; ;) {
      const request = new AbortController();
      let replaced = false;
      goNow = () => {
        replaced = true;
        request.abort();
      };
      try {
        return await apiFetch<AnswerEnd>(
          "POST",
          `/api/asks/${askId}/${kind}`,
          body,
          {
            signal: request.signal,
            ...(outlivesPage ? { keepalive: true } : {}),
          },
        );
      } catch (err) {
        outlivesPage = false;
        if (replaced && !(err instanceof ApiError)) continue;
        if (!(err instanceof NoConnectionError)) throw err;
        firstFailure ??= Date.now();
        if (Date.now() - firstFailure >= ASK_RESEND_WINDOW_MS) throw err;
      }
      onNoAnswer();
      const delay =
        RESEND_DELAYS_MS[Math.min(failures++, RESEND_DELAYS_MS.length - 1)];
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        goNow = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisibility);
  }
}
