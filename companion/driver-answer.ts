// The answer an agent gets for a Cua Driver result: the driver's own words
// where they fit, ours where its text names things that agents do not have.
import type { ComputerResult } from "../shared/computer-protocol";
import { isWindow } from "./fields";
import type { ToolResult } from "./mcp";
import { keysInstead } from "./page-scroll";
import type { ScrollDirection } from "./scroll-check";

export const DRIVER_TEXT_MAX = 2000;

// Several driver reasons in one detail of at most DRIVER_TEXT_MAX
// characters (the office's limit), each cut to its share so none is lost.
export function joinReasons(reasons: string[]): string {
  const share = Math.floor(
    (DRIVER_TEXT_MAX - (reasons.length - 1)) / reasons.length,
  );
  return reasons.map((r) => r.slice(0, share)).join("\n");
}

// The driver's words for a refused scroll name a way that agents do not have.
export const ownScrollWords = (
  result: ComputerResult,
  direction: ScrollDirection,
): ComputerResult =>
  !result.ok &&
  result.code === "driver_refused" &&
  /delivery_mode|foreground/i.test(result.error)
    ? {
        ...result,
        error: `The app did not take the scroll in the background. ${keysInstead(direction)}`,
      }
    : result;

// pid: the target window's process, for a refusal under its own popup.
export function driverAnswer(result: ToolResult, pid?: number): ComputerResult {
  const detail = result.text.slice(0, DRIVER_TEXT_MAX);
  // The driver no longer has the read that the element or the point is
  // from, and its text names sessions and tools agents do not have.
  const gone = [
    result.structured?.code,
    (result.structured?.refusal as { code?: unknown } | undefined)?.code,
  ];
  if (result.isError && gone.includes("stale_element_token"))
    return {
      kind: "result",
      id: "",
      ok: false,
      code: "element_unknown",
      error:
        "That element is not from the last state of this window. Read the window again.",
    };
  if (result.isError && gone.includes("screenshot_context_missing"))
    return {
      kind: "result",
      id: "",
      ok: false,
      code: "read_again",
      error: "x and y need a new read of this window. Read it with state.",
    };
  // The Mac driver refuses a background click that would open a web
  // dropdown's menu (the menu brings the browser in front), and its text
  // names tools agents do not have.
  if (
    result.isError &&
    result.structured?.code === "select_menu_would_raise_window"
  )
    return {
      kind: "result",
      id: "",
      ok: false,
      code: "use_select",
      error:
        "That is a web dropdown: choose its option with select (window, element, option).",
    };
  // Windows refuses an input injected at a screen point that another window
  // covers (the grant prompt included), and its text says to retry in the
  // foreground, which agents cannot ask for. Raise uncovers the point. A
  // posted click (a left click in Chrome, for example) goes to the target
  // window by its handle and is not refused. A value write (type by element,
  // select) into a Chromium window that is fully covered or minimized is
  // refused with the same code. 0.68.0 wrote there, and the page got it.
  if (result.isError && result.structured?.code === "background_occluded")
    return {
      kind: "result",
      id: "",
      ok: false,
      code: "window_covered",
      error:
        "This window is minimized, or another window covers it: raise it, then try again.",
    };
  // The Mac refuses a background input at a point that a popup or menu of
  // the same app covers (it would land on the window under it), and its
  // text names tools agents do not have. The popup is a window of its own:
  // the agent reads it and clicks in it.
  const covering = result.structured;
  if (
    result.isError &&
    covering?.code === "target_occluded" &&
    pid !== undefined &&
    covering.covering_pid === pid &&
    isWindow(covering.covering_window)
  )
    return {
      kind: "result",
      id: "",
      ok: false,
      code: "popup_covers",
      error: `A popup or menu of this app covers that point. It is window ${covering.covering_window}: read it with state, then click in it.`,
    };
  if (result.isError)
    return {
      kind: "result",
      id: "",
      ok: false,
      code: "driver_refused",
      error: detail,
    };
  return { kind: "result", id: "", ok: true, detail };
}
