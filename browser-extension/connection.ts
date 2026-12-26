import { language, setRich, t } from "./i18n";
import type { ExtensionPlainKey } from "./i18n";
import {
  fields,
  type BrowserAccess,
  type ExtensionUIState,
} from "../shared/browser-extension-protocol";
import {
  pairedCode,
  readPairingDraft,
  savePairingDraft,
} from "./pairing-draft";
import { newerFiles } from "./disk-files";
import { officeAddress } from "./office-address";
import { ownMute } from "./own-mute";
document.documentElement.lang = language;
const element = (id: string) => document.getElementById(id)!;
const office = element("office") as HTMLInputElement;
const code = element("code") as HTMLInputElement;
const codeVisibility = element("code-visibility") as HTMLButtonElement;
function revealCode(reveal: boolean) {
  code.type = reveal ? "text" : "password";
  codeVisibility.textContent = t(reveal ? "browser.hide" : "browser.show");
  codeVisibility.setAttribute("aria-pressed", String(reveal));
}
revealCode(false);
codeVisibility.addEventListener("click", () =>
  revealCode(code.type === "password"),
);
// Fill the pairing form back in before the first render, which would
// otherwise put the paired office in an empty office field.
const draft = await readPairingDraft();
office.value = draft.office;
code.value = draft.code;
const saveDraft = () =>
  void savePairingDraft({ office: office.value, code: code.value });
for (const field of [office, code]) field.addEventListener("input", saveDraft);
// The message under the address field, until the member changes the address.
const officeError = element("office-error");
function markOffice(invalid: boolean) {
  officeError.textContent = invalid ? t("browser.officeInvalid") : "";
  officeError.hidden = !invalid;
  if (invalid) office.setAttribute("aria-invalid", "true");
  else office.removeAttribute("aria-invalid");
}
office.addEventListener("input", () => markOffice(false));
const [invocationTab] = await chrome.tabs.query({
  active: true,
  currentWindow: true,
});
const labels: Record<string, ExtensionPlainKey> = {
  "office-heading": "browser.officeSection",
  "office-label": "browser.office",
  "code-label": "browser.code",
  pair: "browser.pair",
  replace: "browser.replace",
  reconnect: "browser.reconnect",
  disconnect: "browser.disconnect",
  unpair: "browser.unpair",
  retained: "browser.retained",
  "offline-help": "browser.offlineHelp",
  "update-ready": "browser.updateReady",
  "update-steps": "browser.updateStepsPopup",
  "update-files-ready": "browser.filesReady",
  "update-reload": "browser.reload",
  "update-reload-note": "browser.reloadNote",
  "store-link": "browser.storeInstall",
  "agents-label": "browser.agents",
  "agents-mine": "browser.myAgents",
  "agents-members": "browser.pickedAgents",
  "agents-office": "browser.allAgents",
  "members-none": "browser.membersNone",
  "allow-label": "browser.useTab",
  "open-tabs-label": "browser.openTabs",
  "unmute-tab": "browser.unmuteTab",
  "share-label": "browser.shareSection",
  share: "browser.share",
};
for (const [id, key] of Object.entries(labels))
  element(id).textContent = t(key);
// The popup unmutes a tab this extension muted, paired or not.
const unmute = element("unmute-tab");
const mutedTab = ownMute(invocationTab?.mutedInfo)
  ? invocationTab?.id
  : undefined;
unmute.hidden = mutedTab === undefined;
unmute.addEventListener("click", () => {
  if (mutedTab === undefined) return;
  void chrome.tabs.update(mutedTab, { muted: false }).then(
    () => {
      unmute.hidden = true;
    },
    () => {},
  );
});
let state: ExtensionUIState & { generation?: string };
// The version of newer extension files on disk. The popup reads them itself,
// so its Reload also works while an older background runs.
let files: string | undefined;
async function readFiles() {
  files = await newerFiles();
  if (state) render(state);
}
element("update-reload").addEventListener("click", () => {
  void newerFiles().then((next) => {
    if (next) chrome.runtime.reload();
    else {
      files = undefined;
      if (state) render(state);
    }
  });
});
let busy = false,
  showPair = false;
// The office the popup shows (task 811ed3de). Unset until the first answer,
// which names the office that holds this tab, else the last one picked.
let picked: string | undefined;
// Whether Unpair is armed, and for which office.
const unpair = element("unpair") as HTMLButtonElement;
let armed = false;
let armedFor: string | undefined;
function disarm() {
  if (!armed) return;
  armed = false;
  delete unpair.dataset.confirmArmed;
  unpair.textContent = t("browser.unpair");
}
// The picker's Add an office: the pair form shows, empty.
let adding = false;
const ADD_OFFICE = "add";
const officePicker = element("office-picker") as HTMLSelectElement;
// The picker's rows shown, so a poll that changes nothing keeps the focus.
let officeRows = "";
const host = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};
const picker = element("agents") as HTMLSelectElement;
const membersBox = element("members");
const membersList = element("members-list");
const toggle = element("allow") as HTMLInputElement;
const openTabs = element("open-tabs") as HTMLInputElement;
const agentTabsList = element("agent-tabs-list");
// The member rows shown, so a poll that changes nothing keeps the focus.
let memberRows = "";
// The rows shown, so a poll that changes nothing keeps the buttons.
let agentTabRows = "";
async function command(action: string, extra: Record<string, unknown> = {}) {
  if (busy && !["state", "stop", "close"].includes(action)) return;
  if (action !== "state") busy = true;
  if (action !== "state") element("error").textContent = "";
  // Why the background refused, when it names a cause the member can fix.
  let reason: string | undefined;
  try {
    if (action === "offer") {
      const [active] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (active?.id !== invocationTab?.id) throw new Error();
    }
    const asked = picked;
    const result = (await chrome.runtime.sendMessage({
      action,
      generation: state?.generation,
      tabId: invocationTab?.id,
      windowId: invocationTab?.windowId,
      ...(picked ? { office: picked } : {}),
      ...extra,
    })) as typeof state & { error?: string; reason?: string };
    if (!result || result.error) {
      reason = result?.reason;
      throw new Error();
    }
    // A poll for the office shown before a pick changed it.
    if (action === "state" && asked !== picked) return;
    // A returned pair command is not pairing: the code stays in the form until
    // the office confirms it, so a refused or mistyped attempt can be fixed.
    if (action === "pair") {
      showPair = false;
      adding = false;
    }
    // Read the field only after the await: a code typed during it is newer.
    const paired = await pairedCode();
    if (code.value && code.value.trim() === paired) code.value = "";
    render(result);
    if (result.accessUnsaved)
      element("error").textContent = t("browser.accessUnsaved");
  } catch {
    element("error").textContent = t(
      reason === "unanswered" ? "browser.tabUnanswered" : "browser.failed",
    );
  } finally {
    // Unlock the controls the command locked.
    if (action !== "state") {
      busy = false;
      if (state) render(state);
    }
  }
}
function render(next: typeof state) {
  state = next;
  // The answer names the office it describes; an unpaired office falls back
  // to another.
  if (state.office) picked = state.office;
  renderOffices();
  const status = element("status");
  status.dataset.state = state.state;
  status.textContent = t(`browser.${state.state}`);
  // The picker names the office and its state; the line stays only for the
  // steps the picker shortens.
  status.hidden =
    adding ||
    (!officePicker.hidden && !["blocked", "unknown"].includes(state.state));
  element("member").textContent = state.member
    ? t("browser.owner", { name: state.member.name })
    : "";
  if (!office.value && !adding) office.value = state.office;
  const pairForm = element("pair-form");
  const pairHidden =
    !showPair && !["unpaired", "blocked", "unknown"].includes(state.state);
  if (pairForm.hidden !== pairHidden) revealCode(false);
  pairForm.hidden = pairHidden;
  element("replace").hidden = !element("pair-form").hidden;
  element("disconnect").hidden = ![
    "connected",
    "connecting",
    "offline",
  ].includes(state.state);
  element("reconnect").hidden = !["disabled", "offline"].includes(state.state);
  unpair.hidden = state.state !== "connected";
  // An armed Unpair ends when it hides or the popup shows another office.
  if (unpair.hidden || armedFor !== picked) disarm();
  element("offline-help").hidden =
    state.state === "connected" || state.state === "unpaired";
  // Chrome updates a store install by itself, so the member has nothing to do
  // and gets no notice.
  const store = state.store === true;
  element("update").hidden = store || (!state.update && !files);
  element("update-office").hidden = !!files;
  element("update-files").hidden = !files;
  // An unpacked install links the store listing. Before a ready, as in the
  // pairing view, state.storeUrl is only the built-in CHROME_WEB_STORE_URL.
  const listing = !store && state.storeUrl;
  element("store-install").hidden = !listing;
  if (listing) {
    (element("store-link") as HTMLAnchorElement).href = listing;
    element("store-steps").textContent = t(
      state.state === "connected"
        ? "browser.storeStepsPaired"
        : "browser.storeSteps",
    );
  }
  if (state.update && !files) {
    const link = element("update-download") as HTMLAnchorElement;
    link.href = `${state.office}/api/me/browser/extension.zip`;
    link.textContent = t("browser.download", { version: state.update.latest });
  }
  renderAccess();
  const current = state.assignments.find((a) => a.current);
  // A tab another office holds: Chrome lets one office use a tab.
  const holder = otherOffice();
  toggle.checked = !!current && current.phase !== "revoking";
  toggle.disabled = current
    ? current.phase === "revoking"
    : busy ||
      !!holder ||
      state.state !== "connected" ||
      !state.currentTab?.eligible;
  const tabState = element("tab-state");
  if (holder)
    setRich(tabState, "browser.otherOffice", { office: host(holder) });
  else if (
    current?.scope.kind === "opened" &&
    current.agent &&
    current.phase !== "offering" &&
    current.phase !== "revoking"
  )
    setRich(tabState, "browser.assigned", { name: current.agent.name });
  else
    tabState.textContent = current
      ? current.phase === "offering"
        ? t("browser.offering")
        : current.phase === "revoking"
          ? t("browser.revoking")
          : t("browser.tabShared")
      : state.state === "connected" && !state.currentTab?.eligible
        ? t("browser.tabIneligible")
        : "";
  renderAgentTabs();
  renderShare();
}
// The office that holds this tab, when it is not the shown office.
function otherOffice(): string | undefined {
  const holder = state.currentTab?.office;
  return holder && holder !== state.office ? holder : undefined;
}
// One row per paired office with its state, and Add an office. Hidden with
// no office paired: the pair form shows.
function renderOffices() {
  const offices = state.offices ?? [];
  officePicker.hidden = offices.length === 0;
  const signature = JSON.stringify(offices);
  if (signature !== officeRows) {
    officeRows = signature;
    const add = document.createElement("option");
    add.value = ADD_OFFICE;
    add.textContent = t("browser.addOffice");
    officePicker.replaceChildren(
      ...offices.map((o) => {
        const option = document.createElement("option");
        option.value = o.office;
        option.textContent = t("browser.officeOption", {
          office: host(o.office),
          // The status line under the picker gives the full step.
          state: t(
            o.state === "blocked"
              ? "browser.officeBlocked"
              : o.state === "unknown"
                ? "browser.officeUnknown"
                : `browser.${o.state}`,
          ),
        });
        return option;
      }),
      add,
    );
  }
  officePicker.value = adding ? ADD_OFFICE : (picked ?? "");
  officePicker.disabled = busy;
}
officePicker.addEventListener("change", () => {
  disarm();
  if (officePicker.value === ADD_OFFICE) {
    adding = true;
    showPair = true;
    office.value = "";
    code.value = "";
    markOffice(false);
    saveDraft();
    revealCode(false);
    render(state);
    return;
  }
  adding = false;
  showPair = false;
  picked = officePicker.value;
  void command("state");
});
// The member's access setting: one picker for both switches. On an office
// without shared access, a members pick works as My agents and is kept.
const storedAccess = (): BrowserAccess =>
  state.access ?? { agents: "mine", members: [], openTabs: false };
function shownAccess(): BrowserAccess {
  const access = storedAccess();
  if (access.agents === "office" && !state.officeScope)
    return { ...access, agents: "mine" };
  if (access.agents === "members" && !state.sharedAccess)
    return { ...access, agents: "mine" };
  return access;
}
function renderAccess() {
  const access = shownAccess();
  (element("agents-members") as HTMLOptionElement).hidden = !state.sharedAccess;
  (element("agents-office") as HTMLOptionElement).hidden = !state.officeScope;
  picker.value = access.agents;
  picker.disabled = busy || state.state !== "connected";
  membersBox.hidden = access.agents !== "members";
  const members = state.members ?? [];
  const signature = JSON.stringify([members, access.members]);
  if (signature !== memberRows) {
    memberRows = signature;
    membersList.replaceChildren(
      ...members.map((member) => {
        const row = document.createElement("li");
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = member.id;
        box.addEventListener("change", () =>
          sendAccess({
            members: box.checked
              ? [...storedAccess().members, member.id]
              : storedAccess().members.filter((id) => id !== member.id),
          }),
        );
        // A span, so a long name ends in an ellipsis in its column.
        const name = document.createElement("span");
        name.textContent = member.name;
        name.title = member.name;
        label.append(box, name);
        row.append(label);
        return row;
      }),
    );
  }
  element("members-none").hidden = members.length > 0;
  // At each render: a pick that was not saved leaves the rows as they are.
  for (const box of membersList.querySelectorAll("input")) {
    box.checked = access.members.includes(box.value);
    box.disabled = busy;
  }
}
// Sends the stored setting with change applied; the background keeps it. A
// value the office cannot take is only shown differently, never overwritten.
function sendAccess(change: Partial<BrowserAccess>) {
  const access = { ...storedAccess(), ...change };
  // A pick for a member the office no longer lists stays stored.
  access.members = [...new Set(access.members)];
  void command("access", { access });
}
// Open their own tabs and the tabs agents opened, on an office that takes
// them.
function renderAgentTabs() {
  const section = element("agent-tabs");
  openTabs.checked = shownAccess().openTabs;
  openTabs.disabled = busy;
  section.hidden =
    !(state.agentTabs || state.sharedAccess) || state.state !== "connected";
  if (section.hidden) return;
  const rows = state.assignments.filter((a) => a.scope.kind === "opened");
  const signature = JSON.stringify(
    rows.map((a) => [a.id, a.agent?.name, a.manager?.name]),
  );
  if (signature === agentTabRows) return;
  agentTabRows = signature;
  agentTabsList.replaceChildren(
    ...rows.map((a) => {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = a.manager
        ? t("browser.agentTabOf", {
            agent: a.agent?.name ?? "",
            member: a.manager.name,
          })
        : (a.agent?.name ?? "");
      const show = document.createElement("button");
      show.type = "button";
      show.textContent = t("browser.focus");
      show.addEventListener(
        "click",
        () => void command("focus", { assignment: a.id }),
      );
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = t("browser.closeTab");
      close.addEventListener(
        "click",
        () => void command("close", { assignment: a.id }),
      );
      row.append(name, show, close);
      return row;
    }),
  );
}
// Send this page to an agent: the agents the member reaches, by room. The last
// pick is kept per office in chrome.storage.local.
const sharePicker = element("share-agent") as HTMLSelectElement;
const shareButton = element("share") as HTMLButtonElement;
const shareStatus = element("share-status");
let saved: { office?: unknown; agentId?: unknown } | undefined;
try {
  saved = fields((await chrome.storage.local.get("shareAgent")).shareAgent);
} catch {}
let sharePick: { office: string; agentId: string } | undefined =
  typeof saved?.office === "string" && typeof saved.agentId === "string"
    ? { office: saved.office, agentId: saved.agentId }
    : undefined;
let shareRows = "";
let sharing = false;
// The last share's ending, shown until the next share.
type ShareNote =
  | { key: "browser.shareSent" | "browser.shareWaits"; name: string }
  | { key: "browser.shareUnanswered" | "browser.shareFailed" }
  | null;
let shareNote: ShareNote = null;
// An http(s) page; the office checks the rest of the URL.
const shareUrl = /^https?:\/\//i.test(invocationTab?.url ?? "")
  ? invocationTab?.url
  : undefined;
function renderShare() {
  const section = element("share-section");
  section.hidden = state.state !== "connected" || !state.share;
  if (section.hidden) return;
  const agents = state.shareAgents ?? [];
  const signature = JSON.stringify(agents);
  if (signature !== shareRows) {
    shareRows = signature;
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("browser.sharePick");
    const groups = new Map<string, HTMLOptGroupElement>();
    for (const agent of agents) {
      let group = groups.get(agent.room);
      if (!group) {
        group = document.createElement("optgroup");
        group.label = agent.room;
        groups.set(agent.room, group);
      }
      const option = document.createElement("option");
      option.value = agent.id;
      option.textContent = agent.name;
      group.append(option);
    }
    sharePicker.replaceChildren(placeholder, ...groups.values());
  }
  const picked =
    sharePick?.office === state.office &&
    agents.some((agent) => agent.id === sharePick!.agentId)
      ? sharePick.agentId
      : "";
  sharePicker.value = picked;
  shareButton.disabled = !picked || sharing || !shareUrl;
  if (!shareUrl) shareStatus.textContent = t("browser.shareIneligible");
  else if (!shareNote) shareStatus.textContent = "";
  else if ("name" in shareNote)
    setRich(shareStatus, shareNote.key, { name: shareNote.name });
  else setRich(shareStatus, shareNote.key);
}
sharePicker.addEventListener("change", () => {
  sharePick = { office: state.office, agentId: sharePicker.value };
  void Promise.resolve()
    .then(() => chrome.storage.local.set({ shareAgent: sharePick }))
    .catch(() => {});
  shareNote = null;
  render(state);
});
// The selected text of the popup's tab, main frame only; "" on a page that
// takes no script.
async function selectedText(): Promise<string> {
  if (invocationTab?.id === undefined) return "";
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: invocationTab.id },
      func: () => getSelection()?.toString() ?? "",
    });
    return typeof frame?.result === "string" ? frame.result : "";
  } catch {
    return "";
  }
}
shareButton.addEventListener("click", () => {
  const agent = state.shareAgents?.find((a) => a.id === sharePicker.value);
  if (sharing || !agent || !shareUrl) return;
  sharing = true;
  shareNote = null;
  render(state);
  void (async () => {
    let result: string | undefined;
    try {
      const selection = await selectedText();
      const answer = (await chrome.runtime.sendMessage({
        action: "share",
        generation: state.generation,
        tabId: invocationTab?.id,
        agentId: agent.id,
        url: shareUrl,
        title: invocationTab?.title ?? "",
        ...(selection ? { selection } : {}),
      })) as (typeof state & { error?: string }) | undefined;
      if (answer && !answer.error) {
        result = answer.shareResult;
        state = answer;
      }
    } catch {}
    sharing = false;
    shareNote =
      result === "sent"
        ? { key: "browser.shareSent", name: agent.name }
        : result === "unanswered"
          ? { key: "browser.shareUnanswered" }
          : result === "awaits_member_answer"
            ? { key: "browser.shareWaits", name: agent.name }
            : { key: "browser.shareFailed" };
    render(state);
  })();
});
element("replace").addEventListener("click", () => {
  revealCode(false);
  showPair = true;
  render(state);
});
element("pair-form").addEventListener("submit", (event) => {
  event.preventDefault();
  revealCode(false);
  const address = officeAddress(office.value);
  if (!address) {
    element("error").textContent = "";
    markOffice(true);
    office.focus();
    return;
  }
  // The member sees the address that was filled in.
  office.value = address;
  saveDraft();
  void command("pair", { office: address, code: code.value });
});
for (const action of ["disconnect", "reconnect"])
  element(action).addEventListener("click", () => void command(action));
// Pairing again needs a new code from the office, so Unpair asks first
// (AGENTS.md "UI rules"), as useConfirmStep does in the web app: the first
// click arms it for the office shown, the second sends it. A blur or Escape
// ends it.
unpair.addEventListener("click", () => {
  if (!armed) {
    armed = true;
    armedFor = picked;
    unpair.dataset.confirmArmed = "";
    unpair.textContent = t("browser.confirmUnpair");
    unpair.focus();
    return;
  }
  const office = armedFor;
  disarm();
  if (office === picked) void command("unpair");
});
unpair.addEventListener("blur", disarm);
unpair.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !armed) return;
  event.stopPropagation();
  disarm();
});
picker.addEventListener("change", () =>
  sendAccess({ agents: picker.value as BrowserAccess["agents"] }),
);
openTabs.addEventListener("change", () =>
  sendAccess({ openTabs: openTabs.checked }),
);
toggle.addEventListener("change", () => {
  if (otherOffice()) return;
  const current = state.assignments.find((a) => a.current);
  if (current) void command("stop", { assignment: current.id });
  else void command("offer", { tabId: state.currentTab?.id });
  toggle.disabled = true;
});
void command("state");
void readFiles();
const poll = setInterval(() => {
  void command("state");
  void readFiles();
}, 1000);
window.addEventListener("pagehide", () => {
  revealCode(false);
  clearInterval(poll);
});
