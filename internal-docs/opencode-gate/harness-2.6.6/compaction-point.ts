// Task d4f350f0: at which conversation size does 2.6.6 compact by itself, for
// the capped windows of 2.6? Automatic handoff must come before it. A mock
// model reports a first reply of a given size; the case records if the next
// prompt starts a compaction. Each window runs 1,000 tokens below the point of
// calculateCeiling (core/src/session/compaction.ts) and at it, side by side
// on one server.
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startServer, tapEvents, createSession, prompt, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const MODELS: Record<string, { limit: Record<string, number>; point: number }> = {
  "claude-capped": { limit: { context: 432_000, output: 128_000 }, point: 367_200 },
  "gpt-new-capped": { limit: { context: 628_000, input: 500_000, output: 128_000 }, point: 425_000 },
  "gpt-old-capped": { limit: { context: 400_000, input: 272_000, output: 128_000 }, point: 231_200 },
}
const chunk = (delta: any, finish: string | null = null, usage?: any) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
const port = await freePort()
Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, async fetch(req) {
  if (new URL(req.url).pathname === "/v1/models") return Response.json({ object: "list", data: Object.keys(MODELS).map((id) => ({ id, object: "model" })) })
  const body: any = await req.json()
  const size = Number(JSON.stringify(body.messages ?? []).match(/SIZE_(\d+)/)?.[1] ?? 100)
  const usage = { prompt_tokens: size - 10, completion_tokens: 10, total_tokens: size }
  return new Response(chunk({ role: "assistant", content: "ok" }) + chunk({}, "stop", usage) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
} })
const bin = process.env.GATE_V2_BIN!
const dir = `${GATE_ROOT}/compaction-${Date.now()}`
const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, { name: id, limit: m.limit }])) } }, model: "gate/claude-capped", update: "disable", permission: { "*": "allow" } }
const s = await startServer(makeProfile(dir), { bin, config })
const tap = await tapEvents(s, `${dir}/events.jsonl`)
const results = Object.fromEntries((await Promise.all(Object.entries(MODELS).flatMap(([id, m]) => [m.point - 1000, m.point].map(async (size) => {
  const ses = await createSession(s, makeRepo(`${dir}/repo-${id}-${size}`))
  const set = await s.api("POST", `/api/session/${ses.id}/model`, { model: { providerID: "gate", id } })
  const ends = () => tap.events.filter((e: any) => e.type?.startsWith("session.execution.") && e.type !== "session.execution.started" && e.data?.sessionID === ses.id).length
  const until = async (n: number) => { const end = Date.now() + 20_000; while (ends() < n && Date.now() < end) await Bun.sleep(50); return ends() >= n }
  await prompt(s, ses.id, `SIZE_${size}`)
  const first = await until(1)
  const before = tap.events.length
  await prompt(s, ses.id, "next")
  const second = await until(2)
  const own = tap.events.slice(before).filter((e: any) => e.data?.sessionID === ses.id)
  return [`${id}/${size}`, { limit: m.limit, modelSet: set.status, turnsEnded: first && second, compactionStarted: own.some((e: any) => e.type === "session.compaction.started") }]
})))) as any)
await s.stop()
const out = { version: versionOf(bin), results }
writeJson(`${GATE_ROOT}/evidence/compaction-point.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
