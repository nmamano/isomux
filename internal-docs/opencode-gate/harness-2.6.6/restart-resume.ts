// Task d4f350f0: 2.6 stores a pending wake in the database (session_v2.
// doorbell). Does a replacement server run a lost turn on its own? The server
// is killed right after the prompt's answer ("queued") or while the model
// call runs ("running"), a replacement starts on the same profile, and 20 s
// pass with no request but one that opens the folder. Records call counts and
// event types only. The cases run side by side.
const H = `${import.meta.dir}/../harness-2.1.4`
const { makeProfile, makeRepo, startServer, tapEvents, createSession, writeJson, turnEnded, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const chunk = (delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id: "m", object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
async function runCase(bin: string, name: string, state: string) {
  const port = await freePort()
  let calls = 0
  let hold = false
  Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, async fetch(req) {
    if (new URL(req.url).pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
    const body: any = await req.json()
    if (JSON.stringify(body.messages).includes("LOST_TURN") && body.tools?.length) {
      calls++
      if (hold) await Bun.sleep(60000)
    }
    return new Response(chunk({ role: "assistant", content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  } })
  const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model" } } } }, model: "gate/gate-model", update: "disable" }
  const dir = `${GATE_ROOT}/restart-${name}-${state}-${Date.now()}`
  const p = makeProfile(dir)
  const repo = makeRepo(`${dir}/repo`)
  const s1 = await startServer(p, { bin, config })
  const ses = await createSession(s1, repo)
  const tap1 = await tapEvents(s1, `${dir}/ev1.jsonl`)
  await s1.api("POST", `/api/session/${ses.id}/prompt`, { text: "warm" })
  await tap1.waitFor(turnEnded(ses.id), 60000)
  tap1.close()
  hold = true
  const post = s1.api("POST", `/api/session/${ses.id}/prompt`, { text: "LOST_TURN" }).catch(() => null)
  if (state === "running") {
    const end = Date.now() + 15000
    while (calls === 0 && Date.now() < end) await Bun.sleep(20)
    await Bun.sleep(300)
  } else await post
  process.kill(s1.pid, "SIGKILL")
  await post
  const before = calls
  hold = false
  await Bun.sleep(300)
  const s2 = await startServer(p, { bin, config })
  const tap2 = await tapEvents(s2, `${dir}/ev2.jsonl`)
  await s2.api("GET", `/api/model?location[directory]=${encodeURIComponent(repo)}`)
  await Bun.sleep(20000)
  const out = {
    version: (await s2.api("GET", "/api/info")).body?.version,
    callsBeforeKill: before,
    callsAfterRestart: calls - before,
    executionEvents: tap2.events.filter((e: any) => /^session\.execution\./.test(e.type)).map((e: any) => e.type),
    inboxRows: (await s2.api("GET", `/api/session/${ses.id}/inbox`)).body?.data?.length,
  }
  tap2.close()
  await s2.stop()
  return out
}
const V1 = process.env.GATE_V1_BIN!
const V2 = process.env.GATE_V2_BIN!
const cases = [["old", V1, "queued"], ["old", V1, "running"], ["new", V2, "queued"], ["new", V2, "running"]] as const
const rows = await Promise.all(cases.map(async ([name, bin, state]) => [`${name}/${state}`, await runCase(bin, name, state).catch((e) => ({ error: String(e).slice(0, 300) }))]))
const out = Object.fromEntries(rows)
writeJson(`${GATE_ROOT}/evidence/restart-resume.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
