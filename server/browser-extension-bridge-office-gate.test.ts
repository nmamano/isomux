// The extension bridge's office gate: an agent gets no page of an office, in
// the tab or its popups, and how the gate opens again.

import { describe, test, expect } from "bun:test";
import {
  BrowserExtensionBridge,
  browserCredentialHash,
} from "./browser-extension-bridge";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import {
  autoAttachBrowser,
  offer,
  peer,
} from "./test-support/browser-extension-bridge-fixture.ts";

// The office gate (task 2a3b5645). An agent may not reach an Isomux office page
// that the member did not offer. The bridge sees every relayed CDP event before
// Playwright and every page command before Chrome, so the gate lives here: a
// check at action boundaries would let an auto-waiting click land on an office
// that commits during the wait.
describe("office gate", () => {
  const OFFICE = "https://office.test";
  const SITE = "https://site.test";
  const credentials = ["gate-credential-a", "gate-credential-b"];
  type Gate = Awaited<ReturnType<typeof gateHarness>>;
  async function gateHarness(
    opts: {
      offerUrl?: string;
      offices?: () => string[];
      retainGrant?: boolean;
      mainFrame?: string | { error: string };
    } = {},
  ) {
    const extension = peer();
    const seed = opts.offices ?? (() => [OFFICE]);
    const bridge = new BrowserExtensionBridge({
      memberForCredentialHash: (hash) =>
        credentials.map(browserCredentialHash).includes(hash)
          ? "member"
          : undefined,
      mayUse: (member, agent) =>
        member === "member" && ["agent", "agent-2"].includes(agent),
      officeOrigins: seed,
    });
    const connection = bridge.connect(credentials[0], extension);
    const assignment = await offer(
      connection,
      extension.messages,
      "agent",
      "owned",
      opts.offerUrl ?? `${SITE}/start`,
    );
    const h = {
      bridge,
      connection,
      extension,
      assignment,
      client: peer(),
      agent: undefined as unknown as ReturnType<typeof connection.assign>,
      sessionId: "",
      ids: 100,
      mainFrame: opts.mainFrame ?? "owned",
      url: opts.offerUrl ?? `${SITE}/start`,
      // Ids of the gate's own commands that answer() answered.
      answered: new Set<unknown>(),
    };
    await attach(h, opts.retainGrant ?? false);
    return h;
  }
  // url is the page the tab shows now, as Chrome's frame tree reports it.
  async function attach(h: Gate, retainGrant: boolean, url = h.url) {
    h.client = peer();
    h.agent = h.connection.assign("agent", h.client, retainGrant);
    await autoAttachBrowser(
      h.connection,
      h.extension.messages,
      h.agent,
      h.mainFrame,
      1,
      url,
    );
    h.sessionId = fields(
      h.client.messages.find((m) => m.method === "Target.attachedToTarget")!
        .params,
    ).sessionId as string;
  }
  const event = (
    h: Gate,
    [method, params]: [string, Fields],
    sessionId?: string,
  ) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment: h.assignment,
      method,
      params,
      ...(sessionId ? { sessionId } : {}),
    });
  // CDP event shapes as Chrome sends them. The main frame id of a page target
  // is its target id.
  const request = (
    url: string,
    opts: { frameId?: string; type?: string; redirectedFrom?: string } = {},
  ): [string, Fields] => [
    "Network.requestWillBeSent",
    {
      requestId: "req",
      loaderId: "req",
      frameId: opts.frameId ?? "owned",
      type: opts.type ?? "Document",
      documentURL: url,
      request: { url, method: "GET", headers: {} },
      ...(opts.redirectedFrom
        ? {
            redirectResponse: {
              url: opts.redirectedFrom,
              status: 302,
              headers: { location: url },
            },
          }
        : {}),
    },
  ];
  const commit = (
    url: string,
    frameId = "owned",
    loaderId = "loader",
  ): [string, Fields] => [
    "Page.frameNavigated",
    {
      frame: {
        id: frameId,
        loaderId,
        url,
        securityOrigin: new URL(url).origin,
        mimeType: "text/html",
      },
      type: "Navigation",
    },
  ];
  const response = (
    url: string,
    headers: Record<string, string>,
    opts: { frameId?: string; type?: string } = {},
  ): [string, Fields] => [
    "Network.responseReceived",
    {
      requestId: "res",
      loaderId: "res",
      frameId: opts.frameId ?? "owned",
      type: opts.type ?? "Document",
      response: { url, status: 200, headers, mimeType: "text/html" },
    },
  ];
  const marked = { "X-Isomux-Office": "1" };
  // Sends one page command as Playwright would and answers it if it reaches
  // the extension.
  async function command(
    h: Gate,
    method: string,
    params: Fields = {},
    sessionId: string = h.sessionId,
    reply: Fields = {},
  ) {
    const id = ++h.ids;
    const before = h.extension.messages.length;
    const work = h.agent.receive({ id, method, params, sessionId });
    for (
      let i = 0;
      i < 50 &&
      h.extension.messages.length === before &&
      !h.client.messages.some((m) => m.id === id);
      i++
    )
      await Promise.resolve();
    const sent = h.extension.messages
      .slice(before)
      .find(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === method,
      );
    if (sent) {
      h.answered.add(sent.id);
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: sent.id,
        result: reply,
      });
    }
    await work;
    const answer = h.client.messages.find((m) => m.id === id);
    return { forwarded: !!sent, refused: !!answer?.error };
  }
  const passes = { forwarded: true, refused: false };
  const refused = { forwarded: false, refused: true };
  // The CDP session of each Page.stopLoading the gate sent: "tab" is the
  // offered tab itself. Not undefined: toEqual takes [undefined] for [].
  const stops = (h: Gate) =>
    h.extension.messages
      .filter(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === "Page.stopLoading",
      )
      .map((m) => fields(m.params).sessionId ?? "tab");
  // Every command class an action uses: reads, input, upload, capture, reload.
  const PAGE_COMMANDS: [string, Fields][] = [
    ["Runtime.evaluate", { expression: "document.title" }],
    ["Runtime.callFunctionOn", { functionDeclaration: "() => 1" }],
    ["DOM.getDocument", {}],
    ["Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }],
    ["Input.dispatchKeyEvent", { type: "keyDown", key: "Enter" }],
    ["Input.insertText", { text: "hello" }],
    ["DOM.setFileInputFiles", { files: [], backendNodeId: 1 }],
    ["Page.captureScreenshot", {}],
    ["Page.reload", {}],
  ];
  async function expectGated(h: Gate, sessionId = h.sessionId) {
    const start = h.connection.officeRefusals(h.assignment);
    for (const [method, params] of PAGE_COMMANDS)
      expect({
        method,
        ...(await command(h, method, params, sessionId)),
      }).toEqual({ method, ...refused });
    expect(h.connection.officeRefusals(h.assignment)).toBe(
      start + PAGE_COMMANDS.length,
    );
  }
  const read = (h: Gate, sessionId = h.sessionId) =>
    command(h, "Runtime.evaluate", { expression: "1" }, sessionId);

  // Task a42c729b: an event over the size cap is cut and then checked like
  // any event. The cut must not change the origin the gate reads.
  const oversized = (h: Gate, [method, params]: [string, Fields]) => {
    const message = {
      kind: "event",
      generation: h.connection.generation,
      assignment: h.assignment,
      method,
      params,
    };
    h.connection.receiveOversized(
      message,
      Buffer.byteLength(JSON.stringify(message)),
    );
  };
  const big = 9 * 1024 * 1024;

  test("an oversized event toward an office, cut to size, still closes the gate", async () => {
    const h = await gateHarness();
    try {
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      // A long query string: the cut keeps the origin.
      oversized(h, request(`${OFFICE}/settings?q=${"x".repeat(big)}`));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(h.connection.offered("agent")).toBe(h.assignment);
      expect(h.client.closed).toBe(false);
      await expectGated(h);
    } finally {
      h.connection.close();
    }
  });

  test("an oversized commit to an office whose URL a cut would move elsewhere still closes the gate", async () => {
    const h = await gateHarness();
    try {
      // Cut to its first 64 KiB, this URL loses the @ and names another
      // host. Its frame name brings the event over the cap.
      const url = `https://${"u".repeat(70 * 1024)}@office.test/`;
      expect(new URL(url).origin).toBe(OFFICE);
      const [method, params] = commit(url);
      fields(params.frame).name = "n".repeat(big);
      oversized(h, [method, params]);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      await expectGated(h);
    } finally {
      h.connection.close();
    }
  });

  test("a main-frame navigation toward a known office closes the page gate until a commit elsewhere", async () => {
    const h = await gateHarness();
    try {
      expect(await read(h)).toEqual(passes);
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(h.connection.offerOrigin(h.assignment)).toBe(SITE);

      event(h, request(`${OFFICE}/settings?tab=tokens`));
      // The gate stops the load. The stop is tracked like an action's command
      // (task f13e0bfb): the next action waits for it.
      expect(stops(h)).toEqual(["tab"]);
      expect(h.connection.pendingCount(h.assignment)).toBe(1);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      await expectGated(h);

      // Only a stop, or a navigation that leaves for a page that is not
      // refused, passes.
      expect(await command(h, "Page.stopLoading")).toEqual(passes);
      expect(await command(h, "Page.navigate", { url: `${OFFICE}/` })).toEqual(
        refused,
      );
      // A navigation that would run in the office document is no way out.
      for (const url of ["javascript:alert(1)", "data:text/html,x"])
        expect({
          url,
          ...(await command(h, "Page.navigate", { url })),
        }).toEqual({ url, ...refused });
      expect(
        await command(h, "Page.navigate", { url: `${SITE}/next` }),
      ).toEqual(passes);
      // A request is not a commit: the gate stays closed until one.
      event(h, request(`${SITE}/next`));
      expect(await read(h)).toEqual(refused);
      event(h, commit(`${SITE}/next`));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);

      // A late answer to the gate's own stop, and a history read that shows
      // an office page, do not close the gate again.
      await drainGate(h, history(0, `${OFFICE}/`));
      expect(h.extension.closed).toBe(false);
      expect(gated(h)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  // A tab Chrome activated from a prerender (task 69602671): its main
  // documents carry the main frame id, not the target id.
  test("on a tab whose main frame id moved, a main document toward an office closes the gate", async () => {
    const MOVED = "main-frame";
    // Learned from the frame tree when a client connects.
    const h = await gateHarness({ mainFrame: MOVED, retainGrant: true });
    try {
      event(h, request(`${OFFICE}/settings`, { frameId: MOVED }));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      event(h, commit(`${SITE}/next`, MOVED));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      event(h, response(`${OFFICE}/`, {}, { frameId: MOVED }));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      // A closed gate does not keep the next client from the id, and the
      // bridge's own look at the frame tree is no refused command.
      const refusals = h.connection.officeRefusals(h.assignment);
      // A client attaches once the gate's stops have answered.
      await drainGate(h, history(0, `${OFFICE}/`));
      h.agent.close();
      await attach(h, true, `${OFFICE}/`);
      expect(h.connection.officeRefusals(h.assignment)).toBe(refusals);
      expect(
        fields(
          fields(
            h.client.messages.find(
              (m) => m.method === "Target.attachedToTarget",
            )!.params,
          ).targetInfo,
        ).targetId,
      ).toBe(MOVED);
    } finally {
      h.connection.close();
    }
    // Learned from the main frame's commit on the tab, while no client is
    // connected and the frame tree fails. A child frame's commit and a
    // popup's main frame commit do not change it.
    const g = await gateHarness({
      mainFrame: { error: "No frame tree" },
      retainGrant: true,
    });
    try {
      g.agent.close();
      event(g, commit(`${SITE}/moved`, MOVED));
      event(g, [
        "Page.frameNavigated",
        {
          frame: {
            id: "child-frame",
            parentId: MOVED,
            loaderId: "child-loader",
            url: `${SITE}/child`,
            securityOrigin: SITE,
            mimeType: "text/html",
          },
          type: "Navigation",
        },
      ]);
      event(g, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      event(g, commit(`${SITE}/popup`, "popup-frame"), "popup-session");
      // officeGated reads the leaf page: with the popup gone, the tab.
      event(g, ["popupDetached", { sessionId: "popup-session" }]);
      event(g, request(`${OFFICE}/`, { frameId: MOVED }));
      expect(g.connection.officeGated(g.assignment)).toBe(true);
      await drainGate(g, history(0, `${OFFICE}/`));
      await attach(g, true, `${OFFICE}/`);
      expect(
        g.client.messages
          .filter((m) => m.method === "Target.attachedToTarget")
          .map((m) => fields(fields(m.params).targetInfo).targetId),
      ).toStrictEqual([MOVED]);
    } finally {
      g.connection.close();
    }
  });

  test("a navigation to a known office is refused at the bridge with the gate open", async () => {
    const h = await gateHarness();
    try {
      for (const url of [
        `${OFFICE}/`,
        `${OFFICE}/api/tokens`,
        "HTTPS://OFFICE.TEST:443/x",
      ])
        expect(await command(h, "Page.navigate", { url })).toEqual(refused);
      expect(h.connection.officeRefusals(h.assignment)).toBe(3);
      expect(
        await command(h, "Page.navigate", { url: `${SITE}/other` }),
      ).toEqual(passes);
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  const triggers: {
    name: string;
    events: [string, Fields][];
    closes: boolean;
  }[] = [
    {
      name: "a main-frame document request",
      events: [request(`${OFFICE}/`)],
      closes: true,
    },
    {
      name: "a redirect hop to the office",
      events: [
        request(`${SITE}/hop`),
        request(`${OFFICE}/`, { redirectedFrom: `${SITE}/hop` }),
      ],
      closes: true,
    },
    {
      name: "a main-frame commit",
      events: [commit(`${OFFICE}/tasks`)],
      closes: true,
    },
    {
      name: "a marked document response from an unknown origin",
      events: [response("https://unknown.test/", marked)],
      closes: true,
    },
    {
      // HTTP/2 sends header names in lower case.
      name: "a lower-case marker",
      events: [response("https://unknown.test/", { "x-isomux-office": "1" })],
      closes: true,
    },
    {
      name: "a document request elsewhere",
      events: [request("https://elsewhere.test/")],
      closes: false,
    },
    {
      name: "a subresource request to the office",
      events: [request(`${OFFICE}/icon.png`, { type: "Image" })],
      closes: false,
    },
    {
      name: "an iframe document request to the office",
      events: [request(`${OFFICE}/`, { frameId: "child-frame" })],
      closes: false,
    },
    {
      name: "an unmarked document response from an unknown origin",
      events: [response("https://unknown.test/", {})],
      closes: false,
    },
    {
      name: "a marked document response from the offer's own origin",
      events: [response(`${SITE}/page`, marked)],
      closes: false,
    },
    {
      name: "a marked subresource while the page is elsewhere",
      events: [
        commit(`${SITE}/page`),
        response("https://unknown.test/api", marked, { type: "XHR" }),
      ],
      closes: false,
    },
  ];
  for (const { name, events, closes } of triggers)
    test(`${name} ${closes ? "closes" : "leaves open"} the gate`, async () => {
      const h = await gateHarness();
      try {
        for (const e of events) event(h, e);
        expect(h.connection.officeGated(h.assignment)).toBe(closes);
        expect(stops(h)).toEqual(closes ? ["tab"] : []);
        expect(await read(h)).toEqual(closes ? refused : passes);
      } finally {
        h.connection.close();
      }
    });

  // Task f13e0bfb. The gate's own commands, answered as Chrome would: the
  // oldest unanswered one of method. A stop's answer leads to a history read.
  const sentGate = (h: Gate, method: string) =>
    h.extension.messages.filter(
      (m) =>
        m.kind === "command" &&
        m.method === "cdp" &&
        fields(m.params).method === method,
    );
  async function answer(
    h: Gate,
    method: string,
    result: Fields | Error = {},
  ): Promise<unknown> {
    const sent = sentGate(h, method).find((m) => !h.answered.has(m.id));
    if (!sent) throw new Error(`No unanswered ${method}`);
    h.answered.add(sent.id);
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: sent.id,
      ...(result instanceof Error
        ? { error: true, reason: result.message }
        : { result }),
    });
    // The bridge sends its next command after an await.
    await Bun.sleep(0);
    return fields(sent.params).sessionId;
  }
  const unanswered = (h: Gate, method: string) =>
    sentGate(h, method).filter((m) => !h.answered.has(m.id)).length;
  // Chrome's Page.getNavigationHistory answer: url of each entry, and the
  // entry the tab shows.
  const history = (currentIndex: number, ...urls: string[]): Fields => ({
    currentIndex,
    entries: urls.map((url, id) => ({
      id,
      url,
      userTypedURL: url,
      title: "",
      transitionType: "link",
    })),
  });
  // Answers every unanswered stop and history read; each read shows shown.
  async function drainGate(h: Gate, shown: Fields) {
    for (;;)
      if (unanswered(h, "Page.stopLoading"))
        await answer(h, "Page.stopLoading");
      else if (unanswered(h, "Page.getNavigationHistory"))
        await answer(h, "Page.getNavigationHistory", shown);
      else return;
  }
  // After a stop: answers it, then the history read with the tab's page.
  async function settleStop(h: Gate, shown: Fields) {
    const stop = await answer(h, "Page.stopLoading");
    expect(await answer(h, "Page.getNavigationHistory", shown)).toBe(stop);
  }
  const gated = (h: Gate) => h.connection.officeGated(h.assignment);
  const APP = "https://verisys.office.test";
  // The app host sends a visitor with no app cookie to its office's
  // /auth/app, which sends it back with a code (app-auth.ts).
  const hop = (office: string, app: string): [string, Fields][] => {
    const mint = `${office}/auth/app?app=verisys&r=%2Fdash`;
    const back = `${app}/__isomux/auth?code=c`;
    return [
      request(`${app}/dash`),
      request(mint, { redirectedFrom: `${app}/dash` }),
      request(back, { redirectedFrom: mint }),
      request(`${app}/dash`, { redirectedFrom: back }),
    ];
  };

  test("an app's sign-in hop through a known office keeps the gate open", async () => {
    const h = await gateHarness();
    try {
      // A learned office's apps sign in the same way as the seed's.
      event(
        h,
        response("https://learned.test/app.js", marked, { type: "Script" }),
      );
      for (const [office, app] of [
        [OFFICE, APP],
        ["https://learned.test", "https://verisys.learned.test"],
      ]) {
        expect(
          await command(h, "Page.navigate", { url: `${app}/dash` }),
        ).toEqual(passes);
        for (const e of hop(office, app)) event(h, e);
        expect({ office, gated: gated(h) }).toEqual({ office, gated: false });
        event(h, response(`${app}/dash`, {}));
        event(h, commit(`${app}/dash`));
        expect({ office, gated: gated(h) }).toEqual({ office, gated: false });
        expect(await read(h)).toEqual(passes);
      }
      expect(stops(h)).toEqual([]);
      expect(h.connection.officeRefusals(h.assignment)).toBe(0);
      // A navigation straight to the hop is still one to an office page.
      expect(
        await command(h, "Page.navigate", {
          url: `${OFFICE}/auth/app?app=verisys&r=%2F`,
        }),
      ).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("a page that /auth/app answers itself closes the gate", async () => {
    const h = await gateHarness();
    try {
      const [first, mint] = hop(OFFICE, APP);
      event(h, first);
      event(h, mint);
      expect(gated(h)).toBe(false);
      // A signed-out member's login page, or an error page, on the office.
      const url = fields(fields(mint[1]).request).url as string;
      event(h, response(url, marked));
      expect(gated(h)).toBe(true);
      expect(stops(h)).toEqual(["tab"]);
      await expectGated(h);
    } finally {
      h.connection.close();
    }
  });

  // Near misses of the hop's path are office pages like any other.
  for (const path of [
    "/auth/app/",
    "/auth/apps",
    "/AUTH/app",
    "/auth/app%2f",
    "/x/auth/app",
  ])
    test(`a redirect hop to the office's ${path} closes the gate`, async () => {
      const h = await gateHarness();
      try {
        event(h, request(`${APP}/dash`));
        event(
          h,
          request(`${OFFICE}${path}?app=verisys`, {
            redirectedFrom: `${APP}/dash`,
          }),
        );
        expect(gated(h)).toBe(true);
        expect(stops(h)).toEqual(["tab"]);
      } finally {
        h.connection.close();
      }
    });

  test("a redirect through a refused office page reopens the gate on the page the tab still shows", async () => {
    const h = await gateHarness();
    const closes: number[] = [];
    h.connection.onGateClose(h.assignment, () => closes.push(1));
    try {
      const [first, mint] = hop(OFFICE, APP);
      event(h, first);
      event(h, mint);
      // A signed-out member: /auth/app sends the tab on to the login page.
      const login = `${OFFICE}/login?next=x`;
      event(
        h,
        request(login, {
          redirectedFrom: fields(fields(mint[1]).request).url as string,
        }),
      );
      expect(gated(h)).toBe(true);
      expect(stops(h)).toEqual(["tab"]);
      // The stop is an action like any other: the next one waits for it.
      expect(h.connection.pendingCount(h.assignment)).toBe(1);
      expect(closes).toEqual([1]);
      // The bridge asks the tab what it shows once the stop answers, and not
      // before.
      expect(unanswered(h, "Page.getNavigationHistory")).toBe(0);
      await answer(h, "Page.stopLoading");
      expect(gated(h)).toBe(true);
      expect(unanswered(h, "Page.getNavigationHistory")).toBe(1);
      // The entry the tab shows, not the newest one.
      await answer(
        h,
        "Page.getNavigationHistory",
        history(0, `${SITE}/start`, `${OFFICE}/forward`),
      );
      expect(gated(h)).toBe(false);
      expect(h.connection.pendingCount(h.assignment)).toBe(0);
      expect(await read(h)).toEqual(passes);
      expect(closes).toEqual([1]);
    } finally {
      h.connection.close();
    }
  });

  test("the gate reopens on the URL the tab reports, not the one the bridge last saw", async () => {
    const h = await gateHarness();
    try {
      // The bridge last saw the offered page; the tab shows an office page.
      event(h, request(`${OFFICE}/settings`));
      await settleStop(h, history(0, `${OFFICE}/settings`, `${SITE}/start`));
      expect(gated(h)).toBe(true);
      await expectGated(h);
      event(h, commit(`${SITE}/next`));
      expect(gated(h)).toBe(false);

      // A reopen keeps the URL it read: an office learned later finds the
      // page on it.
      event(h, request(`${OFFICE}/x`));
      await settleStop(h, history(0, "https://later.test/page"));
      expect(gated(h)).toBe(false);
      event(
        h,
        response("https://later.test/app.js", marked, { type: "Script" }),
      );
      expect(gated(h)).toBe(true);
    } finally {
      h.connection.close();
    }
  });

  test("a refused request after a stop keeps the gate closed and stops again", async () => {
    const h = await gateHarness();
    const closes: number[] = [];
    h.connection.onGateClose(h.assignment, () => closes.push(1));
    try {
      event(h, request(`${OFFICE}/a`));
      await answer(h, "Page.stopLoading");
      // Already closed: the page loads an office page again before the
      // bridge reads what the tab shows.
      event(h, request(`${OFFICE}/b`));
      expect(stops(h)).toEqual(["tab", "tab"]);
      expect(closes).toEqual([1]);
      // The first stop's read is out of date: no reopen.
      await answer(h, "Page.getNavigationHistory", history(0, `${SITE}/start`));
      expect(gated(h)).toBe(true);
      expect(await read(h)).toEqual(refused);
      // The second stop's read is current.
      await settleStop(h, history(0, `${SITE}/start`));
      expect(gated(h)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  test("a gate stays closed when its stop or history read fails or names no page", async () => {
    const h = await gateHarness();
    try {
      event(h, request(`${OFFICE}/a`));
      await answer(h, "Page.stopLoading", new Error("No target"));
      expect(gated(h)).toBe(true);
      // Chrome answers a later stop; the history read fails.
      event(h, request(`${OFFICE}/b`));
      await answer(h, "Page.stopLoading");
      await answer(h, "Page.getNavigationHistory", new Error("No target"));
      expect(gated(h)).toBe(true);
      // A history with no entry at its index names no page.
      event(h, request(`${OFFICE}/c`));
      await settleStop(h, { currentIndex: 3, entries: [] });
      expect(gated(h)).toBe(true);
      expect(await read(h)).toEqual(refused);
      expect(h.connection.pendingCount(h.assignment)).toBe(0);
    } finally {
      h.connection.close();
    }
  });

  test("a popup's gate reads its own history to reopen", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      event(
        h,
        request(`${OFFICE}/login`, { frameId: "popup" }),
        "popup-session",
      );
      expect(stops(h)).toEqual(["popup-session"]);
      expect(gated(h)).toBe(true);
      await settleStop(h, history(0, `${SITE}/popup`));
      expect(gated(h)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  test("a marked response teaches its origin to every connection of the process", async () => {
    const h = await gateHarness();
    const other = peer();
    const second = h.bridge.connect(credentials[1], other);
    try {
      // A subresource is enough to learn; it does not close the gate.
      event(
        h,
        response("https://learned.test/app.js", marked, { type: "Script" }),
      );
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      await offer(second, other.messages, "agent-2", "second-tab", `${SITE}/b`);
      const client = peer();
      const agent = second.assign("agent-2", client);
      await autoAttachBrowser(
        second,
        other.messages,
        agent,
        "second-tab",
        1,
        `${SITE}/b`,
      );
      const sessionId = fields(
        client.messages.find((m) => m.method === "Target.attachedToTarget")!
          .params,
      ).sessionId;
      const before = other.messages.length;
      const work = agent.receive({
        id: 2,
        method: "Page.navigate",
        params: { url: "https://learned.test/" },
        sessionId,
      });
      for (let i = 0; i < 50 && other.messages.length === before; i++)
        await Promise.resolve();
      const forwarded = other.messages.slice(before);
      for (const sent of forwarded)
        second.receive({
          kind: "result",
          generation: second.generation,
          id: sent.id,
          result: {},
        });
      await work;
      expect(forwarded).toHaveLength(0);
      expect(client.messages.find((m) => m.id === 2)?.error).toBeDefined();
    } finally {
      second.close();
      h.connection.close();
    }
  });

  test("the seed is read at each check, normalized, and a bad value is skipped", async () => {
    const seed = ["HTTPS://Office.Test:443/some/path", "not a url"];
    const h = await gateHarness({ offices: () => seed });
    try {
      expect(await read(h)).toEqual(passes);
      expect(await command(h, "Page.navigate", { url: `${OFFICE}/x` })).toEqual(
        refused,
      );
      // The public origin changed after the bridge was built.
      seed.push("https://moved.test");
      expect(
        await command(h, "Page.navigate", { url: "https://moved.test/" }),
      ).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("an office page that committed unseen is gated once its origin is known", async () => {
    // A commit to an origin the process has not learned yet leaves the gate
    // open; the first marked response from that origin closes it.
    const seen = await gateHarness();
    try {
      event(seen, commit("https://late.test/"));
      expect(await read(seen)).toEqual(passes);
      event(
        seen,
        response("https://late.test/assets/main.js", marked, {
          type: "Script",
        }),
      );
      expect(seen.connection.officeGated(seen.assignment)).toBe(true);
      expect(stops(seen)).toEqual(["tab"]);
      expect(await read(seen)).toEqual(refused);
    } finally {
      seen.connection.close();
    }
    // A new client's first frame tree read is the only sight of a page that
    // committed while no client watched: a known office closes the gate, and
    // an unknown one is checked again when its origin is learned.
    for (const [url, closesAtOnce] of [
      [`${OFFICE}/`, true],
      ["https://later.test/", false],
    ] as const) {
      const h = await gateHarness();
      try {
        expect(
          await command(h, "Page.getFrameTree", {}, h.sessionId, {
            frameTree: { frame: { id: "owned", loaderId: "l", url } },
          }),
        ).toEqual(passes);
        expect({ url, gated: h.connection.officeGated(h.assignment) }).toEqual({
          url,
          gated: closesAtOnce,
        });
        if (!closesAtOnce) {
          event(h, response(`${url}api/state`, marked, { type: "Fetch" }));
          expect(h.connection.officeGated(h.assignment)).toBe(true);
        }
        expect(await read(h)).toEqual(refused);
      } finally {
        h.connection.close();
      }
    }
  });

  // Task 753795a9. A client's first frame tree read is the gate's own sight of
  // the page, so the gate closes on it even when the client left before the
  // answer: the next client must not find the office page open.
  test("a frame tree read that finds an office closes the gate after its client left", async () => {
    const h = await gateHarness({ retainGrant: true });
    try {
      const before = h.extension.messages.length;
      const work = h.agent.receive({
        id: ++h.ids,
        method: "Page.getFrameTree",
        params: {},
        sessionId: h.sessionId,
      });
      for (let i = 0; i < 50 && h.extension.messages.length === before; i++)
        await Promise.resolve();
      const read = h.extension.messages
        .slice(before)
        .find(
          (m) =>
            m.method === "cdp" &&
            fields(m.params).method === "Page.getFrameTree",
        );
      expect(read).toBeDefined();
      h.agent.close();
      expect(h.connection.pendingCount(h.assignment)).toBe(1);
      expect(stops(h)).toEqual([]);
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: read!.id,
        result: {
          frameTree: {
            frame: { id: "owned", loaderId: "l", url: `${OFFICE}/` },
          },
        },
      });
      await work;
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(stops(h)).toEqual(["tab"]);
    } finally {
      h.connection.close();
    }
  });

  test("a tab the member offered on an office stays usable on that office only", async () => {
    const h = await gateHarness({
      offerUrl: `${OFFICE}/tasks`,
      offices: () => [OFFICE, "https://second.test"],
    });
    try {
      expect(h.connection.offerOrigin(h.assignment)).toBe(OFFICE);
      event(h, request(`${OFFICE}/settings`));
      event(h, response(`${OFFICE}/settings`, marked));
      event(h, commit(`${OFFICE}/settings`));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);
      expect(
        await command(h, "Page.navigate", { url: `${OFFICE}/integrations` }),
      ).toEqual(passes);
      expect(
        await command(h, "Page.navigate", { url: "https://second.test/" }),
      ).toEqual(refused);
      event(h, request("https://second.test/"));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(await read(h)).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("a popup has its own gate, and the leaf page decides officeGated", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      expect(await read(h, "popup-session")).toEqual(passes);
      // The popup's main frame id is the popup's target id.
      event(h, request(`${OFFICE}/`, { frameId: "popup" }), "popup-session");
      expect(stops(h)).toEqual(["popup-session"]);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      await expectGated(h, "popup-session");
      // The opener tab is not gated by its popup.
      expect(await read(h)).toEqual(passes);
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  // leafUnset (task d5623ac5): a client whose setup of a page the gate
  // refused never set that page up, and hangs there once the gate opens.
  // Playwright's setup commands are Page.enable, sent first, and
  // Page.createIsolatedWorld, sent after the frame tree answers.
  const popupOn = (url: string): [string, Fields] => [
    "popup",
    {
      sessionId: "popup-session",
      targetInfo: { type: "page", targetId: "popup", openerId: "owned", url },
    },
  ];
  test("leafUnset names the leaf page whose setup the gate refused for the current client", async () => {
    const h = await gateHarness({ retainGrant: true });
    try {
      event(h, popupOn(`${SITE}/popup`));
      event(h, commit(`${OFFICE}/`));
      // The tab still shows the office: the gate stays closed.
      await answer(h, "Page.stopLoading");
      await answer(h, "Page.getNavigationHistory", history(0, `${OFFICE}/`));
      h.agent.close();
      await attach(h, true, `${OFFICE}/`);
      // The condition: the new client's setup of the tab is refused.
      expect(await command(h, "Page.enable")).toEqual(refused);
      // The popup is the leaf, and its setup passed.
      expect(await command(h, "Page.enable", {}, "popup-session")).toEqual(
        passes,
      );
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      event(h, commit(`${SITE}/next`));
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      // The next client sets the page up.
      h.agent.close();
      await attach(h, true, `${SITE}/next`);
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  test("leafUnset counts the page's own setup commands only", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "Target.attachedToTarget",
        {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe" },
        },
      ]);
      event(h, commit(`${OFFICE}/`));
      // The condition for each: the gate refused it.
      expect(await command(h, "Page.enable", {}, "child-session")).toEqual(
        refused,
      );
      expect(await read(h)).toEqual(refused);
      expect(await command(h, "DOM.getDocument")).toEqual(refused);
      event(h, commit(`${SITE}/next`));
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
      event(h, commit(`${OFFICE}/`));
      expect(
        await command(h, "Page.createIsolatedWorld", {
          frameId: "owned",
          worldName: "utility",
        }),
      ).toEqual(refused);
      event(h, commit(`${SITE}/again`));
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
    } finally {
      h.connection.close();
    }
  });

  test("leafUnset names a popup announced on an office that its own script then left", async () => {
    const h = await gateHarness();
    try {
      event(h, popupOn(`${OFFICE}/`));
      expect(await command(h, "Page.enable", {}, "popup-session")).toEqual(
        refused,
      );
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      event(h, commit(`${SITE}/popup`, "popup"), "popup-session");
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(h.connection.leafUnset(h.assignment)).toBe(true);
      // The tab, now the leaf again, was set up.
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(h.connection.leafUnset(h.assignment)).toBe(false);
    } finally {
      h.connection.close();
    }
  });

  // tabs (task 34659f31): an entry whose leaf page is gated says so and
  // carries nothing read from that page; once the leaf leaves the office, no
  // field carries the office page it was on. Both leaf kinds: the offered tab
  // itself, and a popup opened on the office (an owner-invite link, whose URL
  // carries a token).
  for (const leaf of ["offered tab", "popup"] as const)
    test(`tabs flags a ${leaf} on a refused office page and keeps its url and title out`, async () => {
      const h = await gateHarness();
      try {
        const invite = `${OFFICE}/i/invite-token-secret`;
        const session = leaf === "popup" ? "popup-session" : undefined;
        const frameId = leaf === "popup" ? "popup" : "owned";
        if (leaf === "popup")
          // Chrome reports the popup's pending URL when it attaches.
          event(h, [
            "popup",
            {
              sessionId: "popup-session",
              targetInfo: {
                type: "page",
                targetId: "popup",
                openerId: "owned",
                title: "Office invite",
                url: invite,
              },
            },
          ]);
        else event(h, commit(invite));
        // The condition: the leaf's gate is closed.
        expect(h.connection.officeGated(h.assignment)).toBe(true);
        const [gated] = h.bridge.targets("member", "agent");
        expect(gated).toEqual({
          target: expect.any(String) as string,
          scope: { kind: "agent", agentId: "agent" },
          browser: "",
          member: "",
          title: "",
          url: "",
          officePageRefused: true,
        });
        event(h, commit(`${SITE}/after`, frameId), session);
        expect(h.connection.officeGated(h.assignment)).toBe(false);
        const tabs = h.bridge.targets("member", "agent");
        expect(tabs).toHaveLength(1);
        // Same target: the offer did not change.
        expect(tabs[0].target).toBe(gated.target);
        expect("officePageRefused" in tabs[0]).toBe(false);
        expect(tabs[0].url).toBe(`${SITE}/after`);
        expect(JSON.stringify(tabs[0])).not.toMatch(/invite|office\.test/i);
      } finally {
        h.connection.close();
      }
    });

  test("iframe sessions follow the gate of their page and never close it", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "Target.attachedToTarget",
        {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe" },
        },
      ]);
      // An office document inside an iframe session does not close the page
      // gate: Chrome refuses to frame an office.
      event(h, commit(`${OFFICE}/`, "child-target"), "child-session");
      event(
        h,
        response(`${OFFICE}/`, marked, { frameId: "child-target" }),
        "child-session",
      );
      expect(h.connection.officeGated(h.assignment)).toBe(false);
      expect(await read(h, "child-session")).toEqual(passes);
      expect(await read(h)).toEqual(passes);
      event(h, commit(`${OFFICE}/`));
      expect(await read(h)).toEqual(refused);
      expect(await read(h, "child-session")).toEqual(refused);
    } finally {
      h.connection.close();
    }
  });

  test("debugger recovery keeps a closed gate and the pinned offer origin", async () => {
    const h = await gateHarness({ retainGrant: true });
    try {
      event(h, commit(`${OFFICE}/`));
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      event(h, ["recovering", {}]);
      event(h, ["recovered", {}]);
      expect(h.client.closed).toBe(true);
      await attach(h, true, `${OFFICE}/`);
      expect(h.connection.offerOrigin(h.assignment)).toBe(SITE);
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      expect(await read(h)).toEqual(refused);
      event(h, commit(`${SITE}/back`));
      expect(await read(h)).toEqual(passes);
    } finally {
      h.connection.close();
    }
  });

  // leaveOffice (task 662ed08b): a goto that starts on a gated page leaves
  // through the bridge, because a new client cannot attach there. It settles
  // on the commit of its own navigation only.
  const navigations = (h: Gate) =>
    h.extension.messages.filter(
      (m) =>
        m.kind === "command" &&
        m.method === "cdp" &&
        fields(m.params).method === "Page.navigate",
    );
  // Starts a leave and waits until its Page.navigate reached the extension.
  async function leave(
    h: Gate,
    url: string,
    deadline = performance.now() + 5000,
  ) {
    const before = navigations(h).length;
    let state: "pending" | "resolved" | "rejected" = "pending";
    let error: unknown;
    const done = h.connection.leaveOffice(h.assignment, url, deadline).then(
      () => {
        state = "resolved";
      },
      (reason: unknown) => {
        state = "rejected";
        error = reason;
      },
    );
    for (let i = 0; i < 50 && navigations(h).length === before; i++)
      await Promise.resolve();
    const sent = navigations(h).slice(before);
    return {
      sent,
      done,
      state: async () => {
        await Bun.sleep(1);
        return state;
      },
      error: () => error,
      answer: (result: Fields) =>
        h.connection.receive({
          kind: "result",
          generation: h.connection.generation,
          id: sent[0].id,
          result,
        }),
    };
  }

  for (const order of ["answer first", "commit first"] as const)
    test(`leaveOffice navigates a gated page once and settles on its own commit, ${order}`, async () => {
      const h = await gateHarness();
      try {
        event(h, commit(`${OFFICE}/`));
        expect(h.connection.officeGated(h.assignment)).toBe(true);
        const l = await leave(h, `${SITE}/away`);
        expect(l.sent.map((m) => fields(m.params))).toEqual([
          {
            method: "Page.navigate",
            params: { url: `${SITE}/away` },
          },
        ]);
        const answer = { frameId: "owned", loaderId: "away" };
        if (order === "answer first") l.answer(answer);
        // A late commit of the office load the gate stopped is not this
        // navigation's.
        event(h, commit(`${OFFICE}/late`, "owned", "office"));
        expect(await l.state()).toBe("pending");
        event(h, commit(`${SITE}/away`, "owned", "away"));
        if (order === "commit first") l.answer(answer);
        expect(await l.state()).toBe("resolved");
        expect(h.connection.officeGated(h.assignment)).toBe(false);
        expect(navigations(h)).toHaveLength(1);
      } finally {
        h.connection.close();
      }
    });

  test("leaveOffice rejects at once when its navigation commits a refused page", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      const l = await leave(h, `${SITE}/hop`);
      expect(l.sent).toHaveLength(1);
      l.answer({ frameId: "owned", loaderId: "hop" });
      // The site redirects back to the office.
      event(h, request(`${SITE}/hop`));
      event(h, request(`${OFFICE}/`, { redirectedFrom: `${SITE}/hop` }));
      event(h, commit(`${OFFICE}/`, "owned", "hop"));
      expect(await l.state()).toBe("rejected");
      expect(h.connection.officeGated(h.assignment)).toBe(true);
    } finally {
      h.connection.close();
    }
  });

  // Task 6bc36bc6: a navigation that failed with a network error commits
  // Chrome's error page under its loader after Page.navigate answers, and a
  // goto sent at once met that commit. The leave rejects after the commit,
  // or at a bound. ERR_ABORTED and a download commit no error page.
  const ERROR_PAGE = "chrome-error://chromewebdata/";
  const failed = (errorText: string) => ({
    frameId: "owned",
    loaderId: "fail",
    errorText,
  });
  const connRefused = failed("net::ERR_CONNECTION_REFUSED");
  const download = { frameId: "owned", loaderId: "file", isDownload: true };
  // How long from the answer to the rejection, at most: never the deadline.
  const within = { none: 500, first: 500, later: 800, never: 3000 };
  for (const [name, result, errorPage] of [
    ["an aborted navigation at once", failed("net::ERR_ABORTED"), "none"],
    ["a download at once", download, "none"],
    ["a network error once its error page commits", connRefused, "later"],
    [
      "a network error whose error page came first at once",
      connRefused,
      "first",
    ],
    [
      "a network error that gets no error page at a bound",
      connRefused,
      "never",
    ],
  ] as const)
    test(`leaveOffice rejects ${name}`, async () => {
      const h = await gateHarness();
      try {
        event(h, commit(`${OFFICE}/`));
        const l = await leave(h, `${SITE}/file`);
        expect(l.sent).toHaveLength(1);
        if (errorPage === "first")
          event(h, commit(ERROR_PAGE, "owned", "fail"));
        const answered = performance.now();
        l.answer(result);
        if (errorPage === "later" || errorPage === "never") {
          // Another loader's commit is not this navigation's error page.
          event(h, commit(ERROR_PAGE, "owned", "other"));
          await Bun.sleep(300);
          expect(await l.state()).toBe("pending");
        }
        if (errorPage === "later")
          event(h, commit(ERROR_PAGE, "owned", "fail"));
        await Promise.race([l.done, Bun.sleep(3000)]);
        expect(await l.state()).toBe("rejected");
        expect(performance.now() - answered).toBeLessThan(within[errorPage]);
        if (errorPage === "none")
          expect(h.connection.officeGated(h.assignment)).toBe(true);
        else expect(String(l.error())).toContain(connRefused.errorText);
      } finally {
        h.connection.close();
      }
    });

  test("leaveOffice rejects at its deadline when the navigation never commits, and a later leave works", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      const first = await leave(h, `${SITE}/slow`, performance.now() + 50);
      expect(first.sent).toHaveLength(1);
      first.answer({ frameId: "owned", loaderId: "slow" });
      expect(await first.state()).toBe("pending");
      await Promise.race([first.done, Bun.sleep(1000)]);
      expect(await first.state()).toBe("rejected");
      const second = await leave(h, `${SITE}/after`);
      expect(second.sent).toHaveLength(1);
      second.answer({ frameId: "owned", loaderId: "after" });
      event(h, commit(`${SITE}/after`, "owned", "after"));
      expect(await second.state()).toBe("resolved");
    } finally {
      h.connection.close();
    }
  });

  test("leaveOffice rejects when the gated popup it navigates goes away", async () => {
    const h = await gateHarness();
    try {
      event(h, [
        "popup",
        {
          sessionId: "popup-session",
          targetInfo: {
            type: "page",
            targetId: "popup",
            openerId: "owned",
            url: `${SITE}/popup`,
          },
        },
      ]);
      event(h, commit(`${OFFICE}/`, "popup"), "popup-session");
      expect(h.connection.officeGated(h.assignment)).toBe(true);
      const l = await leave(h, `${SITE}/away`);
      // The popup is the leaf: the leave navigates it, not the tab.
      expect(l.sent.map((m) => fields(m.params).sessionId)).toEqual([
        "popup-session",
      ]);
      l.answer({ frameId: "popup", loaderId: "away" });
      event(h, ["popupDetached", { sessionId: "popup-session" }]);
      expect(await l.state()).toBe("rejected");
    } finally {
      h.connection.close();
    }
  });

  test("leaveOffice rejects when the grant ends while it waits", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      const l = await leave(h, `${SITE}/away`);
      expect(l.sent).toHaveLength(1);
      l.answer({ frameId: "owned", loaderId: "away" });
      expect(await l.state()).toBe("pending");
      h.connection.close();
      expect(await l.state()).toBe("rejected");
    } finally {
      h.connection.close();
    }
  });

  test("leaveOffice sends nothing toward an office or a URL that is not http(s)", async () => {
    const h = await gateHarness();
    try {
      event(h, commit(`${OFFICE}/`));
      for (const url of [
        `${OFFICE}/settings`,
        "javascript:alert(1)",
        "data:text/html,x",
      ]) {
        const l = await leave(h, url);
        expect({ url, state: await l.state() }).toEqual({
          url,
          state: "rejected",
        });
      }
      expect(navigations(h)).toEqual([]);
    } finally {
      h.connection.close();
    }
  });
});
