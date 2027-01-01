// Task 47c59869: the effort "persistent" adds hidden reminder messages to a
// session at each step. 2.6.7 does it on every provider, 2.6.6 on "openai"
// only. Does Isomux's real backend show one, end the turn, and see no turn of
// OpenCode's own after it? Per provider: one turn on "persistent" with a tool
// step, then one on "high", which takes the budget back, then a "persistent"
// turn that a Stop ends while the model still answers. 8 s of watching follow
// each of the last two.
// The model is a mock. Runs the pinned binary of node_modules, so start it
// once per pin, from the repository root (the preload gives it a scratch
// state folder):
//   GATE_ROOT=... bun test ./internal-docs/opencode-gate/harness-2.6.7/persistent-turn.ts
import { expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createOpenCodeBackend } from "../../../server/backends/opencode/adapter.ts"
import { OPENCODE_CLI_VERSION } from "../../../server/backends/opencode/runtime.ts"
import { OpenCodeSupervisor } from "../../../server/backends/opencode/supervisor.ts"
import { OPENCODE_LIVE_MODELS_CATALOG, openCodeLiveConfig, openCodeLiveLaunchEnv, openCodeMockProvider } from "../../../server/test-support/opencode-live-config.ts"

const ROOT = process.env.GATE_ROOT!
// Words of OpenCode's reminders and of its standing instruction.
const REMINDER = /time budget|current_time_reminder|task deadline|deadline no longer apply|persistent_mode/

test("persistent turns through the Isomux backend", async () => {
  const dir = join(ROOT, `persistent-${OPENCODE_CLI_VERSION}-${Date.now()}`)
  mkdirSync(join(dir, "repo"), { recursive: true })
  const bodies: string[] = []
  let held = 0, dropped = 0
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 })
    const text = await request.text()
    bodies.push(text)
    const messages = JSON.parse(text).messages as any[]
    const lastPrompt = messages.findLastIndex((m) => m.role === "user" && JSON.stringify(m.content).includes("PROBE"))
    const wantsTool = JSON.stringify(messages[lastPrompt]?.content ?? "").includes("PROBE_TOOL") && !messages.slice(lastPrompt).some((m) => m.role === "tool")
    const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "gate", object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    // Holds the answer open until OpenCode drops the request.
    if (JSON.stringify(messages[lastPrompt]?.content ?? "").includes("PROBE_HANG")) {
      held++
      request.signal.addEventListener("abort", () => dropped++)
      return new Response(new ReadableStream({ start: (c) => c.enqueue(chunk({ role: "assistant", content: "PROBE partial" })) }), { headers: { "content-type": "text/event-stream" } })
    }
    const reply = wantsTool
      ? chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${bodies.length}`, type: "function", function: { name: "shell", arguments: JSON.stringify({ command: "sleep 1.5; echo step-done" }) } }] }) + chunk({}, "tool_calls")
      : chunk({ role: "assistant", content: "PROBE reply." }) + chunk({}, "stop")
    return new Response(reply + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  } })
  const provider = openCodeMockProvider(`http://127.0.0.1:${mock.port}/v1`, { modelConfig: { limit: { context: 100000, output: 10000 }, variants: [{ id: "high", settings: { reasoningEffort: "high" } }, { id: "persistent", settings: { reasoningEffort: "disabled" } }] } })
  const supervisor = new OpenCodeSupervisor({ profileDir: join(dir, "profile"), serverCwd: dir, idleShutdownMs: 100, launchEnv: openCodeLiveLaunchEnv(join(dir, "profile")), modelsCatalog: OPENCODE_LIVE_MODELS_CATALOG, config: openCodeLiveConfig("gate/gate-model", { gate: provider, openai: provider }) })
  const backend = createOpenCodeBackend({ supervisor })
  async function runCase(name: string) {
    const cwd = join(dir, "repo", name)
    mkdirSync(cwd)
    const before = bodies.length
    held = dropped = 0
    const turn = async (sessionId: string | null, effort: "persistent" | "high", text: string, watchMs: number, stop = false) => {
      const options = { agentId: `agent-probe-${name}`, cwd, systemPrompt: "test", modelFamily: `${name}/gate-model`, effort, permissionMode: "bypassPermissions" as const, interactive: true }
      const session = sessionId ? backend.resumeSession(sessionId, options) : backend.createSession(options)
      const events: any[] = []
      const ended = Promise.withResolvers<void>()
      const read = (async () => { for await (const event of session.stream()) { events.push(event); if (event.kind === "turn_completed") ended.resolve() } })().catch((e) => events.push({ kind: "stream_error", error: String(e) }))
      const heldBefore = held
      await session.send(text)
      if (stop) {
        for (let i = 0; i < 100 && held === heldBefore; i++) await Bun.sleep(100)
        await Bun.sleep(500)
        await session.abort()
      }
      await Promise.race([ended.promise, Bun.sleep(30_000)])
      const atEnd = events.length
      await Bun.sleep(watchMs)
      session.close()
      await Promise.race([read, Bun.sleep(1000)])
      return {
        id: events.find((e) => e.kind === "system_init")?.sessionId ?? sessionId,
        kinds: events.slice(0, atEnd).map((e) => e.kind),
        status: events.find((e) => e.kind === "turn_completed")?.status ?? "none",
        text: events.filter((e) => e.kind === "assistant_text").map((e) => e.text),
        reminderInChat: REMINDER.test(JSON.stringify(events)),
        eventsAfterEnd: events.slice(atEnd).map((e) => e.kind),
      }
    }
    const first = await turn(null, "persistent", "PROBE_TOOL first", 2000)
    const second = await turn(first.id, "high", "PROBE second", 8000)
    const stopped = await turn(first.id, "persistent", "PROBE_HANG third", 8000, true)
    const history = await backend.getSessionMessages(first.id, cwd)
    const requests = bodies.slice(before)
    const show = ({ id: _id, ...rest }: typeof first) => rest
    return {
      remindersSentToModel: requests.map((b) => REMINDER.test(JSON.stringify(JSON.parse(b).messages))),
      persistentTurn: show(first), nextTurn: show(second), stoppedTurn: show(stopped), modelRequestsAfterStop: held - 1, droppedByOpenCode: dropped,
      historyRoles: history.map((m: any) => m.role), reminderInHistory: REMINDER.test(JSON.stringify(history)),
    }
  }
  const out: Record<string, unknown> = {}
  try {
    // One after the other: the mock's request list is shared.
    for (const name of ["gate", "openai"]) out[name] = await runCase(name)
  } finally {
    await supervisor.shutdown()
    mock.stop(true)
    mkdirSync(join(ROOT, "evidence"), { recursive: true })
    writeFileSync(join(ROOT, "evidence", `persistent-turn-${OPENCODE_CLI_VERSION}.json`), JSON.stringify({ version: OPENCODE_CLI_VERSION, ...out }, null, 2) + "\n")
  }
  expect(Object.keys(out)).toEqual(["gate", "openai"])
}, 110_000)
