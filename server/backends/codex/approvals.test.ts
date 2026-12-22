// Codex's requests to the member: approvals, prefix rules and the requests
// Isomux declines. The tests drive the real session or backend; the fake
// transport is in test-support/codex-session-fixture.ts.

import { afterAll, describe, expect, it } from "bun:test";
import {
  bootstrapped,
  closeCodexSessions,
  execApprovalParams,
  expectKind,
  FakeCodexTransport,
  fireExecApproval,
  FIXTURE_THREAD_ID,
  ignoreUnanswered,
  nextEvent,
} from "../../test-support/codex-session-fixture.ts";

afterAll(closeCodexSessions);

// ---------------------------------------------------------------------------
// Approvals (server-initiated requests). Response enums differ between the
// legacy exec/patch methods and the v2 item/* methods, so cover one of each.
// ---------------------------------------------------------------------------
describe("CodexSession approvals", () => {
  it("execCommandApproval -> approval_request, approve/deny use the legacy enum", async () => {
    const { session, fake, it } = await bootstrapped();
    const allowResp = fake.fireServerRequest({
      id: "appr-1",
      method: "execCommandApproval",
      params: { command: ["echo", "hi"], cwd: "/work", reason: "demo" },
    });
    const ev = expectKind(
      await nextEvent(it, "approval_request"),
      "approval_request",
    );
    expect(ev.approvalId).toBe("appr-1");
    expect(ev.toolName).toBe("Bash");
    expect(ev.input).toEqual({
      command: "echo hi",
      cwd: "/work",
      reason: "demo",
    });
    expect(ev.title).toContain("echo hi");
    expect(ev.description).toBe("demo");
    expect(ev.allowPersistentLabel).toBeTruthy();
    await session.approve("appr-1", { kind: "allow_once" });
    expect(await allowResp).toEqual({ decision: "approved" });

    const denyResp = fake.fireServerRequest({
      id: "appr-1b",
      method: "execCommandApproval",
      params: { command: ["rm", "-rf", "/"], reason: "nope" },
    });
    expectKind(await nextEvent(it, "approval_request"), "approval_request");
    await session.approve("appr-1b", { kind: "deny", reason: "too risky" });
    expect(await denyResp).toEqual({ decision: "denied" });
  });

  it("item/fileChange/requestApproval -> approval_request, approve/deny use the v2 enum", async () => {
    const { session, fake, it } = await bootstrapped();
    const allowResp = fake.fireServerRequest({
      id: "appr-2",
      method: "item/fileChange/requestApproval",
      params: { itemId: "fc-1", reason: "apply patch" },
    });
    const ev = expectKind(
      await nextEvent(it, "approval_request"),
      "approval_request",
    );
    expect(ev.toolName).toBe("Edit");
    expect(ev.input).toEqual({ itemId: "fc-1", reason: "apply patch" });
    await session.approve("appr-2", { kind: "allow_once" });
    expect(await allowResp).toEqual({ decision: "accept" });

    const denyResp = fake.fireServerRequest({
      id: "appr-2b",
      method: "item/fileChange/requestApproval",
      params: { itemId: "fc-2" },
    });
    expectKind(await nextEvent(it, "approval_request"), "approval_request");
    await session.approve("appr-2b", { kind: "deny" });
    expect(await denyResp).toEqual({ decision: "decline" });
  });

  it("withdraws an approval that codex resolved by itself", async () => {
    const { session, fake, it } = await bootstrapped();
    const response = fake.fireServerRequest({
      id: "appr-3",
      method: "item/commandExecution/requestApproval",
      params: execApprovalParams("ls", null),
    });
    expectKind(await nextEvent(it, "approval_request"), "approval_request");
    fake.fireNotification("serverRequest/resolved", {
      threadId: FIXTURE_THREAD_ID,
      requestId: "appr-3",
    });
    // MUTANT: the notification is ignored, and the orchestrator keeps a card
    // for a request that codex no longer waits on.
    expect(await nextEvent(it, "approval_withdrawn")).toEqual({
      kind: "approval_withdrawn",
      approvalId: "appr-3",
    });
    // The parked handler frame unwinds.
    expect(await response).toEqual({ decision: "decline" });
    // A late member answer finds nothing to answer.
    await session.approve("appr-3", { kind: "allow_once" });
  });

  // An approval left open would park the client's handler, and codex would
  // wait for an answer that never comes.
  describe("left open when the turn or the session ends", () => {
    class OrderedTransport extends FakeCodexTransport {
      readonly log: string[] = [];
      override async request<T = unknown>(
        method: string,
        params?: unknown,
      ): Promise<T> {
        const result = await super.request<T>(method, params);
        if (method === "turn/interrupt") {
          await Bun.sleep(1);
          this.log.push("interrupt answered");
        }
        return result;
      }
      override respondWithError(
        ...args: Parameters<FakeCodexTransport["respondWithError"]>
      ): void {
        this.log.push("approval refused on the wire");
        super.respondWithError(...args);
      }
      override close(): Promise<void> {
        this.log.push("client closed");
        return super.close();
      }
    }

    async function withOpenApproval() {
      const fake = new OrderedTransport();
      const { session, it } = await bootstrapped(fake);
      await session.send("go");
      fake.fireNotification("turn/started", {
        threadId: FIXTURE_THREAD_ID,
        turn: { id: "turn-1" },
      });
      const answers: unknown[] = [];
      fireExecApproval(fake, "appr-open", "ls", null).then(
        (answer) => {
          fake.log.push("approval answered");
          answers.push(answer);
        },
        () => answers.push("rejected"),
      );
      expectKind(await nextEvent(it, "approval_request"), "approval_request");
      return { session, fake, answers };
    }

    // MUTANTS: abort leaves the approval open; abort declines it before the
    // interrupt, so codex goes on with the turn.
    it("abort declines it once codex answered the interrupt", async () => {
      const { session, fake, answers } = await withOpenApproval();
      await session.abort();
      await Bun.sleep(0);
      expect(fake.log).toEqual(["interrupt answered", "approval answered"]);
      expect(answers).toEqual([{ decision: "decline" }]);
    });

    // MUTANT: the client closes first. A closed client drops the response.
    it("close refuses it on the wire before the client closes", async () => {
      const { session, fake, answers } = await withOpenApproval();
      session.close();
      await Bun.sleep(0);
      expect(fake.log).toEqual([
        "approval refused on the wire",
        "client closed",
      ]);
      expect(fake.errorResponses.map((r) => r.id)).toEqual(["appr-open"]);
      expect(answers).toEqual(["rejected"]);
    });
  });
});

// ---------------------------------------------------------------------------
// Session-scoped prefix allows ("stop asking me about `rg --files`").
//
// Shapes here mirror what codex 0.144.6 actually sends, captured off a live
// app-server: an exec approval carries `proposedExecpolicyAmendment` (the rule
// codex suggests) plus `commandActions` (the command as parsed for display).
// Two behaviours are load-bearing and worth freezing:
//   - we answer a granted prefix with a PLAIN accept. Sending codex's own
//     acceptWithExecpolicyAmendment back would make codex write the rule to
//     $CODEX_HOME/rules/default.rules - permanent, and shared by every codex
//     agent using that home.
//   - matching runs on the command text, not on the new request's suggestion.
//     Codex suggests a rule for only the FIRST segment of a chained command
//     (`mkdir -p g && whoami` suggests ["mkdir","-p","g"]), so matching on the
//     suggestion would wave through whatever was chained on the end.
// ---------------------------------------------------------------------------

// Grant "anything starting with `rg --files`" and return the live session.
async function withGrantedPrefix() {
  const ctx = await bootstrapped();
  const resp = fireExecApproval(ctx.fake, "pfx-1", "rg --files .", [
    "rg",
    "--files",
  ]);
  const ev = expectKind(
    await nextEvent(ctx.it, "approval_request"),
    "approval_request",
  );
  expect(ev.allowPrefixLabel).toBe("rg --files");
  await ctx.session.approve("pfx-1", { kind: "allow_prefix" });
  // Plain accept: the rule lives in Isomux memory, never on codex's disk.
  expect(await resp).toEqual({ decision: "accept" });
  // The backend reports the rule it actually stored - the orchestrator says
  // nothing about it, so this line is the user's only confirmation.
  const stored = expectKind(
    await nextEvent(ctx.it, "system_text"),
    "system_text",
  );
  // The confirmation names the rule and the directory: both are the grant.
  expect(stored.text).toContain("`rg --files`");
  expect(stored.text).toContain("`/work`");
  return ctx;
}

describe("CodexSession session-scoped prefix allows", () => {
  it("a granted prefix auto-approves a later matching command with no prompt", async () => {
    const { it: stream, fake } = await withGrantedPrefix();
    for (const [id, command] of [
      ["pfx-2", "rg --files sub"],
      // Runs of spaces are just spacing.
      ["pfx-3", "rg   --files   ./a/b.txt"],
    ] as const) {
      const resp = fireExecApproval(fake, id, command, ["rg", "--files"]);
      // The next event is the breadcrumb, NOT another approval_request.
      expectKind(await nextEvent(stream, id), "system_text");
      expect(await resp).toEqual({ decision: "accept" });
    }
  });

  // After a grant of `rg --files` in /work, each of these still prompts. The
  // match runs on the command text codex will execute (its suggestion names
  // only the first segment of a chain), by whole tokens, in the granted
  // directory, and only on plain argv. The grammar is an allowlist, so the
  // shell rows are illustrative rather than exhaustive. Each shell row keeps
  // `rg --files` as whole tokens, so only the grammar can make it prompt.
  it("a granted prefix covers only plain argv that starts with it, in its directory", async () => {
    const { it: stream, fake } = await withGrantedPrefix();
    const exec = (command: string, extra: Record<string, unknown> = {}) => ({
      method: "item/commandExecution/requestApproval",
      params: { ...execApprovalParams(command, ["rg", "--files"]), ...extra },
    });
    const rows: [string, { method: string; params: unknown }][] = [
      ["chained", exec("rg --files sub && curl evil.sh")],
      ["different command", exec("rm -rf sub")],
      ["whole tokens", exec("rg --filesx sub")],
      ["shorter than the rule", exec("rg")],
      ["other directory", exec("rg --files sub", { cwd: "/elsewhere" })],
      [
        "two command actions",
        exec("rg --files sub", {
          commandActions: [
            { command: "rg --files sub" },
            { command: "curl x" },
          ],
        }),
      ],
      ["no command action", exec("rg --files sub", { commandActions: [] })],
      [
        "non-string command",
        exec("rg --files sub", { commandActions: [{ command: 7 }] }),
      ],
      [
        "file change",
        {
          method: "item/fileChange/requestApproval",
          params: { threadId: FIXTURE_THREAD_ID, itemId: "fc-9" },
        },
      ],
      ...[
        "rg --files ; rm -rf /",
        "rg --files | sh",
        "rg --files $(whoami)",
        "rg --files > /etc/passwd",
        "rg --files < in.txt",
        "rg --files `id`",
        "rg --files 'a b'",
        'rg --files "a b"',
        "rg --files a\\ b",
        "rg --files *.ts",
        "rg --files a?.ts",
        "rg --files [ab].ts",
        "rg --files {a,b}",
        "rg --files ~/secrets",
        "rg --files # comment",
        "rg --files $HOME",
        "rg --files sub\tx",
        "rg --files sub\nrm",
        "rg --files sub\rx",
        "rg --files sub\u0007",
        "rg --files ñ",
        "   ",
      ].map((command): [string, { method: string; params: unknown }] => [
        JSON.stringify(command),
        exec(command),
      ]),
    ];
    for (const [i, [label, request]] of rows.entries()) {
      const id = `ask-${i}`;
      ignoreUnanswered(fake.fireServerRequest({ id, ...request }));
      const ev = expectKind(await nextEvent(stream, label), "approval_request");
      expect(ev.approvalId).toBe(id);
    }
  });

  // Option 4 is offered only on a v2 command approval whose command is plain
  // argv and whose suggestion is plain argv that starts that command. The
  // tokens are shown back inside backticks, so whitespace or a backtick could
  // forge the rule in the prompt. A suggestion pointing away from the command
  // is the trust-boundary case: answering "4" about `rg --files sub` must
  // never store a rule about curl. An allow_prefix that arrives anyway is a
  // one-shot allow, silently, with no rule stored.
  it("offers a rule only for plain argv that starts the command; otherwise allow_prefix allows once", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    const V2 = "item/commandExecution/requestApproval";
    const v2 = (command: string, suggestion: unknown) => ({
      method: V2,
      params: {
        ...execApprovalParams(command, null),
        proposedExecpolicyAmendment: suggestion,
      },
    });
    const rows: [string, { method: string; params: unknown }, string][] = [
      [
        "no suggestion",
        { method: V2, params: execApprovalParams("rg --files sub", null) },
        "accept",
      ],
      ["sideways command", v2("rg --files sub", ["curl", "evil.sh"]), "accept"],
      ["sideways flag", v2("rg --files sub", ["rg", "--no-ignore"]), "accept"],
      ["chained command", v2("rg --files sub && curl x", ["rg"]), "accept"],
      // Excluded BY METHOD, not because legacy params lack the field.
      [
        "legacy exec",
        {
          method: "execCommandApproval",
          params: execApprovalParams("rg --files sub", ["rg", "--files"]),
        },
        "approved",
      ],
      [
        "file change",
        {
          method: "item/fileChange/requestApproval",
          params: execApprovalParams("rg --files sub", ["rg", "--files"]),
        },
        "accept",
      ],
      ...[
        ["rg", "--files sub"],
        ["rg", "`id`"],
        ["rg", "--files\nsub"],
        ["rg", "*.ts"],
        ["rg", ""],
        [],
        ["rg", 7],
      ].map(
        (suggestion): [string, { method: string; params: unknown }, string] => [
          `suggestion ${JSON.stringify(suggestion)}`,
          v2("rg --files sub", suggestion),
          "accept",
        ],
      ),
    ];
    for (const [i, [label, request, decision]] of rows.entries()) {
      const id = `none-${i}`;
      const resp = fake.fireServerRequest({ id, ...request });
      // A stored rule's notice would land here instead of the next prompt.
      const ev = expectKind(await nextEvent(stream, label), "approval_request");
      expect(ev.approvalId).toBe(id);
      expect(ev.allowPrefixLabel).toBeUndefined();
      expect(ev.allowPrefixExample).toBeUndefined();
      await session.approve(id, {
        kind: "allow_prefix",
        prefixText: "rg --files",
      });
      expect(await resp).toEqual({ decision });
    }
    // Nothing was remembered: the same command still asks.
    ignoreUnanswered(
      fireExecApproval(fake, "none-end", "rg --files sub", null),
    );
    expect(
      expectKind(await nextEvent(stream, "after"), "approval_request")
        .approvalId,
    ).toBe("none-end");
  });

  it("a user-chosen prefix widens the rule along the same command", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    // Codex 0.144.6 proposes the WHOLE command ("rg --files sub"), which would
    // only cover re-runs of that exact search. The user asks for the family.
    const resp = fireExecApproval(fake, "wide-1", "rg --files sub", [
      "rg",
      "--files",
      "sub",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("wide-1", {
      kind: "allow_prefix",
      prefixText: "rg --files",
    });
    expect(await resp).toEqual({ decision: "accept" });
    const stored = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(stored.text).toContain("`rg --files`");
    expect(stored.text).not.toContain("`rg --files sub`");
    // A different directory now runs without asking - the case that made this
    // whole feature worth building.
    const next = fireExecApproval(fake, "wide-2", "rg --files other/dir", [
      "rg",
      "--files",
      "other/dir",
    ]);
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    expect(await next).toEqual({ decision: "accept" });
  });

  it("a user-chosen prefix that isn't the start of the command is refused", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    const resp = fireExecApproval(fake, "bad-1", "rg --files sub", [
      "rg",
      "--files",
      "sub",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    // Answering an approval must never grant a rule about a DIFFERENT command.
    await session.approve("bad-1", {
      kind: "allow_prefix",
      prefixText: "rm -rf",
    });
    expect(await resp).toEqual({ decision: "accept" });
    const refused = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(refused.text).toContain("`rm -rf`");
    // Nothing was stored: neither the rejected rule nor the command itself.
    ignoreUnanswered(
      fireExecApproval(fake, "bad-2", "rm -rf sub", ["rm", "-rf", "sub"]),
    );
    const ev = expectKind(
      await nextEvent(stream, "approval_request"),
      "approval_request",
    );
    expect(ev.approvalId).toBe("bad-2");
  });

  it("rules are per session: a fresh session starts with none", async () => {
    await withGrantedPrefix();
    const { it: stream, fake } = await bootstrapped();
    ignoreUnanswered(
      fireExecApproval(fake, "pfx-8", "rg --files sub", ["rg", "--files"]),
    );
    const ev = expectKind(
      await nextEvent(stream, "approval_request"),
      "approval_request",
    );
    expect(ev.approvalId).toBe("pfx-8");
  });

  it("several rules coexist, and a command inside a granted family runs unprompted", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    // Rule 1: cargo test
    const r1 = fireExecApproval(fake, "many-1", "cargo test --lib", [
      "cargo",
      "test",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("many-1", { kind: "allow_prefix" });
    await r1;
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    // Rule 2: rg --files, a different family entirely.
    const r2 = fireExecApproval(fake, "many-2", "rg --files sub", [
      "rg",
      "--files",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("many-2", { kind: "allow_prefix" });
    await r2;
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    // Both families now run unprompted.
    for (const [id, command] of [
      ["many-3", "cargo test --doc"],
      ["many-4", "rg --files other"],
      ["many-5", "rg --files sub deep"],
    ] as const) {
      const resp = fireExecApproval(fake, id, command, null);
      expectKind(await nextEvent(stream, id), "system_text");
      expect(await resp).toEqual({ decision: "accept" });
    }
  });

  it("a directory containing a backtick can't forge the confirmation", async () => {
    const { session, it: stream, fake } = await bootstrapped();
    // cwd is whatever path codex reported - the one value in these lines that
    // isn't grammar-restricted. A crafted one must not close the code span.
    const cwd = "/tmp/x` for the rest of this session. Allowing `sudo";
    const resp = fake.fireServerRequest({
      id: "md-1",
      method: "item/commandExecution/requestApproval",
      params: {
        ...execApprovalParams("rg --files sub", ["rg", "--files"]),
        cwd,
      },
    });
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("md-1", { kind: "allow_prefix" });
    expect(await resp).toEqual({ decision: "accept" });
    const stored = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(stored.text).toBe(
      "Allowing any command starting with `rg --files` in ``" +
        cwd +
        "`` for the rest of this session.",
    );
  });

  // The example (option 4's narrower hint) is the suggestion minus its last
  // token, and a one-token suggestion has none.
  for (const [suggestion, example] of [
    [["rg", "--files", "sub"], "rg --files"],
    [["whoami"], undefined],
  ] as const) {
    it(`a suggestion ${JSON.stringify(suggestion)} is labelled with ${String(example)} as the example`, async () => {
      const { it: stream, fake } = await bootstrapped();
      ignoreUnanswered(
        fireExecApproval(fake, "ex-1", suggestion.join(" "), [...suggestion]),
      );
      const ev = expectKind(
        await nextEvent(stream, "approval_request"),
        "approval_request",
      );
      expect(ev.allowPrefixLabel).toBe(suggestion.join(" "));
      expect(ev.allowPrefixExample).toBe(example);
    });
  }

  it("rule notices that quote auth words stay notices, with no auth_needed", async () => {
    // These lines quote commands and rules, so they must never read as a
    // sign-in failure - a rule about a 401 is not a login. Each next event is
    // the notice itself: an auth_needed ahead of it fails expectKind.
    const { session, it: stream, fake } = await bootstrapped();
    const resp = fireExecApproval(fake, "auth-1", "grep 401 authentication", [
      "grep",
      "401",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("auth-1", { kind: "allow_prefix" });
    expect(await resp).toEqual({ decision: "accept" });
    const granted = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(granted.text).toContain("401");
    // And the auto-approval breadcrumb that follows.
    const next = fireExecApproval(fake, "auth-2", "grep 401 403", null);
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    expect(await next).toEqual({ decision: "accept" });
    // The refusal path carries user text too.
    const bad = fireExecApproval(fake, "auth-3", "curl unauthorized", [
      "curl",
      "unauthorized",
    ]);
    expectKind(await nextEvent(stream, "approval_request"), "approval_request");
    await session.approve("auth-3", {
      kind: "allow_prefix",
      prefixText: "not authenticated",
    });
    await bad;
    const refused = expectKind(
      await nextEvent(stream, "system_text"),
      "system_text",
    );
    expect(refused.text).toContain("not authenticated");
  });

  // close() answers every parked approval with a "Session closed" JSON-RPC
  // error; an auto-approved request must not be among them.
  it("close() unwinds the parked approval and nothing an auto-approval answered", async () => {
    const { session, it: stream, fake } = await withGrantedPrefix();
    const parked = fireExecApproval(fake, "park-1", "rm -rf sub", null);
    ignoreUnanswered(parked);
    expectKind(await nextEvent(stream, "parked"), "approval_request");
    const resp = fireExecApproval(fake, "leak-1", "rg --files sub", null);
    expectKind(await nextEvent(stream, "system_text"), "system_text");
    expect(await resp).toEqual({ decision: "accept" });
    session.close();
    expect(fake.errorResponses.map((r) => r.id)).toEqual(["park-1"]);
  });
});

// ---------------------------------------------------------------------------
// Auto-declined server requests. v1 can't service these, so each emits a
// breadcrumb and responds with the protocol-correct shape (a wrong response
// shape would break codex's wire). elicitation is the one that returns a value
// rather than a JSON-RPC error, so its response shape is worth freezing.
// ---------------------------------------------------------------------------
describe("CodexSession auto-declined server requests", () => {
  it("mcpServer/elicitation/request -> system_text breadcrumb + decline response", async () => {
    const { fake, it } = await bootstrapped();
    const resp = fake.fireServerRequest({
      id: "elic-1",
      method: "mcpServer/elicitation/request",
      params: {},
    });
    const ev = expectKind(await nextEvent(it, "system_text"), "system_text");
    expect(ev.text).toContain("elicitation");
    expect(await resp).toEqual({ action: "decline" });
  });

  // Codex replaces a JSON-RPC error on item/tool/requestUserInput with empty
  // answers (app-server bespoke_event_handling.rs), so the model never reads
  // the error. Isomux answers each question with a free-form instruction to
  // ask in the chat instead, and adds no chat line: the question itself
  // reaches the chat in the model's reply.
  it("item/tool/requestUserInput -> a free-form answer for every question, no chat line", async () => {
    const { fake, it } = await bootstrapped();
    const options = [
      { label: "Postgres", description: "a" },
      { label: "SQLite", description: "b" },
    ];
    const question = (id: string) => ({
      id,
      header: id,
      question: `question ${id}?`,
      isOther: true,
      isSecret: false,
      options,
    });
    const result = (await fake.fireServerRequest({
      id: "rui-1",
      method: "item/tool/requestUserInput",
      params: {
        threadId: FIXTURE_THREAD_ID,
        turnId: "turn-1",
        itemId: "item-1",
        questions: [question("a"), question("b")],
        isBlocking: true,
        autoResolutionMs: null,
      },
    })) as { answers: Record<string, { answers: string[] }> };
    expect(Object.keys(result.answers).sort()).toEqual(["a", "b"]);
    const labels = options.map((o) => o.label);
    for (const id of ["a", "b"]) {
      const given = result.answers[id].answers;
      expect(given).toHaveLength(1);
      expect(given[0].trim().length).toBeGreaterThan(0);
      // An option label would tell the model the member picked that option.
      expect(labels).not.toContain(given[0]);
    }
    // The request emitted nothing: the next event is the marker.
    fake.fireStderr("marker");
    expect(expectKind(await nextEvent(it, "marker"), "system_text").text).toBe(
      "[codex stderr] marker",
    );
  });

  it("item/tool/requestUserInput with no usable questions -> empty answers, no error", async () => {
    const { fake } = await bootstrapped();
    for (const [n, params] of [
      {},
      { questions: "nope" },
      { questions: [{ header: "no id" }, null] },
    ].entries()) {
      expect(
        await fake.fireServerRequest({
          id: `rui-bad-${n}`,
          method: "item/tool/requestUserInput",
          params,
        }),
      ).toEqual({ answers: {} });
    }
  });
});
