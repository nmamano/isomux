// The Integrations Voice tab (task 4481e64b): what the mic and read aloud use,
// saved per member on each change, and where OPENAI_API_KEY comes from. It
// names the source only, never a value.
import { beforeEach, afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import { savedMarkKind, savedMarkOf } from "../test-support/saved-mark.ts";

setUpDomTestFile();

const { fireEvent, render, act } = await import("@testing-library/react");
const { VoiceSection } = await import("./VoiceSection.tsx");
const { asMember, onLanguage, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { createElement } = await import("react");
const { DEFAULT_VOICE_NAME } = await import("../../shared/voice.ts");

type UserRecord = import("../../shared/types.ts").UserRecord;

let keySource: string | null = null;
let keyName: string | null = null;
let patches: unknown[] = [];
// When set, each PATCH waits for its own answer: settle it with null (saved)
// or an Error (failed).
let held: ((failure: Error | null) => void)[] | null = null;

beforeEach(() => {
  keySource = null;
  keyName = null;
  patches = [];
  held = null;
  setApiShim(async (method, path, body) => {
    if (method === "GET" && path === "/api/voice")
      return { keySource, keyName };
    if (method === "PATCH" && path === "/api/me/preferences") {
      patches.push(body);
      if (held) {
        const queue = held;
        const failure = await new Promise<Error | null>((resolve) =>
          queue.push(resolve),
        );
        if (failure) throw failure;
      }
      return undefined;
    }
    return {};
  });
});

afterAll(() => setApiShim(null));

function page(
  over: Partial<UserRecord> = {},
  state: Partial<import("../store.tsx").AppState> = {},
) {
  const self = { ...selfUserRecord(null), ...over };
  return onLanguage(null, createElement(VoiceSection), {
    users: new Map([[self.name.toLowerCase(), self]]),
    ...state,
  });
}

// The status read and a save answer from the shim's microtasks.
async function settle() {
  await act(async () => {});
}

const radio = (c: HTMLElement, name: string, value: string) => {
  const el = c.querySelector(
    `input[type="radio"][name="${name}"][value="${value}"]`,
  );
  if (!(el instanceof HTMLInputElement)) throw new Error(`no ${name}=${value}`);
  return el;
};

// The member's three states read differently: set, saved as a secret (the
// mic cannot use it), not set. Each says where to set the key.
it("words a usable key, a secret and no key differently, each with a Variables link", async () => {
  const textFor = async (source: string | null) => {
    keySource = source;
    keyName = source ? "OPENAI_VOICE_API_KEY" : null;
    const view = render(page());
    await settle();
    const line = view.container.querySelector("[data-key-source]")!;
    expect(
      line.querySelector('a[href="/integrations/variables"]'),
      String(source),
    ).not.toBeNull();
    const text = line.textContent;
    view.unmount();
    return text;
  };
  const usable = await textFor("member_variable");
  const secret = await textFor("member_secret");
  const none = await textFor(null);
  expect(new Set([usable, secret, none]).size).toBe(3);
});

// An env var name is a protocol value, so it is matched literally. With no
// key the tab points at the voice key only: OPENAI_API_KEY changes how Codex
// signs in.
it("names the variable it found, and only the voice key when none is set", async () => {
  const lineFor = async (source: string | null, name: string | null) => {
    keySource = source;
    keyName = name;
    const view = render(page());
    await settle();
    const text = view.container.querySelector("[data-key-source]")!.textContent;
    view.unmount();
    return text ?? "";
  };
  const voice = await lineFor("member_variable", "OPENAI_VOICE_API_KEY");
  expect(voice).toContain("OPENAI_VOICE_API_KEY");
  const fallback = await lineFor("office_variable", "OPENAI_API_KEY");
  expect(fallback).toContain("OPENAI_API_KEY");
  expect(fallback).not.toContain("OPENAI_VOICE_API_KEY");
  const none = await lineFor(null, null);
  expect(none).toContain("OPENAI_VOICE_API_KEY");
  expect(none).not.toContain("OPENAI_API_KEY");
});

it("shows the saved choices, Browser when none is saved", async () => {
  const fresh = render(page());
  await settle();
  expect(radio(fresh.container, "voiceInput", "browser").checked).toBe(true);
  expect(radio(fresh.container, "voiceOutput", "browser").checked).toBe(true);
  expect(fresh.container.querySelector('select[name="voiceName"]')).toBeNull();
  fresh.unmount();

  const picked = render(page({ voiceInput: "openai", voiceOutput: "openai" }));
  await settle();
  expect(radio(picked.container, "voiceInput", "openai").checked).toBe(true);
  expect(radio(picked.container, "voiceOutput", "openai").checked).toBe(true);
  const select = picked.container.querySelector('select[name="voiceName"]');
  expect(select instanceof HTMLSelectElement).toBe(true);
  expect((select as HTMLSelectElement).value).toBe(DEFAULT_VOICE_NAME);
  picked.unmount();
});

it("saves each change at once", async () => {
  const view = render(page({ voiceOutput: "openai", voiceName: "cedar" }));
  await settle();
  expect(
    (
      view.container.querySelector(
        'select[name="voiceName"]',
      ) as HTMLSelectElement
    ).value,
  ).toBe("cedar");

  fireEvent.click(radio(view.container, "voiceInput", "openai"));
  await settle();
  fireEvent.change(view.container.querySelector('select[name="voiceName"]')!, {
    target: { value: "ash" },
  });
  await settle();
  fireEvent.click(radio(view.container, "voiceOutput", "browser"));
  await settle();
  expect(patches).toEqual([
    { voiceInput: "openai" },
    { voiceName: "ash" },
    { voiceOutput: "browser" },
  ]);
  view.unmount();
});

// Task b2bfd028: each row saves at once and has its own mark.
it("marks the row that saved", async () => {
  const view = render(page());
  await settle();
  const mic = () => radio(view.container, "voiceInput", "openai");
  const readAloud = () => radio(view.container, "voiceOutput", "openai");
  expect([savedMarkKind(mic()), savedMarkKind(readAloud())]).toEqual([
    "idle",
    "idle",
  ]);
  fireEvent.click(mic());
  await settle();
  expect(patches).toEqual([{ voiceInput: "openai" }]);
  expect([savedMarkKind(mic()), savedMarkKind(readAloud())]).toEqual([
    "saved",
    "idle",
  ]);
  view.unmount();
});

it("shows a failure in the row that failed, and the choice goes back", async () => {
  held = [];
  const view = render(page());
  await settle();
  const mic = () => radio(view.container, "voiceInput", "browser");
  const readAloud = () => radio(view.container, "voiceOutput", "openai");
  fireEvent.click(readAloud());
  await settle();
  expect(held.length).toBe(1);
  await act(async () => held![0](new ApiError(500, "internal", "Disk full")));
  await settle();
  expect(readAloud().checked).toBe(false);
  expect(savedMarkKind(readAloud())).toBe("error");
  expect(savedMarkOf(readAloud()).textContent?.trim()).not.toBe("");
  expect(savedMarkKind(mic())).toBe("idle");
  // The failure shows once, in its row.
  expect(
    view.container.querySelectorAll('[data-saved-mark="error"]').length,
  ).toBe(1);
  view.unmount();
});

it("keeps a row's mark and choice on its latest write when an earlier write fails after it", async () => {
  held = [];
  const view = render(page({ voiceOutput: "openai", voiceName: "cedar" }));
  await settle();
  const select = () =>
    view.container.querySelector(
      'select[name="voiceName"]',
    ) as HTMLSelectElement;
  fireEvent.change(select(), { target: { value: "ash" } });
  await settle();
  fireEvent.change(select(), { target: { value: "coral" } });
  await settle();
  expect(patches).toEqual([{ voiceName: "ash" }, { voiceName: "coral" }]);
  expect(held.length).toBe(2);
  // The later write lands first, then the earlier one fails.
  await act(async () => held![1](null));
  await settle();
  expect(savedMarkKind(select())).toBe("saved");
  await act(async () => held![0](new ApiError(500, "internal", "Disk full")));
  await settle();
  expect(savedMarkKind(select())).toBe("saved");
  // Nor does the stale failure take back the newer choice.
  expect(select().value).toBe("coral");
  view.unmount();
});

it("keeps a newer failure in the row's mark when an earlier write lands after it", async () => {
  held = [];
  const view = render(page({ voiceOutput: "openai", voiceName: "cedar" }));
  await settle();
  const select = () =>
    view.container.querySelector(
      'select[name="voiceName"]',
    ) as HTMLSelectElement;
  fireEvent.change(select(), { target: { value: "ash" } });
  await settle();
  fireEvent.change(select(), { target: { value: "coral" } });
  await settle();
  expect(held.length).toBe(2);
  // The later write fails first, then the earlier one lands.
  await act(async () => held![1](new ApiError(500, "internal", "Disk full")));
  await settle();
  expect(savedMarkKind(select())).toBe("error");
  await act(async () => held![0](null));
  await settle();
  expect(savedMarkKind(select())).toBe("error");
  view.unmount();
});

// Nil at sign-off of task a1d3fa5f (task 93191798): a member whose pack lacks
// environment has no Variables tab, so the key line has no link to it; a pack
// without environment write cannot add the key, so the "no key" line sends
// the member to an owner. Each row: the line's text, and whether it links.
it("links to Variables with environment read, and sends a member without environment write to an owner", async () => {
  const lineFor = async (
    source: string | null,
    environment?: "read" | "write" | "none",
  ) => {
    keySource = source;
    keyName = source ? "OPENAI_VOICE_API_KEY" : null;
    const member = asMember(environment);
    const view = render(page(member.record, member.state));
    await settle();
    const line = view.container.querySelector("[data-key-source]")!;
    // The text without the link's own.
    const bare = line.cloneNode(true) as HTMLElement;
    for (const a of bare.querySelectorAll("a")) a.remove();
    const row = {
      environment: environment ?? "no pack",
      text: bare.textContent.trim(),
      link: line.querySelector('a[href="/integrations/variables"]') !== null,
    };
    view.unmount();
    return row;
  };

  // No key.
  const full = await lineFor(null);
  const writer = await lineFor(null, "write");
  const reader = await lineFor(null, "read");
  const without = await lineFor(null, "none");
  expect(full.link).toBe(true);
  expect(writer).toEqual({ ...full, environment: "write" });
  expect(reader.link).toBe(true);
  expect(reader.text).not.toBe(full.text);
  expect(reader.text).toContain("OPENAI_VOICE_API_KEY");
  expect(without).toEqual({ ...reader, environment: "none", link: false });

  // A key found: the line stays, only the link goes.
  const found = await lineFor("member_variable");
  expect(found.link).toBe(true);
  expect(await lineFor("member_variable", "read")).toEqual({
    ...found,
    environment: "read",
  });
  expect(await lineFor("member_variable", "none")).toEqual({
    ...found,
    environment: "none",
    link: false,
  });
});

// AGENTS.md "UI rules" (task ea76bd44): a value inside a sentence is Data -
// the variable's name and the member's name, on the member's own card and on
// another member's. Sorted, so a translation may move them.
it("shows the variable and the member named in the key and where lines as data", async () => {
  const dataIn = (el: Element) => dataChips(el).sort();
  const linesFor = async (
    source: string | null,
    options: { member?: boolean; environment?: "read" } = {},
  ) => {
    keySource = source;
    keyName = source ? "OPENAI_VOICE_API_KEY" : null;
    const target = options.member
      ? ({ kind: "member", username: "Stephen" } as const)
      : undefined;
    if (target)
      setApiShim(async (method, path) => {
        if (method === "GET" && path === "/api/users/Stephen/voice")
          return {
            voiceInput: "browser",
            voiceOutput: "browser",
            voiceName: DEFAULT_VOICE_NAME,
            keySource,
            keyName,
          };
        return {};
      });
    const member = options.environment
      ? asMember(options.environment)
      : { record: {}, state: {} };
    const self = { ...selfUserRecord(null), ...member.record };
    const view = render(
      onLanguage(null, createElement(VoiceSection, { target } as never), {
        users: new Map([[self.name.toLowerCase(), self]]),
        ...member.state,
      }),
    );
    await settle();
    const section = view.container.querySelector("[data-integrations-card]")!;
    const key = section.querySelector("[data-key-source]")!;
    // The card's other lines (the "where" line): its Data outside the key line.
    const rest = dataChips(section, { except: "[data-key-source]" }).sort();
    const row = { source: source ?? "none", key: dataIn(key), rest };
    view.unmount();
    return row;
  };
  const KEY = "OPENAI_VOICE_API_KEY";
  // The member's own card.
  for (const source of [
    "member_variable",
    "office_variable",
    "server",
    "member_secret",
    null,
  ])
    expect(await linesFor(source)).toEqual({
      source: source ?? "none",
      key: [KEY],
      rest: [],
    });
  // No key and no environment write: the line sends the member to an owner.
  expect(await linesFor(null, { environment: "read" })).toEqual({
    source: "none",
    key: [KEY],
    rest: [],
  });
  // Another member's card: their name too, in the key line and the where line.
  for (const source of ["member_variable", null])
    expect(await linesFor(source, { member: true })).toEqual({
      source: source ?? "none",
      key: [KEY, "Stephen"],
      rest: ["Stephen"],
    });
});
