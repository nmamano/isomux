// The office page's step for the server administrator key (task 82efc8d6).
//
// The browser makes the key pair. Only the public line goes to the server; the
// private key stays on the customer's machine. The office keeps the first key
// that is saved, so the page must never leave a customer with a key file that
// it knows does not work and say nothing: a second tab, a lost answer.
//
// happy-dom is registered in this file's body and removed when it ends: the
// rest of the suite shares this process and needs Bun's own globals. Every
// module that touches the DOM is loaded after registration.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ServerKeyView } from "../../customer-key-state";

GlobalRegistrator.register({ url: "https://storefront.example.com/office/x" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom has no secure-context flag; the browser makes a key only in one.
Object.defineProperty(window, "isSecureContext", {
  value: true,
  configurable: true,
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ServerKeyCard } = await import("./server-key-card");

const realFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = realFetch;
  await GlobalRegistrator.unregister();
  // Bun has none; a leftover becomes the baseline of the next DOM harness file.
  delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
});

interface Post {
  url: string;
  method: string;
  headers: [string, string][];
  raw: string;
  body: Record<string, unknown>;
}
type Answer = () => Response | Promise<Response>;
const saved: Answer = () => Response.json({ ok: true });
const refused =
  (code: string): Answer =>
  () =>
    Response.json({ ok: false, code, reason: "Refused." }, { status: 409 });
const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

let posts: Post[] = [];
let answer: Answer = saved;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof init?.body === "string" ? init.body : "";
  posts.push({
    url: input instanceof Request ? input.url : input.toString(),
    method: init?.method ?? "GET",
    headers: [...new Headers(init?.headers).entries()],
    raw,
    body: JSON.parse(raw) as Record<string, unknown>,
  });
  return answer();
}) as typeof fetch;

let container: HTMLElement;
let root: ReturnType<typeof createRoot> | null = null;
let onSaved = 0;
let officeName = "acme";

async function closePage(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
}

afterEach(async () => {
  await closePage();
  posts = [];
  onSaved = 0;
  officeName = "acme";
  answer = saved;
});

const DEADLINE = Date.UTC(2027, 0, 11);
const NEEDED: ServerKeyView = { state: "needed", deadline: DEADLINE };
const INSTALLING: ServerKeyView = { state: "installing", deadline: null };
const INSTALLED: ServerKeyView = { state: "installed", deadline: null };

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** What the office page does on each poll: the same card, a new state. */
async function show(serverKey: ServerKeyView): Promise<void> {
  if (!root) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(
      createElement(ServerKeyCard, {
        language: "en",
        instanceId: "inst-1",
        officeName,
        serverKey,
        onSaved: () => {
          onSaved++;
        },
      }),
    );
  });
  await settle();
}

const byId = (testId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const tag = (testId: string) => byId(testId)?.tagName ?? null;
const button = (selector: string) =>
  container.querySelector(selector) as HTMLButtonElement;
// Not data-state: globals.css draws every element with that one as a chip.
const cardState = () =>
  byId("server-key")?.getAttribute("data-key-state") ?? null;

async function showWithKey(): Promise<void> {
  await show(NEEDED);
  for (let i = 0; i < 100 && button(".key-reveal").disabled; i++)
    await settle();
  // The enabling condition: a key exists, so the key buttons are live.
  expect(button(".key-reveal").disabled).toBe(false);
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
  await settle();
}

/** The field with the private key; null while the key is hidden. */
const privateKeyBox = () =>
  container.querySelector<HTMLTextAreaElement>(
    '[data-testid="server-administrator-private-key"]',
  );

async function reveal(): Promise<string> {
  await click(button(".key-reveal"));
  const field = privateKeyBox();
  if (!field) throw new Error("the private key is not shown");
  return field.value;
}

const saveButton = () => byId("server-key-save") as HTMLButtonElement;

const confirmBox = () =>
  container.querySelector(".key-confirm input") as HTMLInputElement;

/** Needs a key that the customer has downloaded, copied or shown. */
async function confirmAndSave(): Promise<void> {
  if (!confirmBox().checked) await click(confirmBox());
  await click(saveButton());
}

/** The base64 body lines of an OpenSSH private key, at full width. */
function bodyLines(privateKey: string): string[] {
  return privateKey
    .split("\n")
    .filter((line) => line.length === 70 && !line.startsWith("-----"));
}

describe("the private key", () => {
  test("is shown only on request, below its buttons, and can be hidden again", async () => {
    await showWithKey();
    const showLabel = button(".key-reveal").textContent;
    expect(privateKeyBox()?.tagName ?? null).toBeNull();

    const shown = await reveal();
    expect(shown).toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(bodyLines(shown).length).toBeGreaterThan(0);
    expect(button(".key-reveal").textContent).not.toBe(showLabel);
    for (const name of [".key-download", ".key-copy", ".key-reveal"]) {
      const position = button(name).compareDocumentPosition(privateKeyBox()!);
      expect([name, position & Node.DOCUMENT_POSITION_FOLLOWING]).toEqual([
        name,
        Node.DOCUMENT_POSITION_FOLLOWING,
      ]);
    }

    await click(button(".key-reveal"));
    expect(privateKeyBox()?.tagName ?? null).toBeNull();
    expect(button(".key-reveal").textContent).toBe(showLabel);
  });

  test("copy takes the whole hidden key and says so, and a refused copy shows an error instead", async () => {
    const copied: string[] = [];
    let refuse = false;
    const write = spyOn(navigator.clipboard, "writeText").mockImplementation(
      async (text: string) => {
        if (refuse) throw new Error("denied");
        copied.push(text);
      },
    );
    try {
      await showWithKey();
      const copyLabel = button(".key-copy").textContent;
      const status = () => container.querySelector(".copy-status")?.textContent;
      expect(status()).toBe("");

      await click(button(".key-copy"));
      expect(button(".key-copy").textContent).not.toBe(copyLabel);
      expect(status()).not.toBe("");
      expect(privateKeyBox()?.tagName ?? null).toBeNull();
      expect(tag("server-key-error")).toBeNull();

      refuse = true;
      await click(button(".key-copy"));
      expect(button(".key-copy").textContent).toBe(copyLabel);
      expect(status()).toBe("");
      expect(tag("server-key-error")).not.toBeNull();

      // The field is the way out of a refused copy, so it holds the same text.
      expect(copied).toEqual([await reveal()]);
    } finally {
      write.mockRestore();
    }
  });

  test("download hands it to a file and leaves nothing behind", async () => {
    const url = "blob:https://storefront.example.com/key";
    const created = spyOn(URL, "createObjectURL").mockImplementation(() => url);
    const revoked = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      await showWithKey();
      const privateKey = await reveal();
      await click(button(".key-download"));
      expect(created.mock.calls.length).toBe(1);
      expect(await (created.mock.calls[0][0] as Blob).text()).toBe(privateKey);
      expect(document.querySelector("a[download]")?.tagName ?? null).toBeNull();
      expect(revoked.mock.calls).toEqual([[url]]);
    } finally {
      created.mockRestore();
      revoked.mockRestore();
    }
  });

  // A customer with two offices must tell the two files apart.
  test("the file name starts with the office's name", async () => {
    const names: string[] = [];
    const stubs = [
      spyOn(URL, "createObjectURL").mockImplementation(
        () => "blob:https://storefront.example.com/key",
      ),
      spyOn(URL, "revokeObjectURL").mockImplementation(() => {}),
      spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        names.push(this.download);
      }),
    ];
    try {
      for (const name of ["acme", "north-2"]) {
        officeName = name;
        await showWithKey();
        await click(button(".key-download"));
        await closePage();
      }
    } finally {
      for (const stub of stubs) stub.mockRestore();
    }
    expect(names.length).toBe(2);
    expect(names[0]).toMatch(/^acme-[a-z-]+$/);
    expect(names[1]).toMatch(/^north-2-[a-z-]+$/);
  });

  test("the save waits for the customer's confirmation, and sends the public line and no part of the private key", async () => {
    await showWithKey();
    // Revealed is the worst case: the page then holds the private key in a field.
    const privateKey = await reveal();
    const lines = bodyLines(privateKey);
    expect(lines.length).toBeGreaterThan(0);
    expect(saveButton().disabled).toBe(true);
    await confirmAndSave();

    expect(posts.length).toBe(1);
    const [post] = posts;
    expect([post.method, post.url]).toEqual(["POST", "/api/server-key"]);
    expect(Object.keys(post.body).sort()).toEqual(["instanceId", "publicKey"]);
    expect(post.body.instanceId).toBe("inst-1");
    const publicLine = post.body.publicKey as string;
    expect(publicLine).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]+=*$/);
    // An Ed25519 public blob: the type string and the 32-byte key, each with a
    // 4-byte length.
    expect(atob(publicLine.slice("ssh-ed25519 ".length)).length).toBe(
      4 + "ssh-ed25519".length + 4 + 32,
    );
    for (const value of [post.url, post.raw, ...post.headers.flat()]) {
      expect(value).not.toContain("PRIVATE KEY");
      for (const line of lines) expect(value).not.toContain(line);
    }
    expect(onSaved).toBe(1);
    expect(tag("server-key-error")).toBeNull();
  });
});

// Each visit makes a new key, so a file from an earlier visit does not work.
// The customer can say "I saved it" only after they took this visit's key.
describe("the confirmation waits until the customer takes this visit's key", () => {
  let refuseCopy = false;
  let stubs: { mockRestore: () => void }[] = [];
  beforeEach(() => {
    refuseCopy = false;
    stubs = [
      spyOn(navigator.clipboard, "writeText").mockImplementation(async () => {
        if (refuseCopy) throw new Error("denied");
      }),
      spyOn(URL, "createObjectURL").mockImplementation(
        () => "blob:https://storefront.example.com/key",
      ),
      spyOn(URL, "revokeObjectURL").mockImplementation(() => {}),
    ];
  });
  afterEach(() => {
    for (const stub of stubs) stub.mockRestore();
  });

  const gate = () => ({
    canConfirm: !confirmBox().disabled,
    confirmed: confirmBox().checked,
    canSave: !saveButton().disabled,
  });
  const CLOSED = { canConfirm: false, confirmed: false, canSave: false };
  const OPEN = { canConfirm: true, confirmed: false, canSave: false };
  const CONFIRMED = { canConfirm: true, confirmed: true, canSave: true };

  // A second click on Show hides the key again.
  test.each([".key-download", ".key-copy", ".key-reveal"])(
    "%s opens it for this visit only, and a second click changes nothing",
    async (name) => {
      await showWithKey();
      expect(gate()).toEqual(CLOSED);
      await click(button(name));
      expect(gate()).toEqual(OPEN);
      await click(confirmBox());
      expect(gate()).toEqual(CONFIRMED);
      await click(button(name));
      expect(gate()).toEqual(CONFIRMED);

      await click(confirmBox());
      expect(gate()).toEqual(OPEN);
      await click(confirmBox());
      expect(gate()).toEqual(CONFIRMED);

      await closePage();
      await showWithKey();
      expect(gate()).toEqual(CLOSED);
    },
  );

  test("a refused copy leaves it closed, and showing the key then opens it", async () => {
    await showWithKey();
    refuseCopy = true;
    await click(button(".key-copy"));
    expect(tag("server-key-error")).not.toBeNull();
    expect(gate()).toEqual(CLOSED);
    await reveal();
    expect(gate()).toEqual(OPEN);
  });
});

describe("one pair per page", () => {
  test.each([
    ["a request that never arrives", lost],
    ["a server failure", () => new Response("", { status: 500 })],
  ])(
    "after %s the page says so, keeps its pair through the polls, and sends the same key again",
    async (_name, failure) => {
      await showWithKey();
      const first = await reveal();
      answer = failure;
      await confirmAndSave();
      expect(tag("server-key-error")).not.toBeNull();
      expect(onSaved).toBe(0);
      await show({ ...NEEDED });
      expect(privateKeyBox()?.value).toBe(first);

      answer = saved;
      await confirmAndSave();
      expect(onSaved).toBe(1);
      expect(posts.length).toBe(2);
      expect(posts[1].body).toEqual(posts[0].body);
    },
  );
});

// Two tabs make two pairs, and the first saved one counts. A tab that knows
// its own pair lost says so; a tab that never made one has nothing to warn of.
describe("a key saved on another page", () => {
  /** The warning is all the card says: "your key is saved" beside it would
   * read as this page's key. */
  const warnsOnly = () => {
    expect(tag("server-key-foreign")).not.toBeNull();
    expect(container.querySelectorAll("p").length).toBe(1);
  };

  test("a refused save says that this page's file does not work", async () => {
    await showWithKey();
    await reveal();
    answer = refused("key_already_saved");
    await confirmAndSave();
    expect(posts.length).toBe(1);
    warnsOnly();
  });

  test.each([INSTALLING, INSTALLED])(
    "a poll that finds it $state says so too, with no click",
    async (next) => {
      await showWithKey();
      expect(tag("server-key-foreign")).toBeNull();
      await show(next);
      expect(cardState()).toBe(next.state);
      warnsOnly();
      expect(posts.length).toBe(0);
      // It stays while the page is open: the file is still on their disk.
      await show(INSTALLED);
      warnsOnly();
    },
  );

  test("the page that saved it, and a page opened later, say nothing of the kind", async () => {
    const quiet = async () => {
      for (const next of [INSTALLING, INSTALLED]) {
        await show(next);
        expect([cardState(), tag("server-key-foreign")]).toEqual([
          next.state,
          null,
        ]);
      }
    };
    await showWithKey();
    await reveal();
    await confirmAndSave();
    expect(onSaved).toBe(1);
    await quiet();
    await closePage();
    await quiet();
  });

  // The answer to the save was lost, so the page cannot know whose key is on
  // the office. It asks with the same key: the server answers ok for its own.
  test.each([
    ["ours", saved, false],
    ["another page's", refused("key_already_saved"), true],
  ])(
    "after a lost answer the page asks again whose key it is: %s",
    async (_name, second, foreign) => {
      await showWithKey();
      await reveal();
      answer = lost;
      await confirmAndSave();
      answer = second;
      await show(INSTALLING);
      for (let i = 0; i < 20 && posts.length < 2; i++) await settle();
      await settle();
      expect(posts.length).toBe(2);
      expect(posts[1].body).toEqual(posts[0].body);
      expect(tag("server-key-foreign") !== null).toBe(foreign);
      await show(INSTALLED);
      expect(posts.length).toBe(2);
      expect(tag("server-key-foreign") !== null).toBe(foreign);
    },
  );

  test("a poll that arrives before the answer to our own save is not another page's key", async () => {
    await showWithKey();
    await reveal();
    let release = (_response: Response): void => {};
    answer = () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      });
    await confirmAndSave();
    expect(posts.length).toBe(1);
    await show(INSTALLING);
    expect(tag("server-key-foreign")).toBeNull();
    // Whatever the page still asks, the server says that the key is ours.
    answer = saved;
    await act(async () => release(Response.json({ ok: true })));
    await settle();
    expect(tag("server-key-foreign")).toBeNull();
    expect(cardState()).toBe("installing");
  });
});

test("the pair survives a payment that fails and comes back, so a file downloaded before still works and can be confirmed", async () => {
  await showWithKey();
  const before = await reveal();
  await show({ state: "none", deadline: null });
  expect(cardState()).toBeNull();
  await show(NEEDED);
  expect(confirmBox().disabled).toBe(false);
  if (!privateKeyBox()) await reveal();
  expect(privateKeyBox()!.value === before).toBe(true);
});

test("after the window the card says so and offers nothing to save", async () => {
  await show({ state: "missed", deadline: null });
  expect(cardState()).toBe("missed");
  expect((byId("server-key")!.textContent ?? "").length).toBeGreaterThan(0);
  expect(tag("server-key-save")).toBeNull();
  expect(container.querySelector(".key-download")?.tagName ?? null).toBeNull();
});
