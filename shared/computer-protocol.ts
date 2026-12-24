// Wire protocol between the office and the Isomux companion, a program on a
// member's own computer that drives its apps through Cua Driver
// (internal-docs/computer-use.md). Both sides treat the other as untrusted:
// the office checks every result, and the companion checks every call. One
// exception: the companion runs the build its office serves (it updates
// itself from it), so it trusts its office's build as much as the first
// download. Grants protect against agents, not against a compromised office.
export const COMPUTER_PROTOCOL = 1;
export const COMPUTER_SOCKET_PATH = "/computer-companion/ws";

// The update path of every companion, whatever its protocol: these two never
// change shape, so a companion of any age can update itself.
// - A hello at another protocol with a valid credential or pairing code gets
//   the frame {kind:"outdated"} and a close with OUTDATED_CLOSE_CODE; nothing
//   is unpaired.
// - GET COMPANION_UPDATE_PATH?target=<target> with
//   "Authorization: Bearer <credential>" and If-None-Match: "<build>": 304
//   when the build is current, else 200 with the binary and ETag: "<build>".
export const COMPANION_UPDATE_PATH = "/computer-companion/companion";
export const OUTDATED_CLOSE_CODE = 4004;
export const COMPANION_TARGETS = ["windows-x64", "darwin-arm64"] as const;
export type CompanionTarget = (typeof COMPANION_TARGETS)[number];

// The actions an agent can ask for. Every window action names a window.
export const COMPUTER_ACTIONS = [
  "apps",
  "open",
  "state",
  "click",
  "type",
  "key",
  "scroll",
  "drag",
  "select",
  "raise",
] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

// Actions the office answers itself, with no call to a companion.
export const COMPUTER_OFFICE_ACTIONS = ["computers"] as const;
export type ComputerOfficeAction = (typeof COMPUTER_OFFICE_ACTIONS)[number];

// The only fields a call carries to the companion, per action. Anything else
// is dropped by the office and refused by the companion.
export const COMPUTER_ACTION_FIELDS: Record<ComputerAction, readonly string[]> =
  {
    apps: [],
    open: ["app"],
    // more: the rows after those the agent has; find: the rows with a text.
    state: [
      "window",
      "screenshot",
      "element",
      "x",
      "y",
      "width",
      "height",
      "more",
      "find",
    ],
    click: ["window", "element", "x", "y", "button", "double"],
    // A field the tree leaves out is typed into by its point, as for click.
    type: ["window", "element", "x", "y", "text"],
    key: ["window", "element", "keys"],
    scroll: ["window", "element", "x", "y", "direction", "amount"],
    // The start is element or x,y; the end is toElement or toX,toY.
    drag: ["window", "element", "x", "y", "toElement", "toX", "toY"],
    // A dropdown element and the text of the option to choose.
    select: ["window", "element", "option"],
    raise: ["window"],
  };

export interface ComputerAgent {
  id: string;
  name: string;
}

// office -> companion
export interface ComputerCall {
  kind: "call";
  id: string;
  agent: ComputerAgent;
  action: ComputerAction;
  args: Record<string, unknown>;
}

export interface ComputerApp {
  // The app id the agent passes to `open`: an AUMID for packaged apps, the
  // exe full path for desktop apps.
  app: string;
  name: string;
  running: boolean;
  allowed: boolean;
  // Only for allowed apps: their windows' titles are app content.
  windows?: { window: number; title: string }[];
}

// companion -> office
export type ComputerResult =
  | {
      kind: "result";
      id: string;
      ok: true;
      apps?: ComputerApp[];
      windows?: { window: number; title: string }[];
      // The accessibility tree as text, with [N] element rows.
      tree?: string;
      // The snapshot the tree's element ids belong to: element = "<snapshot>:<N>".
      snapshot?: string;
      // A window screenshot, base64 PNG.
      png?: string;
      // What the driver said about the action (delivered, not delivered...).
      detail?: string;
      // Only on `scroll`, when the companion could tell: the view moved.
      moved?: boolean;
      // Only with moved: true. Some content stayed in view, at a new place;
      // false means the scroll may have skipped content.
      overlap?: boolean;
      // Only on `drag`, when the companion could tell: the window looks
      // different after the drag.
      changed?: boolean;
    }
  | { kind: "result"; id: string; ok: false; code: string; error: string };

// The member unpaired this computer from the companion: the office forgets
// it (its own computer only, so no id), answers ComputerUnpaired and closes
// the socket. An office that does not know the frame ignores it.
// companion -> office
export interface ComputerUnpair {
  kind: "unpair";
}
// office -> companion
export interface ComputerUnpaired {
  kind: "unpaired";
}

// The first-use prompt of an app, answered at the computer or on a card in
// the member's Isomux Inbox (internal-docs/computer-use.md, Prompt). The
// companion makes the id (16 random bytes, base64url) and takes an answer
// for it once, only while that prompt is open in that process and within
// PROMPT_REMOTE_MS of the card opening. An office or a companion that does
// not know these frames ignores them: the prompt is then only at the
// computer.
export type ComputerPromptAnswer = "session" | "always" | "deny";
export const COMPUTER_PROMPT_ANSWERS: readonly ComputerPromptAnswer[] = [
  "session",
  "always",
  "deny",
];
// companion -> office: a prompt opened, or is still open after a reconnect.
// The office trusts neither name: it checks the agent against its own
// records and shows the app name as plain text.
export interface ComputerPromptOpened {
  kind: "prompt";
  id: string;
  agent: ComputerAgent;
  // The app's name, and whether it reaches the whole computer (the prompt's
  // extra line).
  app: { name: string; whole: boolean };
}
// office -> companion: the member's answer on the card.
export interface ComputerPromptAnswerFrame {
  kind: "promptAnswer";
  id: string;
  answer: ComputerPromptAnswer;
}
// companion -> office: the prompt settled (`answer`, at the computer or on
// the card), or its remote answer window ended with no answer (`expired`;
// the prompt at the computer stays). `waited`: the agents whose call for it
// stopped waiting (app_unanswered), whom the office tells the answer.
export type ComputerPromptClosed =
  | {
      kind: "promptClosed";
      id: string;
      answer: ComputerPromptAnswer;
      by: "computer" | "office";
      waited: string[];
    }
  | { kind: "promptClosed"; id: string; expired: true };

// One computer in the answer of the `computers` action.
export interface AgentComputer {
  id: string;
  name: string;
  online: boolean;
  outdated: boolean;
  // Only while it is online.
  os?: string;
}

export interface MemberComputerStatus {
  computers: {
    id: string;
    name: string;
    pairedAt: number;
    online: boolean;
    os?: string;
    companion?: string;
    // Its companion is not the build this office serves (or spoke an older
    // protocol in this server run).
    outdated?: boolean;
  }[];
}
