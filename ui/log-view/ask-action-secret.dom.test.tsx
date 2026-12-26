// A secret-delete ask's card (task 07fddc2a): whose secret it is and what
// uses it, from one read of the list the secret is in. The button waits for
// that read, so the member who confirms has seen it, and it asks again before
// it runs. Whatever the read did not say never shows as "nothing uses it".
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { NOW, memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
type SecretWire = import("../../shared/contract-shapes.ts").SecretWire;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

let posts: string[] = [];
let reads: string[] = [];
let read: (path: string) => unknown = () => undefined;
beforeEach(() => {
  posts = [];
  reads = [];
  read = () => ({ secrets: [] });
  setApiShim(async (method, path) => {
    if (method === "GET") {
      reads.push(path);
      return read(path);
    }
    posts.push(`${method} ${path}`);
    return undefined;
  });
});
afterAll(() => setApiShim(null));

const row = (over: Partial<SecretWire> = {}): SecretWire => ({
  name: "LINEAR_TOKEN",
  hosts: ["mcp.linear.example"],
  form: { kind: "authorization" },
  createdAt: NOW,
  valueSetAt: NOW,
  updatedAt: NOW,
  note: null,
  apps: [],
  usedBy: { mcpServers: [], roomIds: [] },
  ...over,
});
// The asks are for Morgan (u1), an office owner. Casey is u2.
const personal = (id: string, ownerUserId = "u1", name = "LINEAR_TOKEN") =>
  memberAsk(id, {
    kind: "secret-delete",
    name,
    scope: "personal",
    ownerUserId,
    secretCreatedAt: NOW,
  });
const office = (id: string, name = "LINEAR_TOKEN") =>
  memberAsk(id, {
    kind: "secret-delete",
    name,
    scope: "office",
    secretCreatedAt: NOW,
  });
const usedBy = (block: HTMLElement | null) =>
  block?.querySelector<HTMLElement>("[data-ask-secret-used-by]") ?? null;
const state = (block: HTMLElement | null) =>
  usedBy(block)?.dataset.askSecretUsedBy;

it("says whose the secret is: no line on the member's own, the member's name on another's, and an office one; each card reads the list of its own scope", async () => {
  read = () => ({ secrets: [row()] });
  const { view, block } = await mount([
    personal("sec00001"),
    personal("sec00002", "u2"),
    office("sec00003"),
  ]);
  const ids = ["sec00001", "sec00002", "sec00003"];
  await waitFor(() =>
    expect(ids.map((id) => state(block(id)))).toEqual([
      "known",
      "known",
      "known",
    ]),
  );
  const owner = (id: string) =>
    block(id)!.querySelector<HTMLElement>("[data-ask-secret-owner]");
  expect(ids.map((id) => owner(id)?.dataset.askSecretOwner)).toEqual([
    undefined,
    "member",
    "office",
  ]);
  expect(dataChips(owner("sec00002"))).toEqual(["Casey"]);
  for (const id of ids)
    expect(block(id)!.textContent).toContain("LINEAR_TOKEN");
  expect(reads.filter((path) => path.endsWith("/secrets")).toSorted()).toEqual([
    "/api/office/secrets",
    "/api/users/Casey/secrets",
    "/api/users/Morgan/secrets",
  ]);
  view.unmount();
});

it("waits for what uses the secret: the line is there from the first draw, and the button takes no click until the read is in; then the line names each app, MCP server and room", async () => {
  let arrive: (value: unknown) => void = () => {};
  read = () => new Promise((resolve) => (arrive = resolve));
  const { view, block, apply } = await mount([office("sec00001")]);
  expect(state(block("sec00001"))).toBe("loading");
  expect(apply("sec00001")!.disabled).toBe(true);
  await act(async () => {
    fireEvent.click(apply("sec00001")!);
  });
  expect(apply("sec00001")!.hasAttribute("data-ask-action-confirm")).toBe(
    false,
  );

  await act(async () => {
    arrive({
      secrets: [
        row({
          name: "OTHER_TOKEN",
          apps: ["not-this-one"],
        }),
        row({
          apps: ["habits"],
          usedBy: { mcpServers: ["linear"], roomIds: ["r2"] },
        }),
      ],
    });
  });
  await waitFor(() => expect(state(block("sec00001"))).toBe("known"));
  expect(apply("sec00001")!.disabled).toBe(false);
  // The room by its name (r2 is Garden).
  expect(dataChips(usedBy(block("sec00001")))).toEqual([
    "habits",
    "linear",
    "Garden",
  ]);
  view.unmount();
});

it("waits again when the agent's edit names the other scope: what the first list said is not shown for the new secret", async () => {
  read = (path) =>
    path === "/api/office/secrets"
      ? new Promise(() => {})
      : { secrets: [row({ apps: ["habits"] })] };
  const { view, block, apply } = await mount([personal("sec00001")]);
  await waitFor(() => expect(state(block("sec00001"))).toBe("known"));
  await act(async () => {
    seeded({ type: "ask_upserted", entry: office("sec00001") } as never);
  });
  expect(reads).toContain("/api/office/secrets");
  expect(state(block("sec00001"))).toBe("loading");
  expect(dataChips(usedBy(block("sec00001")))).toEqual([]);
  expect(apply("sec00001")!.disabled).toBe(true);
  view.unmount();
});

it("asks again before it runs: the first click arms the button and the second runs the ask", async () => {
  read = () => ({ secrets: [row()] });
  const { view, block, apply } = await mount([personal("sec00001")]);
  await waitFor(() => expect(state(block("sec00001"))).toBe("known"));
  await act(async () => {
    fireEvent.click(apply("sec00001")!);
  });
  expect(posts).toEqual([]);
  expect(apply("sec00001")!.hasAttribute("data-ask-action-confirm")).toBe(true);
  // The confirm sits under the name and the line of what uses it.
  expect(state(block("sec00001"))).toBe("known");
  expect(block("sec00001")!.textContent).toContain("LINEAR_TOKEN");
  await act(async () => {
    fireEvent.click(apply("sec00001")!);
  });
  expect(posts).toEqual(["POST /api/asks/sec00001/action"]);
  view.unmount();
});

const fails = () => {
  throw new ApiError(500, "secrets_unreadable", "No.");
};
it.each([
  ["the read fails", fails, []],
  ["the list has no such secret", () => ({ secrets: [] }), []],
  [
    "the list has another secret of the name",
    () => ({
      secrets: [row({ createdAt: NOW + 1, apps: ["not-this-one"] })],
    }),
    [],
  ],
  [
    "the office could not tell, and the apps are known",
    () => ({ secrets: [row({ usedBy: undefined, apps: ["habits"] })] }),
    ["habits"],
  ],
] as const)(
  "says that it does not know what uses the secret when %s, and the button works",
  async (_when, answer, chips) => {
    read = (path) =>
      path === "/api/users/Morgan/secrets"
        ? answer()
        : // The other card's secret, which nothing uses.
          { secrets: [row()] };
    const { view, block, apply } = await mount([
      personal("sec00001"),
      office("sec00002"),
    ]);
    await waitFor(() =>
      expect([state(block("sec00001")), state(block("sec00002"))]).toEqual([
        "unread",
        "known",
      ]),
    );
    expect(dataChips(usedBy(block("sec00001")))).toEqual([...chips]);
    const words = (id: string) => usedBy(block(id))!.textContent!.trim();
    expect(words("sec00001")).not.toBe("");
    expect(words("sec00002")).not.toBe("");
    expect(words("sec00001")).not.toBe(words("sec00002"));
    expect(apply("sec00001")!.disabled).toBe(false);
    view.unmount();
  },
);
