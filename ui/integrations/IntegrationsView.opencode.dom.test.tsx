// OpenCode on the Model providers tab (task a1e5ea01): a section on a par with
// Claude and Codex. Rows that are always drawn (free models, paid models
// and the key, Google Gemini, NVIDIA, your own model server); the office's free limit; the key added,
// replaced or removed in place as the OPENCODE_API_KEY variable; an owner on
// another member's card does the same for that member.
//
// Seam: the Integrations page over the in-memory fake server.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { IntegrationsFake, EMPTY_CONNECTIONS } =
  await import("../test-support/integrations-fake.ts");
const { MEMBER, OWNER, card, click, open, pick, type } =
  await import("../test-support/integrations-page-fixture.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { t } = translatorFor("en");
afterAll(() => setApiShim(null));

type View = Awaited<ReturnType<typeof open>>;
type Which = "office" | "personal";

const KEY = "OPENCODE_API_KEY";
const ME = "/api/me/opencode";
const MODELS = "/api/backends/opencode/models";

let fake: InstanceType<typeof IntegrationsFake>;
function serve(viewer = { username: "Ricky", owner: true }) {
  fake = new IntegrationsFake(viewer, ["Ricky", "Stephen"]).install();
}
beforeEach(() => serve());

// The office's own variable, as the connections list and the env routes
// both see it.
function officeKey() {
  fake.scope("office").values = { [KEY]: "office-value" };
  fake.connections = {
    ...EMPTY_CONNECTIONS,
    variables: [{ scope: "office", name: KEY, note: null }],
  };
}

const section = (view: View, which: Which) =>
  card(view, which).querySelector<HTMLElement>(
    '[data-provider-block="opencode"]',
  )!;
type Row = "free" | "paid" | "google" | "nvidia" | "own-server";
const row = (root: Element, name: Row) =>
  root.querySelector<HTMLElement>(`[data-opencode-row="${name}"]`)!;
const held = (root: Element) => root.querySelectorAll("[data-reserved]");
const gets = () => fake.requests("GET", ME).length;
const listings = () => fake.requests("POST", MODELS).length;

const model = (
  id: string,
  label: string,
  isFree?: true,
  providerFromConfig?: boolean,
) => ({
  id,
  label,
  supportedEfforts: [],
  ...(isFree ? { isFree } : {}),
  ...(providerFromConfig !== undefined ? { providerFromConfig } : {}),
});
const MODELS_LISTED = [
  model("opencode/big-pickle", "Big Pickle", true),
  model("opencode/claude-sonnet", "Claude Sonnet"),
  model("opencode-go/kimi", "Kimi"),
  model("opencode/gpt-mini", "GPT Mini"),
  // A model server of the member's own, set up in OpenCode config, with no
  // cost block: not free, and not one of OpenCode's paid models either.
  model("ollama/llama3", "ollama - Llama 3", undefined, true),
  // Google's provider, from a Gemini key in the member's variables: its own
  // row, not your own server (task d0e4679b).
  model("google/gemini-fake", "google - Gemini Fake"),
  // NVIDIA's provider, from NVIDIA_API_KEY: free (no cost) but not OpenCode's
  // own free models, so its own row (task 8d8a0e4e).
  model("nvidia/vendor/nemotron-fake", "nvidia - Nemotron Fake", true),
];

describe("the rows", () => {
  it("draws the rows while the reads are out, and fills them in place", async () => {
    const releases = [
      fake.hold(ME),
      fake.hold(MODELS),
      fake.hold("/api/me/connections"),
    ];
    fake.openCode = { freeLimitAt: null, keySource: "office_variable" };
    fake.openCodeModels = MODELS_LISTED;
    officeKey();
    const view = await open();
    for (const which of ["office", "personal"] as const) {
      const root = section(view, which);
      for (const name of [
        "free",
        "paid",
        "google",
        "nvidia",
        "own-server",
      ] as const)
        expect({ which, name, drawn: row(root, name) !== null }).toEqual({
          which,
          name,
          drawn: true,
        });
      for (const name of ["free", "paid"] as const)
        expect({ which, name, held: held(row(root, name)).length > 0 }).toEqual(
          { which, name, held: true },
        );
      // Held space says nothing about the key.
      expect(row(root, "paid").hasAttribute("data-opencode-key")).toBe(false);
    }

    await act(async () => {
      for (const release of releases) release();
    });
    for (const which of ["office", "personal"] as const) {
      const root = section(view, which);
      for (const name of [
        "free",
        "paid",
        "google",
        "nvidia",
        "own-server",
      ] as const)
        expect(row(root, name)).not.toBeNull();
      expect({ which, held: held(root).length }).toEqual({ which, held: 0 });
      expect(row(root, "paid").getAttribute("data-opencode-key")).toBe("set");
    }
  });

  // Task da868bd9: a held line paints, dimmed, and says nothing the answer
  // has not said yet: a bar stands in for its text. The header holds a pill.
  it("paints its held lines and header pill with bars, not text, while the reads are out", async () => {
    const releases = [
      fake.hold(ME),
      fake.hold(MODELS),
      fake.hold("/api/me/connections"),
    ];
    const view = await open();
    // Per held block: painted, with a bar, and no text of its own.
    const looks = (root: Element) =>
      [...held(root)].map((node) => ({
        painted: (node as HTMLElement).style.visibility !== "hidden",
        bars: node.querySelectorAll("[data-placeholder]").length > 0,
        text: (node.textContent ?? "").trim(),
      }));
    const bare = { painted: true, bars: true, text: "" };
    for (const which of ["office", "personal"] as const) {
      const root = section(view, which);
      const rows = (
        ["free", "paid", "google", "nvidia", "own-server"] as const
      ).filter(
        // The Google, NVIDIA and own-server models show on the viewer's card
        // only.
        (name) =>
          which === "personal" ||
          (name !== "own-server" && name !== "google" && name !== "nvidia"),
      );
      for (const name of rows)
        expect({ which, name, held: looks(row(root, name)) }).toEqual({
          which,
          name,
          held: [bare],
        });
      // The header's pill is held too.
      expect({ which, pill: looks(root.querySelector("h5")!) }).toEqual({
        which,
        pill: [bare],
      });
    }
    await act(async () => {
      for (const release of releases) release();
    });
  });

  it("lists the viewer's free models, counts OpenCode's paid ones, and puts other providers under your own server", async () => {
    fake.openCode = { freeLimitAt: null, keySource: "member_variable" };
    fake.openCodeModels = MODELS_LISTED;
    const view = await open();
    // One listing, in the viewer's own environment; the office card lists
    // nothing (it would mix in the viewer's personal key).
    expect(fake.requests("POST", MODELS).map((call) => call.body)).toEqual([
      { cwd: "~" },
    ]);
    const mine = section(view, "personal");
    const free = row(mine, "free").textContent!;
    expect(free).toContain("Big Pickle");
    for (const label of ["Claude Sonnet", "Kimi", "GPT Mini", "Llama 3"])
      expect({ label, inFree: free.includes(label) }).toEqual({
        label,
        inFree: false,
      });
    const paid = row(mine, "paid");
    expect(paid.getAttribute("data-opencode-key")).toBe("set");
    expect(paid.getAttribute("data-opencode-key-source")).toBe(
      "member_variable",
    );
    // opencode/claude-sonnet, opencode-go/kimi, opencode/gpt-mini.
    expect(paid.getAttribute("data-opencode-paid-count")).toBe("3");
    expect(row(mine, "own-server").textContent).toContain("Llama 3");
    // Task d0e4679b: google models on the Google row, not your own server.
    expect(row(mine, "google").textContent).toContain("Gemini Fake");
    expect(row(mine, "own-server").textContent!.includes("Gemini Fake")).toBe(
      false,
    );
    expect(row(mine, "google").textContent!.includes("Llama 3")).toBe(false);
    // Task 8d8a0e4e: NVIDIA's free models on the NVIDIA row only, not among
    // OpenCode's free ones, and no other provider's models on it.
    expect(row(mine, "nvidia").textContent).toContain("Nemotron Fake");
    expect(
      (["free", "google", "own-server"] as const).map((name) => [
        name,
        row(mine, name).textContent!.includes("Nemotron Fake"),
      ]),
    ).toEqual([
      ["free", false],
      ["google", false],
      ["own-server", false],
    ]);
    expect(
      ["Big Pickle", "Gemini Fake", "Llama 3"].map((label) => [
        label,
        row(mine, "nvidia").textContent!.includes(label),
      ]),
    ).toEqual([
      ["Big Pickle", false],
      ["Gemini Fake", false],
      ["Llama 3", false],
    ]);
    // The office card lists no models, and has no listed line to show: an
    // empty one would say the office's agents get none.
    const office = section(view, "office");
    expect([
      row(office, "google").textContent!.includes("Gemini Fake"),
      row(office, "nvidia").textContent!.includes("Nemotron Fake"),
    ]).toEqual([false, false]);
    const none = t("integrations.providers.opencode.listedNone");
    expect(
      (["google", "nvidia"] as const).map((name) => [
        name,
        row(office, name).textContent!.includes(none),
      ]),
    ).toEqual([
      ["google", false],
      ["nvidia", false],
    ]);
  });

  // Task b496ff9b: the server puts "<provider> - " before a name for the model
  // picker; the rows here show the name alone. Only that prefix goes: a " - "
  // of the name's own stays.
  it("lists the models by name, without the provider the server puts before it", async () => {
    fake.openCode = { freeLimitAt: null, keySource: "member_variable" };
    fake.openCodeModels = [
      model("opencode/big-pickle", "Big - Pickle", true),
      model("google/gemini-fake", "google - Gemini Fake"),
      model("google/gemini-tts", "google - Gemini - Speech"),
      model("nvidia/vendor/nemotron-fake", "nvidia - Nemotron Fake", true),
      model("nvidia/vendor/nemotron-vl", "nvidia - Nemotron - Vision", true),
      // Two servers of the member's own, each with its own prefix.
      model("lmstudio/qwen", "lmstudio - Qwen", undefined, true),
      model("ollama/llama3", "ollama - Llama 3", undefined, true),
    ];
    const view = await open();
    const mine = section(view, "personal");
    // A line keeps its whole text in its title.
    const lines = (name: Row) =>
      [...row(mine, name).querySelectorAll("span[title]")].map((line) =>
        line.getAttribute("title"),
      );
    const listed = (models: string) =>
      t("integrations.providers.opencode.listed", { models });
    expect({
      free: lines("free"),
      google: lines("google"),
      nvidia: lines("nvidia"),
      own: lines("own-server"),
    }).toEqual({
      free: ["Big - Pickle"],
      google: [listed("Gemini Fake, Gemini - Speech")],
      nvidia: [listed("Nemotron Fake, Nemotron - Vision")],
      own: [listed("Qwen, Llama 3")],
    });
  });

  // Task ef863241: your own model server is a provider set up in OpenCode
  // config. A provider OpenCode found from an env key (OPENAI_API_KEY) is a
  // cloud provider, and a model whose origin the listing did not give is in
  // no row: an empty row is better than a wrong one.
  it("puts only providers set up in OpenCode config under your own server", async () => {
    fake.openCode = { freeLimitAt: null, keySource: "member_variable" };
    fake.openCodeModels = [
      model("ollama/llama3", "ollama - Llama 3", undefined, true),
      model("openai/gpt-five", "openai - GPT Five", undefined, false),
      model("anthropic/opus", "anthropic - Opus", undefined, false),
      model("lmstudio/qwen", "lmstudio - Qwen"),
      // House, Google and NVIDIA models keep their rows, whatever the origin
      // says.
      model("opencode/big-pickle", "Big Pickle", true, true),
      model("google/gemini-fake", "google - Gemini Fake", undefined, true),
      model(
        "nvidia/vendor/nemotron-fake",
        "nvidia - Nemotron Fake",
        true,
        true,
      ),
    ];
    const view = await open();
    const own = row(section(view, "personal"), "own-server").textContent!;
    expect(
      [
        "Llama 3",
        "GPT Five",
        "Opus",
        "Qwen",
        "Big Pickle",
        "Gemini Fake",
        "Nemotron Fake",
      ].map((label) => [label, own.includes(label)]),
    ).toEqual([
      ["Llama 3", true],
      ["GPT Five", false],
      ["Opus", false],
      ["Qwen", false],
      ["Big Pickle", false],
      ["Gemini Fake", false],
      ["Nemotron Fake", false],
    ]);
  });

  it("gives no paid count without a key, even when the listing names paid models", async () => {
    fake.openCode = { freeLimitAt: null, keySource: null };
    fake.openCodeModels = MODELS_LISTED;
    const view = await open();
    const paid = row(section(view, "personal"), "paid");
    expect(paid.getAttribute("data-opencode-key")).toBe("none");
    expect(paid.hasAttribute("data-opencode-paid-count")).toBe(false);
    expect(row(section(view, "personal"), "free").textContent).toContain(
      "Big Pickle",
    );
  });

  // The route answers a failed listing with 200, no models and an error. That
  // is no answer about the models: no count of zero paid models.
  it("gives no paid count when the listing failed", async () => {
    fake.openCode = { freeLimitAt: null, keySource: "member_variable" };
    fake.openCodeModelsError = {
      error: "OpenCode did not start.",
      authError: true,
    };
    const view = await open();
    // The enabling reads answered: the key state is drawn.
    const paid = row(section(view, "personal"), "paid");
    expect(paid.getAttribute("data-opencode-key")).toBe("set");
    expect(fake.requests("POST", MODELS).length).toBeGreaterThan(0);
    expect(paid.hasAttribute("data-opencode-paid-count")).toBe(false);
    expect(held(section(view, "personal"))).toHaveLength(0);
  });

  it("links the Google row to its docs section on both cards", async () => {
    const view = await open();
    for (const which of ["office", "personal"] as const) {
      const link = row(section(view, which), "google").querySelector("a");
      expect({ which, href: link?.getAttribute("href") ?? null }).toEqual({
        which,
        href: "https://isomux.com/docs/llm-providers#google-models-in-opencode",
      });
    }
  });

  it("links the NVIDIA row to its docs section on both cards", async () => {
    const view = await open();
    for (const which of ["office", "personal"] as const) {
      const link = row(section(view, which), "nvidia").querySelector("a");
      expect({ which, href: link?.getAttribute("href") ?? null }).toEqual({
        which,
        href: "https://isomux.com/docs/llm-providers#nvidia-models-in-opencode",
      });
    }
  });

  it("links your own model server to its docs section on both cards", async () => {
    const view = await open();
    for (const which of ["office", "personal"] as const) {
      const link = row(section(view, which), "own-server").querySelector("a");
      expect({ which, href: link?.getAttribute("href") ?? null }).toEqual({
        which,
        href: "https://isomux.com/docs/llm-providers#opencode-on-your-own-model-server",
      });
    }
  });

  it("says when this host cannot run it", async () => {
    const view = await open({
      ...OWNER,
      unavailableEngines: { opencode: "needs_linux" },
    });
    expect(
      section(view, "office").querySelector("[data-opencode-unavailable]"),
    ).not.toBeNull();
  });
});

describe("the free limit", () => {
  const limit = (view: View, which: Which) =>
    row(section(view, which), "free").querySelector(
      "[data-opencode-free-limit]",
    );

  it("is on neither card when no agent met it lately", async () => {
    fake.openCode = { freeLimitAt: null, keySource: null };
    const view = await open();
    // The enabling read answered: the key state is drawn.
    expect(
      row(section(view, "personal"), "paid").getAttribute("data-opencode-key"),
    ).toBe("none");
    expect(limit(view, "office")).toBeNull();
    expect(limit(view, "personal")).toBeNull();
  });

  // With no key the way out is a key (or Claude or Codex); with one, a paid
  // model. Each card goes by its own key: the office's variable, the
  // viewer's agents' source.
  it("is on both cards, once each, and its advice follows each card's key", async () => {
    fake.openCode = {
      freeLimitAt: Date.now() - 10 * 60 * 1000,
      keySource: null,
    };
    officeKey();
    const view = await open();
    for (const which of ["office", "personal"] as const)
      expect({
        which,
        count: row(section(view, which), "free").querySelectorAll(
          "[data-opencode-free-limit]",
        ).length,
      }).toEqual({ which, count: 1 });
    expect(
      limit(view, "office")!.getAttribute("data-opencode-free-limit"),
    ).toBe("keyed");
    expect(
      limit(view, "personal")!.getAttribute("data-opencode-free-limit"),
    ).toBe("keyless");
  });

  it("tells a viewer whose agents use the office key to pick a paid model", async () => {
    fake.openCode = {
      freeLimitAt: Date.now() - 10 * 60 * 1000,
      keySource: "office_variable",
    };
    const view = await open();
    expect(
      limit(view, "personal")!.getAttribute("data-opencode-free-limit"),
    ).toBe("keyed");
  });
});

describe("the key, in place", () => {
  const edit = (root: Element) =>
    root.querySelector("[data-opencode-key-edit]");
  const remove = (root: Element) =>
    root.querySelector("[data-opencode-key-remove]");

  async function save(root: Element, value: string) {
    await click(edit(root));
    const panel = root.querySelector("[data-opencode-key-panel]")!;
    // A credential field, never a plain text box.
    const field = panel.querySelector("input[data-masked-credential]");
    expect(field).not.toBeNull();
    await type(field, value);
    await click(panel.querySelector("[data-panel-save]"));
  }

  it("adds the viewer's own key as their variable, with no note, and reads the state again", async () => {
    fake.openCode = { freeLimitAt: null, keySource: null };
    const view = await open();
    const mine = section(view, "personal");
    expect(row(mine, "paid").getAttribute("data-opencode-key")).toBe("none");
    // Nothing to remove yet.
    expect(remove(mine)).toBeNull();
    const [readsBefore, listingsBefore] = [gets(), listings()];
    fake.openCode = { freeLimitAt: null, keySource: "member_variable" };
    await save(mine, "sk-new-key");
    expect(
      fake.requests("PUT", /\/env\//).map(({ path, body }) => ({ path, body })),
    ).toEqual([
      { path: `/api/users/Ricky/env/${KEY}`, body: { value: "sk-new-key" } },
    ]);
    // A saved variable is announced, so the state and the models are read
    // again, and the row says so.
    expect(gets()).toBeGreaterThan(readsBefore);
    expect(listings()).toBeGreaterThan(listingsBefore);
    expect(mine.querySelector("[data-opencode-key-panel]")).toBeNull();
    expect(row(mine, "paid").getAttribute("data-opencode-key")).toBe("set");
  });

  it("removes the office key after a confirm, and an owner replaces it", async () => {
    officeKey();
    const view = await open();
    const office = section(view, "office");
    expect(row(office, "paid").getAttribute("data-opencode-key")).toBe("set");

    await save(office, "sk-office-next");
    expect(
      fake.requests("PUT", /\/env\//).map(({ path, body }) => ({ path, body })),
    ).toEqual([
      { path: `/api/office/env/${KEY}`, body: { value: "sk-office-next" } },
    ]);

    await click(remove(office));
    const confirm = office.querySelector("[data-opencode-remove-panel]")!;
    expect(confirm).not.toBeNull();
    expect(fake.requests("DELETE", /\/env\//)).toHaveLength(0);
    await click(confirm.querySelector("[data-panel-save]"));
    expect(fake.requests("DELETE", /\/env\//).map((call) => call.path)).toEqual(
      [`/api/office/env/${KEY}`],
    );
  });

  // A status read that fails says nothing about the key, but the row does
  // not stay held: the viewer can still add their own key. A failed re-read
  // after a good one does not keep the old key state either.
  it("keeps the key row usable when the status read fails", async () => {
    fake.openCode = { freeLimitAt: null, keySource: "member_variable" };
    fake.openCodeModels = MODELS_LISTED;
    const view = await open();
    const mine = section(view, "personal");
    // The enabling state: a good read drew the key state and the count.
    expect(row(mine, "paid").getAttribute("data-opencode-key")).toBe("set");
    expect(row(mine, "paid").hasAttribute("data-opencode-paid-count")).toBe(
      true,
    );

    fake.openCodeFails = true;
    await click(view.container.querySelector("[data-providers-refresh]"));
    expect(fake.requests("GET", ME).length).toBeGreaterThan(1);
    const paid = row(mine, "paid");
    expect(held(paid)).toHaveLength(0);
    expect(paid.hasAttribute("data-opencode-key")).toBe(false);
    expect(paid.hasAttribute("data-opencode-paid-count")).toBe(false);
    expect(paid.querySelector("[data-opencode-key-edit]")).not.toBeNull();
  });

  it("re-reads the state from the tab's Refresh", async () => {
    const view = await open();
    const before = gets();
    await click(view.container.querySelector("[data-providers-refresh]"));
    expect(gets()).toBeGreaterThan(before);
  });

  it("gives a member no usable key control on the office card, and one on their own", async () => {
    serve({ username: "Stephen", owner: false });
    officeKey();
    const view = await open(MEMBER);
    const office = section(view, "office");
    // The office card reached its key state.
    expect(row(office, "paid").getAttribute("data-opencode-key")).toBe("set");
    // They keep their place, disabled (task 3d517a07).
    const disabled = (el: Element | null) =>
      (el as HTMLButtonElement | null)?.disabled;
    expect(disabled(edit(office))).toBe(true);
    expect(disabled(remove(office))).toBe(true);
    expect(disabled(edit(section(view, "personal")))).toBe(false);
  });
});

describe("an owner on another member's card", () => {
  const theirs = (view: View) =>
    card(view, "personal").querySelector<HTMLElement>(
      '[data-member-provider="opencode"]',
    )!;
  // The head line of a provider's row. happy-dom lays nothing out, so the
  // rows compare by the sizes and gaps they set.
  const head = (view: View, provider: string) => {
    const mark = card(view, "personal").querySelector<HTMLElement>(
      `[data-provider-mark="${provider}"]`,
    )!;
    const name = mark.closest("h5");
    return {
      size: mark.style.width,
      name: name?.style.cssText,
      line: name?.parentElement?.style.cssText,
    };
  };
  // Whether each key button is disabled; undefined when it is not drawn.
  const locked = (view: View) =>
    (["edit", "remove"] as const).map(
      (which) =>
        theirs(view).querySelector<HTMLButtonElement>(
          `[data-opencode-key-${which}]`,
        )?.disabled,
    );

  it("reads the member's key from their names, not the owner's, and sets it for them", async () => {
    // The owner's own agents have a key; Stephen has none.
    fake.openCode = { freeLimitAt: null, keySource: "office_variable" };
    const view = await open();
    const listed = listings();
    await pick(view, "Stephen");
    const stephen = theirs(view);
    expect(stephen).not.toBeNull();
    expect(
      stephen
        .querySelector("[data-opencode-key]")!
        .getAttribute("data-opencode-key"),
    ).toBe("none");
    // The owner's environment says nothing about the member's models.
    expect(listings()).toBe(listed);
    // The three rows of the member look alike (Nil, sign-off of 92c30c31).
    expect(head(view, "codex").name).toBeTruthy();
    expect(head(view, "claude")).toEqual(head(view, "codex"));
    expect(head(view, "opencode")).toEqual(head(view, "codex"));

    await click(stephen.querySelector("[data-opencode-key-edit]"));
    // The buttons keep their place over the open panel.
    expect(locked(view)).toEqual([true, undefined]);
    const panel = stephen.querySelector("[data-opencode-key-panel]")!;
    await type(panel.querySelector("input[data-masked-credential]"), "sk-st");
    await click(panel.querySelector("[data-panel-save]"));
    expect(
      fake.requests("PUT", /\/env\//).map(({ path, body }) => ({ path, body })),
    ).toEqual([
      { path: `/api/users/Stephen/env/${KEY}`, body: { value: "sk-st" } },
    ]);
    expect(
      theirs(view)
        .querySelector("[data-opencode-key]")!
        .getAttribute("data-opencode-key"),
    ).toBe("set");

    expect(locked(view)).toEqual([false, false]);
    await click(theirs(view).querySelector("[data-opencode-key-remove]"));
    expect(locked(view)).toEqual([true, true]);
    await click(
      theirs(view).querySelector(
        "[data-opencode-remove-panel] [data-panel-save]",
      ),
    );
    expect(fake.requests("DELETE", /\/env\//).map((call) => call.path)).toEqual(
      [`/api/users/Stephen/env/${KEY}`],
    );
  });
});
