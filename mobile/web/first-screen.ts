// The app's first screen: the person names an office, sees which one it is,
// and opens it.

import type { MessageKey, ParamsFor } from "../../shared/i18n/translate.ts";
import { readOfficeAnswer } from "../../shared/office-answer.ts";
import {
  readOfficeAddress,
  type AddressRefusal,
  type OfficeAddress,
} from "./address.ts";
import type { Native } from "./native.ts";

export type Refusal = AddressRefusal | "notOffice" | "unreachable";

type Address = Extract<OfficeAddress, { ok: true }>;

export type Step =
  | { at: "type"; text: string; refusal: Refusal | null }
  | { at: "looking"; address: Address }
  // name: null when the office gives none.
  | { at: "found"; address: Address; name: string | null }
  | { at: "open"; address: Address; name: string | null };

// The office that was opened last, as {origin, name}, in storage. Written at
// Open, never with a path: a sign-in link is a credential.
export const OFFICE_KEY = "isomux-office";

// How to run an office on a computer of your own.
const GUIDE = "https://isomux.com/docs/hosting-private";

export interface FirstScreenOptions {
  native: Native;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  allowHttp: boolean;
  t: <K extends MobileKey>(key: K, ...params: ParamsFor<K>) => string;
}

// The build ships no other key (mobile/build.ts).
type MobileKey = Extract<MessageKey, `mobile.${string}`>;

// The part of a refusal that is not a word of the sentence. Each catalog has
// it as it stands here.
const REFUSAL_DATA: Partial<Record<Refusal, string>> = {
  invalid: "office.example.com",
  needsHttps: "https://",
};

// Draws the screen in `root`, which carries data-step (the step's name). The
// controls carry data-action: "look", "open", "change" (also while it looks),
// "guide". The field is the only input. The refusal carries data-refusal, and
// the found office data-name and data-origin.
export function mountFirstScreen(
  root: HTMLElement,
  { native, storage, allowHttp, t }: FirstScreenOptions,
): void {
  let step: Step;

  function show(next: Step): void {
    step = next;
    root.dataset.step = next.at;
    root.replaceChildren(...draw(next));
  }

  const type = (text = "", refusal: Refusal | null = null): Step => ({
    at: "type",
    text,
    refusal,
  });

  // The office's first page. A link's path is spent, or was never known.
  function atOrigin(address: Address): Address {
    return { ok: true, origin: address.origin, url: `${address.origin}/` };
  }

  function stored(): Step {
    try {
      const { origin, name } = JSON.parse(
        storage.getItem(OFFICE_KEY) ?? "",
      ) as { origin?: unknown; name?: unknown };
      const address =
        typeof origin === "string" && readOfficeAddress(origin, { allowHttp });
      if (address && address.ok)
        return {
          at: "found",
          address: atOrigin(address),
          name: typeof name === "string" ? name : null,
        };
    } catch {
      // Nothing stored, or nothing that this app wrote.
    }
    return type();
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

  async function open(address: Address, name: string | null): Promise<void> {
    storage.setItem(
      OFFICE_KEY,
      JSON.stringify({ origin: address.origin, name }),
    );
    show({ at: "open", address, name });
    const end = await native.openOffice(address).catch(() => "failed" as const);
    show(
      end === "failed"
        ? type(address.url, "unreachable")
        : { at: "found", address: atOrigin(address), name },
    );
  }

  function draw(now: Step): Node[] {
    switch (now.at) {
      case "type":
        return drawType(now.text, now.refusal);
      case "looking":
        return [
          drawOffice(null, now.address.origin),
          line(t("mobile.looking"), "status"),
          button("change", t("mobile.cancel"), () =>
            show(type(now.address.url)),
          ),
        ];
      case "found":
        return [
          drawOffice(now.name, now.address.origin),
          button(
            "open",
            t("mobile.open"),
            () => void open(now.address, now.name),
          ),
          button("change", t("mobile.otherOffice"), () => show(type())),
        ];
      case "open":
        return [
          drawOffice(now.name, now.address.origin),
          line(t("mobile.opening"), "status"),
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
    const help = element("div", { className: "help" });
    const guide = element("a", { href: GUIDE, textContent: t("mobile.guide") });
    guide.dataset.action = "guide";
    guide.addEventListener("click", (event) => {
      event.preventDefault();
      native.openOutside(GUIDE);
    });
    help.append(line(t("mobile.noOffice")), guide);
    return [form, help];
  }

  // The name comes from a server that anyone can run, so the whole address
  // always stands beside it.
  function drawOffice(name: string | null, origin: string): Node {
    const office = element("div", { className: "office" });
    if (name !== null) {
      const title = element("h1", { textContent: name });
      title.dataset.name = "";
      office.append(title);
    }
    const address = line(origin);
    address.dataset.origin = "";
    office.append(address);
    return office;
  }

  show(stored());
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]>,
): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), props);
}

function line(text: string, role?: "status" | "alert"): HTMLElement {
  const p = element("p", { textContent: text });
  if (role) p.setAttribute("role", role);
  return p;
}

// Puts the first `data` of the line in a span.data.
function markData(line: HTMLElement, data: string | undefined): void {
  const [before, ...after] = data ? line.textContent.split(data) : [];
  if (!data || after.length === 0) return;
  const span = element("span", { className: "data", textContent: data });
  line.replaceChildren(before, span, after.join(data));
}

function button(
  action: string,
  text: string,
  press: () => void,
): HTMLButtonElement {
  const made = element("button", { type: "button", textContent: text });
  made.dataset.action = action;
  made.addEventListener("click", press);
  return made;
}
