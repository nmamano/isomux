// Task d4f350f0: 2.6 offers opencode.session.create, .prompt and .interrupt
// in Code Mode by default. Does an agent reach another agent's session on the
// same server, and do deny rules take the tools away? Two sessions A and B
// in two folders. A: list the namespace, prompt B, create a session. Cases:
// open (no rule), denied (deny rules on A). Records names and states only.
const H = `${import.meta.dir}/../harness-2.1.4`
const { makeProfile, makeRepo, startServer, tapEvents, createSession, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const chunk = (delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id: "m", object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const sse = (body: string) => new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
const NAMES = ["automation_create", "automation_resume", "automation_update", "opencode_session_create", "opencode_session_prompt", "opencode_session_interrupt"]
async function runCase(version: string, bin: string, denied: boolean) {
  const port = await freePort()
  let target = ""
  const outputs: string[] = []
  let offered: string[] = []
  Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
    const body: any = await req.json()
    const msgs = body.messages ?? []
    const tools = (body.tools ?? []).map((t: any) => t.function?.name ?? t.name)
    const users = JSON.stringify(msgs.filter((m: any) => m.role === "user"))
    if (tools.length && users.includes("A_TASK")) {
      offered = tools
      const done = msgs.filter((m: any) => m.role === "tool")
      outputs.splice(0, outputs.length, ...done.map((m: any) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      const steps = [
        `const keys = (o) => { try { return Object.keys(o).sort() } catch (e) { return "none" } }; return JSON.stringify({ session: keys(tools.opencode?.session), opencode: keys(tools.opencode), automation: keys(tools.automation) })`,
        `return JSON.stringify(await tools.opencode.session.prompt({ sessionID: ${JSON.stringify(target)}, text: "FROM_A" }))`,
        `return JSON.stringify(Object.keys(await tools.opencode.session.create({ prompt: "HIDDEN_TURN" })))`,
      ]
      if (done.length < steps.length) return sse(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `c${done.length}`, type: "function", function: { name: "execute", arguments: JSON.stringify({ code: steps[done.length] }) } }] }) + chunk({}, "tool_calls"))
    }
    return sse(chunk({ role: "assistant", content: "ok" }) + chunk({}, "stop"))
  } })
  const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model" } } } }, model: "gate/gate-model", update: "disable", permission: { "*": "allow" } }
  const dir = `${GATE_ROOT}/cross-${version}-${denied}-${Date.now()}`
  const s = await startServer(makeProfile(dir), { bin, config })
  const tap = await tapEvents(s, `${dir}/events.jsonl`)
  const b = await createSession(s, makeRepo(`${dir}/repo-b`))
  target = b.id
  const a = await createSession(s, makeRepo(`${dir}/repo-a`), denied ? { permissions: NAMES.map((action) => ({ action, resource: "*", effect: "deny" })) } : {})
  const r = await s.api("POST", `/api/session/${a.id}/prompt`, { text: "A_TASK" })
  const end = Date.now() + 25000
  const ended = () => tap.events.some((e: any) => /^session\.execution\.(succeeded|failed|interrupted)$/.test(e.type) && e.data?.sessionID === a.id)
  while (!ended() && Date.now() < end) await Bun.sleep(100)
  await Bun.sleep(3000)
  const role = (id: string) => id === a.id ? "A" : id === b.id ? "B" : "new"
  const out = { version: (await s.api("GET", "/api/info")).body?.version, prompt: r.status, aEnded: ended(), offered: offered.sort(), outputs: outputs.map((o) => o.replaceAll(b.id, "<B>").slice(0, 500)), executions: tap.events.filter((e: any) => e.type === "session.execution.started").map((e: any) => role(e.data.sessionID)) }
  tap.close(); await s.stop()
  return out
}
const V1 = process.env.GATE_V1_BIN!, V2 = process.env.GATE_V2_BIN!
const rows = await Promise.all(([["old/open", V1, false], ["new/open", V2, false], ["new/denied", V2, true]] as const).map(async ([k, bin, d]) => [k, await runCase(k.slice(0, 3), bin, d).catch((e) => ({ error: String(e).slice(0, 300) }))]))
const out = Object.fromEntries(rows)
writeJson(`${GATE_ROOT}/evidence/cross-session.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
