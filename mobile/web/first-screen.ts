// The app's first screen: the person names an office, sees which one it is,
// and opens it. The next start of the app opens that office by itself.

import { readOfficeAnswer } from "../../shared/office-answer.ts";
import { officeHref } from "../../shared/office-path.ts";
import {
  carriesLink,
  readOfficeAddress,
  type AddressRefusal,
  type OfficeAddress,
} from "./address.ts";
import { hasConsent, mountConsent } from "./consent.ts";
import type { Native, Tap } from "./native.ts";
import { button, element, line, type MobileT } from "./parts.ts";
import { mountReport } from "./report.ts";
import { canScan, mountScan } from "./scan.ts";

export type Refusal = AddressRefusal | "notOffice" | "unreachable";

// unreachable: the office did not open. notRemoved: its sign-in is still here.
export type OfficeProblem = "unreachable" | "notRemoved";

type Address = Extract<OfficeAddress, { ok: true }>;

interface StoredOffice {
  origin: string;
  name: string | null;
}

export type Step =
  | { at: "type"; text: string; refusal: Refusal | null }
  | { at: "looking"; address: Address }
  // The offices of this phone. asking: the origin of the one whose row asks if
  // it goes. problem: a line at the row of one of them.
  | {
      at: "offices";
      asking: string | null;
      problem: { origin: string; why: OfficeProblem } | null;
    }
  // name: null when the office gives none.
  | { at: "found"; address: Address; name: string | null }
  // Before the first office opens. typed: the person gave its address just now.
  | { at: "consent"; address: Address; name: string | null; typed: boolean }
  // mountReport and mountScan draw these, and set data-step themselves.
  | { at: "report" }
  // text: what the person had typed.
  | { at: "scan"; text: string }
  // The demo office, which is a page of the app.
  | { at: "demo" }
  | { at: "open"; address: Address; name: string | null };

// The offices of this phone, as [{origin, name}], the last opened one first.
// Written at Open, never with a path: a sign-in link is a credential.
export const OFFICES_KEY = "isomux-offices";

// How to run an office on a computer of your own.
const GUIDE = "https://isomux.com/docs/hosting-private";

export interface FirstScreenOptions {
  native: Native;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  allowHttp: boolean;
  t: MobileT;
}

type OfficesStep = Extract<Step, { at: "offices" }>;
type ConsentStep = Extract<Step, { at: "consent" }>;

// The part of a refusal that is not a word of the sentence. Each catalog has
// it as it stands here.
const REFUSAL_DATA: Partial<Record<Refusal, string>> = {
  invalid: "office.example.com",
  needsHttps: "https://",
};

// Draws the screen in `root`, which carries data-step (the step's name). The
// controls carry data-action: "look", "scan", "open", "change" (another address),
// "guide", "demo", "demo-close", "offices" (to the list), "add", "report", and in the row of an office
// "pick", "remove", "remove-yes" and "remove-no". The field is the only input. The
// refusal carries data-refusal, a row data-office and its line data-problem, and
// each office that shows data-name and data-origin. With an office from last
// time, the screen stays empty until the phone says why it starts.
export function mountFirstScreen(
  root: HTMLElement,
  { native, storage, allowHttp, t }: FirstScreenOptions,
): void {
  let step: Step | null = null;
  // The end of the office that the person left: the phone opens no other one
  // before it.
  let closing: Promise<void> | null = null;

  function show(next: Step): void {
    const leavesDemo = step?.at === "demo" && next.at !== "demo";
    step = next;
    drawStep(next);
    if (leavesDemo) native.forgetHistory();
  }

  function drawStep(next: Step): void {
    if (next.at === "consent") return drawConsent(next);
    if (next.at === "report") return drawReport();
    if (next.at === "scan") return drawScan(next.text);
    root.dataset.step = next.at;
    root.replaceChildren(...draw(next));
  }

  const type = (text = "", refusal: Refusal | null = null): Step => ({
    at: "type",
    text,
    refusal,
  });

  // What this app did not write hides only itself.
  function stored(): StoredOffice[] {
    let kept: unknown;
    try {
      kept = JSON.parse(storage.getItem(OFFICES_KEY) ?? "");
    } catch {
      return [];
    }
    const offices: StoredOffice[] = [];
    for (const entry of Array.isArray(kept) ? kept : []) {
      const { origin, name } = (entry ?? {}) as Record<string, unknown>;
      const address =
        typeof origin === "string" && readOfficeAddress(origin, { allowHttp });
      if (!address || !address.ok) continue;
      offices.push({
        origin: address.origin,
        name: typeof name === "string" ? name : null,
      });
    }
    return offices;
  }

  function store(offices: StoredOffice[]): void {
    storage.setItem(OFFICES_KEY, JSON.stringify(offices));
    native.keepOffices(offices);
  }

  const others = (origin: string) =>
    stored().filter((office) => office.origin !== origin);

  // The list, or the address field when there is none.
  function list(problem: OfficesStep["problem"] = null): Step {
    return stored().length === 0
      ? type()
      : { at: "offices", asking: null, problem };
  }

  async function look(text: string): Promise<void> {
    const address = readOfficeAddress(text, { allowHttp });
    if (!address.ok) return show(type(text, address.why));
    const looking: Step = { at: "looking", address };
    show(looking);
    const answer = await native.readCard(address.origin).catch(() => null);
    // The person went back, or looks for another office.
    if (step !== looking) return;
    if (!answer) return show(type(address.url, "unreachable"));
    const card = readOfficeAnswer(answer);
    if (!card) return show(type(address.url, "notOffice"));
    const name = typeof card === "string" ? null : card.name;
    show({ at: "found", address, name });
  }

  // typed: the person gave this address or link just now.
  function open(address: Address, name: string | null, typed: boolean): void {
    if (hasConsent(storage)) void openAgreed(address, name, typed);
    else show({ at: "consent", address, name, typed });
  }

  // Not open() again after the yes: a phone that keeps nothing would ask for ever.
  function drawConsent({ address, name, typed }: ConsentStep): void {
    mountConsent(root, {
      storage,
      openOutside: (url) => native.openOutside(url),
      t,
      agreed: () => void openAgreed(address, name, typed),
      declined: () => show(typed ? { at: "found", address, name } : list()),
    });
  }

  function drawReport(): void {
    mountReport(root, {
      request: (options) => native.request(options),
      openOutside: (url) => native.openOutside(url),
      close: () => show(list()),
      t,
    });
  }

  function drawScan(typed: string): void {
    mountScan(root, {
      found: (text) => void look(text),
      cancel: () => show(type(typed)),
      t,
    });
  }

  async function openAgreed(
    address: Address,
    name: string | null,
    typed: boolean,
  ): Promise<void> {
    const { origin } = address;
    store([{ origin, name }, ...others(origin)]);
    const opening: Step = { at: "open", address, name };
    show(opening);
    if (closing) {
      await closing;
      if (step !== opening) return;
    }
    const end = await native.openOffice(address).catch(() => "failed" as const);
    // The person left it.
    if (step !== opening) return;
    if (end === "closed") show(list());
    else if (typed) show(type(address.url, "unreachable"));
    else show(list({ origin, why: "unreachable" }));
  }

  function openStored({ origin, name }: StoredOffice, path = "/"): void {
    open({ ok: true, origin, url: officeHref(path, origin) }, name, false);
  }

  // False when there is nothing in it to open.
  function openTapped(tap: Tap): boolean {
    if ("link" in tap) {
      if (!carriesLink(tap.link)) return false;
      // As typed, also for an office of the list: anyone can send a link.
      void look(tap.link);
      return true;
    }
    const { origin } = new URL(tap.origin);
    const office = stored().find((one) => one.origin === origin);
    // It can be out of the list by now.
    if (office) openStored(office, tap.path);
    else show(list());
    return true;
  }

  // On the step "type" with no office yet: says where something shared goes.
  let lookForShare = () => {};

  const takeTap = () => native.takeTap().catch(() => null);

  async function tapped(): Promise<void> {
    // begin() asks by itself, and an open office takes the tap.
    if (!step || step.at === "open") return;
    const tap = await takeTap();
    if (!tap || !openTapped(tap)) lookForShare();
  }

  // Cookies know no port, so another office on the same host keeps them.
  const signsOut = (origin: string) =>
    others(origin).every(
      (office) => new URL(office.origin).hostname !== new URL(origin).hostname,
    );

  async function remove(origin: string): Promise<void> {
    const removing = step;
    const forgotten = await native
      .forget({ origin, signOut: signsOut(origin) })
      .then(
        () => true,
        () => false,
      );
    if (forgotten) store(others(origin));
    if (step !== removing) return;
    show(list(forgotten ? null : { origin, why: "notRemoved" }));
  }

  function draw(
    now: Exclude<
      Step,
      ConsentStep | { at: "report" } | { at: "scan"; text: string }
    >,
  ): Node[] {
    switch (now.at) {
      case "type":
        return drawType(now.text, now.refusal);
      case "demo":
        return [
          element("iframe", { src: "demo/index.html", title: "Isomux" }),
          button("demo-close", t("mobile.demo.close"), () => show(list())),
        ];
      case "looking":
        return [
          drawOffice(null, now.address.origin),
          line(t("mobile.looking"), "status"),
          button("change", t("mobile.cancel"), () =>
            show(type(now.address.url)),
          ),
        ];
      case "offices":
        return drawOffices(now);
      case "found":
        return [
          drawOffice(now.name, now.address.origin),
          button("open", t("mobile.open"), () =>
            open(now.address, now.name, true),
          ),
          button("change", t("mobile.otherOffice"), () => show(type())),
        ];
      case "open":
        return [
          drawOffice(now.name, now.address.origin),
          line(t("mobile.opening"), "status"),
          button("offices", t("mobile.offices"), () => {
            show(list());
            closing = native.closeOffice().catch(() => {});
          }),
        ];
    }
  }

  function drawType(text: string, refusal: Refusal | null): Node[] {
    const field = element("input", {
      type: "text",
      inputMode: "url",
      autocapitalize: "none",
      spellcheck: false,
      enterKeyHint: "go",
      placeholder: "office.example.com",
      value: text,
    });
    field.setAttribute("autocorrect", "off");
    field.autocomplete = "off";
    const label = element("label", {});
    label.append(line(t("mobile.addressLabel")), field);
    const form = element("form", { noValidate: true });
    form.append(label);
    if (refusal) {
      const why = line(t(`mobile.error.${refusal}`), "alert");
      markData(why, REFUSAL_DATA[refusal]);
      why.dataset.refusal = refusal;
      form.append(why);
    }
    const go = element("button", {
      type: "submit",
      textContent: t("mobile.continue"),
    });
    go.dataset.action = "look";
    form.append(go);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void look(field.value);
    });
    const scan = canScan()
      ? [
          button("scan", t("mobile.scan"), () =>
            show({ at: "scan", text: field.value }),
          ),
        ]
      : [];
    const help = element("div", { className: "help" });
    const guide = element("a", { href: GUIDE, textContent: t("mobile.guide") });
    guide.dataset.action = "guide";
    guide.addEventListener("click", (event) => {
      event.preventDefault();
      native.openOutside(GUIDE);
    });
    help.append(line(t("mobile.noOffice")), guide);
    if (stored().length === 0) {
      const shared = line(t("mobile.share.waits"), "status");
      shared.dataset.shared = "";
      shared.hidden = true;
      lookForShare = () =>
        void native.hasShare().then(
          (waits) => (shared.hidden = !waits),
          () => {},
        );
      lookForShare();
      return [
        shared,
        form,
        ...scan,
        button("demo", t("mobile.demo"), () => {
          // Back goes to the step before the demo.
          window.history.pushState(null, "");
          show({ at: "demo" });
        }),
        help,
      ];
    }
    return [
      form,
      ...scan,
      button("offices", t("mobile.offices"), () => show(list())),
      help,
    ];
  }

  function drawOffices({ asking, problem }: OfficesStep): Node[] {
    const rows = stored().map((office) => {
      const { origin } = office;
      const row = element("div", { className: "row" });
      row.dataset.office = origin;
      if (origin === asking) row.append(...drawRemoval(office));
      else {
        const pick = button("pick", "", () => openStored(office));
        pick.append(drawOffice(office.name, origin, "strong"));
        const remove = button("remove", t("mobile.remove"), () =>
          show({ at: "offices", asking: origin, problem: null }),
        );
        row.append(pick, remove);
      }
      if (origin === problem?.origin) {
        const why = line(t(`mobile.error.${problem.why}`), "alert");
        why.dataset.problem = problem.why;
        row.append(why);
      }
      return row;
    });
    return [
      ...rows,
      button("add", t("mobile.addOffice"), () => show(type())),
      button("report", t("mobile.report.title"), () => show({ at: "report" })),
    ];
  }

  function drawRemoval({ origin, name }: StoredOffice): Node[] {
    const parts = [
      drawOffice(name, origin, "strong"),
      line(t("mobile.removeAsk")),
    ];
    if (signsOut(origin)) {
      const consequence = line(t("mobile.removeSignsOut"));
      consequence.dataset.signsOut = "";
      parts.push(consequence);
    }
    const yes = button("remove-yes", t("mobile.remove"), () => {
      yes.disabled = no.disabled = true;
      void remove(origin);
    });
    const no = button("remove-no", t("mobile.cancel"), () => show(list()));
    return [...parts, yes, no];
  }

  // The name comes from a server that anyone can run, so the whole address
  // always stands beside it.
  function drawOffice(
    name: string | null,
    origin: string,
    tag: "h1" | "strong" = "h1",
  ): HTMLElement {
    const office = element("div", { className: "office" });
    if (name !== null) {
      const title = element(tag, { textContent: name });
      title.dataset.name = "";
      office.append(title);
    }
    const address = line(origin);
    address.dataset.origin = "";
    office.append(address);
    return office;
  }

  async function begin(): Promise<void> {
    // Before start(): a long press between the two would be lost.
    native.onLeave(() => {
      // Report opens from the list only. The person's text would go, and its
      // answer would come over the list.
      if (step?.at !== "report") show(list());
    });
    native.onTap(() => void tapped());
    window.addEventListener("popstate", () => {
      if (step?.at === "demo") show(list());
    });
    const started = native.start().catch(() => "stay" as const);
    const [last] = stored();
    native.keepOffices(stored());
    if (!last) {
      show(type());
      return tapped();
    }
    const start = await started;
    const tap = await takeTap();
    // The person left the office first.
    if (step) return;
    if (tap && openTapped(tap)) return;
    if (start === "open") openStored(last);
    else show(list());
  }

  void begin();
}

// Puts the first `data` of the line in a span.data.
function markData(line: HTMLElement, data: string | undefined): void {
  const [before, ...after] = data ? line.textContent.split(data) : [];
  if (!data || after.length === 0) return;
  const span = element("span", { className: "data", textContent: data });
  line.replaceChildren(before, span, after.join(data));
}
