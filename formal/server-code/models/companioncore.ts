// One companion on a member's computer and the office: the real main() of companion/main.ts from the grants to the end, with its real core
// (calls, prompt, cards), grant store, office connection and shutdown, against the real ComputerService, ComputerStore and prompt cards of
// the office. formal/companion/Companion.tla has the same rules (Core, Card and Cli). Left out: the update, a second start, the lock of two
// companions and the watchdog's process (they are in companionlock), and the Mac.
// Assumption of formal/companion/README.md: a crash after the member's request ends its promise, because the watchdog starts the companion
// again (A5).
import { GrantStore } from "../../../companion/grants.ts";
import { releaseLock, takeLock } from "../../../companion/lock.ts";
import { STILL_PAIRED } from "../../../companion/shutdown.ts";
import { createComputerPrompts } from "../../../server/computer-prompts.ts";
import { ComputerService } from "../../../server/computer-service.ts";
import { ComputerStore } from "../../../server/computer-store.ts";
import { credentialHash } from "../../../server/device-pairing.ts";
import { createCompanion } from "part:companion-main";
import { alarms } from "../stand-ins/alarms.ts";
import { computer } from "../stand-ins/computer.ts";
import { broken, disk } from "../stand-ins/fs.ts";
import { lines } from "../stand-ins/line.ts";

// The configuration.
const MAX_STEPS: number = 9;
const MAX_CALLS: number = 1;
const ANSWERS: string = "session always deny";
const CARDS: boolean = false; // the member answers on the card in the office
const MENU: string = "stop unpair";
const MEMBER_STARTS: number = 0;
const MAX_CRASHES: number = 0;
const REVOKES: boolean = false; // Unpair in Integrations
const PAIRS: number = 0; // new pairing keys
const LOSSES: number = 0;
const PASSES: string = "unpair"; // limits that can pass: unpair (5 s), wait (30 s), card (15 min)
const DRIVER_WAIT: boolean = false; // the driver takes its time to stop
const STUCK: boolean = false; // office.json can be neither removed nor emptied

type Answer = "session" | "always" | "deny";
type Limit = "unpair" | "wait" | "card";
type Slot = 0 | 1;
const HOME = "/c";
const FILES = { config: HOME + "/office.json", grants: HOME + "/grants.json" };
const APP = "C:\\x.exe";
const KEY = "path:c:\\x.exe";
const ORIGIN = "https://office.x";

let steps = 0;
let calls = 0;
let crashes = 0;
let starts = 0;
let pairs = 0;
let losses = 0;
let pid = 0;
let running = false;
let restartDue = false; // the watchdog saw a non-zero exit
let menu: { pick: (command: string) => void } | null = null;
let dialogs: { n: number; answer: (answer: Answer) => void }[] = [];
let dialogCount = 0;
let asks: any[] = [];
let askCount = 0;
let codes: string[] = [];
let driverWaits: (() => void)[] = [];
// The member's word: what they allowed, and what they stopped.
let allowed = { session: 0, always: false }; // session: the pid whose prompt they answered
let stopped = false; // Stop or Unpair, and no start by the member since
let unpairAsked = false; // an unpair since the last pairing
let excused = false; // a crash after that (A5)
let cutShort = false; // the last unpair was cut short by a crash: the credential stays until the next unpair or pairing
let sent = 0; // calls that the office sent
let got = 0; // calls that the companion got before the member's Stop or Unpair
let acted = 0;
let exempt = 0; // calls that the office sent before the last unpair
let revoked: string[] = [];
let cardOf: Record<string, number> = {};
let expired: string[] = [];
let lastCard: string | null = null;
let faults = {
  grant: false,
  admit: false,
  start: false,
  unpair: false,
  pair: false,
  card: false,
  late: false,
};
let told = false; // the member read that the computer is still paired
let seen = {
  acted: false,
  cardAct: false,
  refused: false,
  restarted: false,
  again: false,
};

const store = new ComputerStore("/computers.json", () => 1);
const service: any = new ComputerService(
  store,
  { memberExists: () => true },
  {
    prompts: {
      opened: (...args: [any, any]) => prompts.opened(...args),
      closed: (...args: [any, any]) => prompts.closed(...args),
      computerGone: (id: string) => prompts.computerGone(id),
    },
  },
);
const prompts = createComputerPrompts({
  asks: {
    listAll: () => asks,
    get: (id: string) => asks.find((ask) => ask.id === id) ?? null,
    create: (ask: object) => {
      askCount = askCount + 1;
      asks = [...asks, { id: "ask" + askCount, updatedAt: 1, ...ask }];
    },
    remove: (id: string) => {
      asks = asks.filter((ask) => ask.id !== id);
    },
  } as never,
  agent: () => ({ name: "a", managerUserId: "max" }),
  memberName: () => "max",
  sendAnswer: (...args) => service.sendPromptAnswer(...args),
  notify: () => {},
});

const read = (path: string) =>
  disk.files[path] ? JSON.parse(disk.files[path]) : undefined;
const quiet = () => {};
const onDisk = (): string[] => read(FILES.grants)?.always ?? [];
const paired = (credential: string) =>
  store.computerForHash(credentialHash(credential)) !== undefined;

// The office's end of a socket.
lines.opened = (line: any) => {
  const born = pid;
  const ws: any = {
    data: { kind: "computer" },
    send: (text: string) => {
      const message = JSON.parse(text);
      if (
        (message.kind === "ready" || message.kind === "paired") &&
        line.credential &&
        revoked.includes(line.credential)
      )
        faults = { ...faults, pair: true };
      if (message.kind === "call") sent = sent + 1;
      if (line.ext.readyState === 1)
        line.toCompanion = [...line.toCompanion, text];
    },
    close: (code?: number) => {
      if (line.closed) return;
      line.closed = true;
      line.toOffice = [];
      service.close(ws);
      if (line.ext.readyState === 1)
        line.toCompanion = [...line.toCompanion, { close: code ?? 1000 }];
      tidy();
    },
  };
  line.office = ws;
  line.pid = born;
  service.open(ws);
  void Promise.resolve().then(() => line.ext.onopen?.());
};
const tidy = () => {
  lines.all = lines.all.filter(
    (line: any) =>
      !(
        line.toOffice.length + line.toCompanion.length === 0 &&
        (line.closed || line.ext.readyState !== 1)
      ),
  );
};
// What the process leaves when it ends.
const ends = () => {
  running = false;
  menu = null;
  dialogs = [];
  driverWaits = [];
  computer.alive = computer.alive.filter((one) => one !== pid);
  alarms.waiting = [];
  for (const line of lines.all as any[]) {
    if (line.ext.readyState !== 1) continue;
    line.ext.onclose = null;
    line.ext.onmessage = null;
    line.ext.close();
  }
  tidy();
};
const exits = (code: number) => {
  if (!running) return;
  ends();
  if (code !== 0) restartDue = true;
};
const environment = (mine: number) => ({
  windows: true,
  mac: false,
  home: HOME,
  grantsPath: FILES.grants,
  configPath: FILES.config,
  logPath: HOME + "/log",
  process: {
    platform: "win32",
    on: quiet,
    exit: (code: number) => pid === mine && exits(code),
  },
  runner: { killAll: quiet, owns: () => false },
  say: async (text: string) => {
    if (text === STILL_PAIRED) told = true;
  },
  log: quiet,
  platform: { uninstall: async () => {} },
  SIGNALS: [],
  trayStatus: () => ({}),
  createTray: (options: any) => {
    menu = { pick: options.onCommand };
    return {
      update: quiet,
      balloon: quiet,
      close: async () => {
        if (pid === mine) menu = null;
      },
    };
  },
  showLog: quiet,
  setInterval: quiet,
  ensureDriver: async () => "",
  driverSupervisor: () => ({
    start: async () => {},
    stop: () =>
      new Promise<void>((done) => {
        if (DRIVER_WAIT) driverWaits = [...driverWaits, done];
        else done();
      }),
    call: async (tool: string) => {
      if (tool === "launch_app") acts(mine);
      return {
        text: "",
        images: [],
        isError: false,
        structured: { apps: [{ name: "x", path: APP }], windows: [] },
      };
    },
  }),
  checkMacPermissions: async () => {},
  records: (result: any) => result.structured.apps,
  createResolver: () => ({ resolveWindow: async () => null }),
  loadDesktop: () => undefined,
  createPrompt: () => (_agent: unknown, _app: unknown, signal: any) => {
    dialogCount = dialogCount + 1;
    const n = dialogCount;
    return new Promise<Answer>((answer) => {
      dialogs = [...dialogs, { n, answer }];
      signal.addEventListener("abort", () => {
        dialogs = dialogs.filter((dialog) => dialog.n !== n);
        // The office's answer closed this prompt: it must be the answer to one of its own cards, while that card was open.
        if (lastCard === null || cardOf[lastCard] !== n)
          faults = { ...faults, card: true };
        if (lastCard !== null && expired.includes(lastCard))
          faults = { ...faults, late: true };
        answer("deny");
      });
    });
  },
  COMPANION_BUILD: "dev",
  release: () => "1",
  hostname: () => "box",
  UPDATE_BY_HAND: "",
});
const acts = (mine: number) => {
  seen = { ...seen, acted: true, cardAct: seen.cardAct || lastCard !== null };
  acted = acted + 1;
  if (!(allowed.session === mine || allowed.always) && acted > exempt)
    faults = { ...faults, grant: true };
  if (stopped && pid === stoppedPid && acted > got)
    faults = { ...faults, admit: true };
};

// main() up to the grants: the lock, the saved credential or the pairing key.
const startNow = (code: string | null) => {
  pid = pid + 1;
  computer.pid = pid;
  computer.alive = [...computer.alive.filter((one) => one !== 1), pid];
  running = true;
  restartDue = false;
  const mine = pid;
  const companion = createCompanion(environment(mine));
  const main = takeLock(HOME, { log: quiet }).then((took: boolean) => {
    if (!took) return exits(0);
    const config = companion.readConfig();
    if (config === undefined && code === null) {
      // The pairing dialog opens, and the member closes it.
      releaseLock(HOME);
      return exits(0);
    }
    if (config === undefined) new GrantStore(FILES.grants).clear();
    return companion.run(
      ORIGIN,
      config === undefined
        ? { code: code! }
        : { credential: config.credential },
    );
  });
  void main.catch(companion.failed);
};
{
  const { code } = store.pair("max");
  const { credential } = store.redeem(code, "box", () => true)!;
  disk.files = {
    ...disk.files,
    [FILES.config]: JSON.stringify({ origin: ORIGIN, credential }),
  };
}
let started = false;
// The computer signs in: the companion of a paired computer connects.
export const start = () => {
  if (started) return;
  started = true;
  if (STUCK) broken.remove = broken.file = "/office.json";
  startNow(null);
};

const step = (possible: boolean, make: () => unknown) => {
  if (!started || steps === MAX_STEPS || !possible) return;
  if (make() !== false) steps = steps + 1;
};
export const toOffice = (which: Slot) =>
  step(
    lines.all[which] !== undefined && lines.all[which].toOffice.length > 0,
    () => {
      const line: any = lines.all[which];
      const [first, ...rest] = line.toOffice;
      line.toOffice = rest;
      if (typeof first !== "string") {
        if (!line.closed) {
          line.closed = true;
          service.close(line.office);
        }
      } else if (!line.closed) {
        const message = JSON.parse(first);
        if (message.kind === "hello") {
          line.credential = message.credential;
          // A companion that starts by itself after the member stopped agent use.
          if (
            message.credential &&
            stopped &&
            line.ext.readyState === 1 &&
            line.pid !== stoppedPid &&
            !excused
          )
            faults = { ...faults, start: true };
        }
        if (message.kind === "prompt" && !(message.id in cardOf))
          cardOf = { ...cardOf, [message.id]: dialogCount };
        if (message.kind === "promptClosed" && message.expired)
          expired = [...expired, message.id];
        const before = store.computers("max");
        service.message(line.office, first);
        if (message.kind === "hello" && message.code) {
          const live = (lines.all as any[])
            .filter((other) => other !== line && !other.closed)
            .map((other) => other.office.data.computer);
          if (
            before.some(
              (one) =>
                live.includes(one.id) && !store.computers("max").includes(one),
            )
          )
            faults = { ...faults, pair: true };
        }
      }
      tidy();
    },
  );
export const toCompanion = (which: Slot) =>
  step(
    lines.all[which] !== undefined && lines.all[which].toCompanion.length > 0,
    () => {
      const line: any = lines.all[which];
      const [first, ...rest] = line.toCompanion;
      line.toCompanion = rest;
      if (typeof first !== "string") {
        if (line.ext.readyState === 1) {
          line.ext.readyState = 3;
          line.ext.onclose?.({ code: first.close });
        }
      } else if (line.ext.readyState === 1) {
        const message = JSON.parse(first);
        if (message.kind === "call") {
          if (!stopped) got = got + 1;
        }
        if (message.kind === "promptAnswer") {
          lastCard = message.id;
          // The companion takes the member's word from the card, unless it was for an earlier prompt or an expired card.
          if (
            cardOf[message.id] === dialogs[0]?.n &&
            !expired.includes(message.id)
          )
            takeWord(message.answer);
        }
        if (message.kind === "refused") {
          seen = { ...seen, refused: true };
          forget();
        }
        line.ext.onmessage?.({ data: first });
        if (message.kind === "paired" && read(FILES.config) !== undefined) {
          unpairAsked = false;
          cutShort = false;
        }
      }
      tidy();
    },
  );
const takeWord = (answer: Answer) => {
  if (menu === null && !running) return;
  if (answer === "session") allowed = { ...allowed, session: pid };
  if (answer === "always") allowed = { ...allowed, always: true };
};
const forget = () => {
  exempt = sent;
  allowed = { session: 0, always: false };
  unpairAsked = true;
  cutShort = false;
};

// The agent opens the app (its call goes to the companion).
export const agentCalls = () =>
  step(
    calls < MAX_CALLS &&
      service.status("max").computers.some((one: any) => one.online),
    () => {
      calls = calls + 1;
      void service.act(
        "max",
        { id: "a", name: "a" },
        { action: "open", app: APP },
      );
    },
  );
export const answerDialog = (answer: Answer) =>
  step(ANSWERS.split(" ").includes(answer) && dialogs.length > 0, () => {
    const [dialog, ...rest] = dialogs;
    dialogs = rest;
    lastCard = null;
    takeWord(answer);
    dialog.answer(answer);
  });
export const answerCard = (answer: Answer) =>
  step(
    CARDS && ANSWERS.split(" ").includes(answer) && asks.length > 0,
    () => prompts.answer(asks[0].id, "max", answer).ok,
  );

let stoppedPid = 0;
export const pick = (command: "stop" | "unpair") =>
  step(MENU.split(" ").includes(command) && menu !== null, () => {
    stopped = true;
    excused = false; // a new request: only a crash after it counts
    stoppedPid = pid;
    if (command === "unpair") {
      forget();
      asked = pid;
    }
    menu!.pick(command);
  });
let asked = 0; // the process that the member asked to unpair
export const passes = (limit: Limit) =>
  step(PASSES.split(" ").includes(limit), () => {
    const ms = limit === "unpair" ? 5000 : limit === "wait" ? 30000 : 900000;
    const alarm = alarms.waiting.find((one) => one.ms === ms);
    if (!alarm) return false;
    alarms.waiting = alarms.waiting.filter((one) => one !== alarm);
    alarm.run();
  });
export const connectAgain = () =>
  step(
    alarms.waiting.some((one) => one.ms < 5000),
    () => {
      const alarm = alarms.waiting.find((one) => one.ms < 5000)!;
      alarms.waiting = alarms.waiting.filter((one) => one !== alarm);
      seen = { ...seen, again: true };
      alarm.run();
    },
  );
export const lose = () =>
  step(
    losses < LOSSES &&
      lines.all.some((line: any) => line.ext.readyState === 1 && !line.closed),
    () => {
      losses = losses + 1;
      const line: any = lines.all.find(
        (one: any) => one.ext.readyState === 1 && !one.closed,
      );
      line.toCompanion = [];
      line.toOffice = [...line.toOffice, { close: 1006 }];
      line.ext.readyState = 3;
      line.ext.onclose?.({ code: 1006 });
    },
  );
export const crash = () =>
  step(crashes < MAX_CRASHES && running, () => {
    crashes = crashes + 1;
    if (stopped) {
      excused = true;
      cutShort = cutShort || unpairAsked;
    }
    if (unpairAsked && read(FILES.config) !== undefined && onDisk().length > 0)
      allowed = { ...allowed, always: true };
    exits(1);
  });
export const driverStops = () =>
  step(driverWaits.length > 0, () => {
    const [done, ...rest] = driverWaits;
    driverWaits = rest;
    done();
  });
export const watchdog = () =>
  step(restartDue && !running, () => {
    seen = { ...seen, restarted: true };
    startNow(null);
  });
export const memberStarts = () =>
  step(
    starts < MEMBER_STARTS &&
      !running &&
      !restartDue &&
      (read(FILES.config) !== undefined || codes.length > 0),
    () => {
      starts = starts + 1;
      stopped = false;
      excused = false;
      const code = codes[0] ?? null;
      codes = codes.slice(1);
      startNow(code);
    },
  );
export const newKey = () =>
  step(pairs < PAIRS && codes.length === 0, () => {
    pairs = pairs + 1;
    codes = [store.pair("max").code];
  });
export const revokeInOffice = () =>
  step(REVOKES && store.computers("max").length > 0, () => {
    const [one] = store.computers("max");
    const config = read(FILES.config);
    if (config !== undefined && credentialHash(config.credential) === one.hash)
      revoked = [...revoked, config.credential];
    store.revokeComputer("max", one.id);
    service.disconnect("max", one.hash);
  });

// An unpair has ended when the process that the member asked is gone.
const unpairOver = () => asked === 0 || asked !== pid || !running;
export const grantedOnly = (): boolean => !faults.grant;
export const stopWins = (): boolean =>
  !faults.admit &&
  !faults.start &&
  (asked === 0 ||
    !unpairOver() ||
    excused ||
    cutShort ||
    !unpairAsked ||
    read(FILES.config) === undefined ||
    told ||
    !paired(read(FILES.config).credential));
export const alwaysEndsAtUnpair = (): boolean =>
  read(FILES.config) !== undefined ||
  !unpairOver() ||
  onDisk().every((key) => key === KEY && allowed.always);
export const pairingRules = (): boolean => !faults.pair;
// An answer from the office closes only the prompt of its own card, and only while that card is open.
export const cardRules = (): boolean => !faults.card && !faults.late;
