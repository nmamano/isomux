// Task be6635ff, GitHub #87 probe: does a heavy-context turn stall the server
// (GET /api/info slow or silent, event stream gaps)? Per version: fresh
// profile; a mock model that reads a large file through the read tool STEPS
// times, then streams DELTAS small text deltas. A side loop polls /api/info
// every 100 ms with Isomux's 2 s bound. Records only timings and counts.
import { writeFileSync } from "node:fs"
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startServer, tapEvents, createSession, prompt, turnEnded, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
let warm = true
const STEPS = Number(process.env.STEPS ?? 12), DELTAS = Number(process.env.DELTAS ?? 4000), FILE_MB = Number(process.env.FILE_MB ?? 2), TURNS = Number(process.env.TURNS ?? 3)
const port = await freePort()
let calls = 0
const chunk = (id: string, delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0,
  async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
    const body: any = await req.json()
    const tools = (body.tools ?? []).map((t: any) => t.function?.name ?? t.name)
    const msgs = body.messages ?? []
    const lastUser = msgs.map((m: any) => m.role).lastIndexOf("user")
    const toolMsgs = msgs.slice(lastUser + 1).filter((m: any) => m.role === "tool").length
    calls++
    const id = `m-${calls}`
    const readTool = tools.find((t: string) => t === "read")
    const more = readTool && toolMsgs < STEPS
    const piece = "y".repeat(Number(process.env.DELTA_BYTES ?? 200))
    const stream = new ReadableStream({ async start(c) {
      c.enqueue(new TextEncoder().encode(chunk(id, { role: "assistant" })))
      for (let i = 0; i < DELTAS; i++) { c.enqueue(new TextEncoder().encode(chunk(id, { content: `${i}${piece} ` }))); if (i % 50 === 0) await Bun.sleep(1) }
      if (more) c.enqueue(new TextEncoder().encode(chunk(id, { tool_calls: [{ index: 0, id: `call_${calls}`, type: "function", function: { name: "read", arguments: JSON.stringify({ path: "small.txt" }) } }] }) + chunk(id, {}, "tool_calls") + "data: [DONE]\n\n"))
      else c.enqueue(new TextEncoder().encode(chunk(id, {}, "stop") + "data: [DONE]\n\n"))
      c.close()
    } })
    return new Response(stream, { headers: { "content-type": "text/event-stream" } })
  },
})
const out: any = { STEPS, DELTAS, FILE_MB, TURNS, versions: {} }
for (const [name, bin] of [[versionOf(process.env.GATE_V1_BIN!), process.env.GATE_V1_BIN!], [versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]]) {
  const dir = `${GATE_ROOT}/heavy-${name}-${Date.now()}`
  const p = makeProfile(dir); const repo = makeRepo(`${dir}/repo`)
  const line = "x".repeat(199) + "\n"; writeFileSync(`${repo}/small.txt`, "small\n")
  const s = await startServer(p, { bin, config: { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model", limit: { context: 100000000, output: 64000 } } } } }, model: "gate/gate-model", update: "disable", permission: { "*": "allow" } } })
  const tap = await tapEvents(s, `${dir}/events.jsonl`)
  const ses = await createSession(s, repo)
  const turns: any[] = []
  // A warm-up turn: the first turn in a folder loads its plugins.
  { const t0 = Date.now(); await prompt(s, ses.id, "warm"); for (let w = 0; w < 6000 && !tap.events.find(turnEnded(ses.id)); w++) await Bun.sleep(100); turns.push({ warmup: true, ms: Date.now() - t0, end: tap.events.find(turnEnded(ses.id))?.type }) }
  for (let t = 0; t < TURNS; t++) {
    const lat: number[] = []; let silent = 0; let stop = false
    const poll = (async () => { while (!stop) { const t0 = performance.now(); const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 2000)
      try { const r = await fetch(`${s.base}/api/info`, { headers: { authorization: `Basic ${btoa(`opencode:${s.password}`)}` }, signal: ac.signal }); await r.text() } catch { silent++ } finally { clearTimeout(timer) }
      lat.push(performance.now() - t0); await Bun.sleep(100) } })()
    const nBefore = tap.events.length
    const t0 = Date.now()
    await prompt(s, ses.id, `heavy turn ${t}`)
    let end: any = null
    for (let w = 0; w < 6000 && !end; w++) { end = tap.events.slice(nBefore).find(turnEnded(ses.id)) ?? null; if (!end) await Bun.sleep(100) }
    stop = true; await poll
    const evs = tap.events.slice(nBefore); let maxGap = 0, last = t0
    for (const e of evs) { const at = e.__receivedAt ?? Date.now(); maxGap = Math.max(maxGap, at - last); last = at }
    lat.sort((a, b) => a - b)
    const failure = end?.type === "session.execution.failed" ? end.data?.error?.type : undefined
    turns.push({ failure, turn: t, ms: Date.now() - t0, ended: end?.type ?? "timeout", events: evs.length, infoPolls: lat.length, infoSilent: silent, infoP50: Math.round(lat[Math.floor(lat.length / 2)]), infoP99: Math.round(lat[Math.floor(lat.length * 0.99)]), infoMax: Math.round(lat.at(-1)!), maxEventGapMs: maxGap })
    console.log(name, JSON.stringify(turns.at(-1)))
  }
  const db = Bun.spawnSync(["sh", "-c", `ls -la ${p.data}/opencode/ | grep -E 'db'`]).stdout.toString()
  out.versions[name] = { turns, dbFiles: db.trim().split("\n").map((l: string) => l.split(/\s+/).slice(4).join(" ")) }
  tap.close?.(); await s.stop()
}
writeJson(`${GATE_ROOT}/evidence/heavy-turn-${STEPS}x${FILE_MB}mb-${DELTAS}.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
