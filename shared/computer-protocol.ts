// Wire protocol between the office and the Isomux companion, a program on a
// member's own computer that drives its apps through Cua Driver
// (internal-docs/computer-use.md). Both sides treat the other as untrusted:
// the office checks every result, and the companion checks every call.
export const COMPUTER_PROTOCOL = 1;
export const COMPUTER_SOCKET_PATH = "/computer-companion/ws";

// The actions an agent can ask for. Every window action names a window.
export const COMPUTER_ACTIONS = [
  "apps",
  "open",
  "state",
  "click",
  "type",
  "key",
  "scroll",
] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

// The only fields a call carries to the companion, per action. Anything else
// is dropped by the office and refused by the companion.
export const COMPUTER_ACTION_FIELDS: Record<ComputerAction, readonly string[]> =
  {
    apps: [],
    open: ["app"],
    state: ["window", "screenshot"],
    click: ["window", "element", "x", "y", "button", "double"],
    type: ["window", "element", "text"],
    key: ["window", "element", "keys"],
    scroll: ["window", "element", "x", "y", "direction", "amount"],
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
    }
  | { kind: "result"; id: string; ok: false; code: string; error: string };

export interface MemberComputerStatus {
  computers: {
    id: string;
    name: string;
    pairedAt: number;
    online: boolean;
    os?: string;
    companion?: string;
  }[];
}
