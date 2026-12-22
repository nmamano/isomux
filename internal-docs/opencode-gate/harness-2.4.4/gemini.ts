// Task be6635ff: why does the google provider send no request on 2.4.4 in
// the supervisor's GEMINI_API_KEY case? Raw server, fake Google endpoint.
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startServer, tapEvents, createSession, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const port = await freePort(); const seen: string[] = []
Bun.serve({ hostname: "127.0.0.1", port, fetch(req) { seen.push(new URL(req.url).pathname); return Response.json({ error: { code: 400, message: "probe", status: "INVALID_ARGUMENT" } }, { status: 400 }) } })
for (const [name, bin] of [[versionOf(process.env.GATE_V1_BIN!), process.env.GATE_V1_BIN!], [versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]]) {
  seen.length = 0
  const dir = `${GATE_ROOT}/gemini-${name}-${Date.now()}`; const p = makeProfile(dir); const repo = makeRepo(`${dir}/repo`)
  const s = await startServer(p, { bin, config: { providers: { google: { settings: { baseURL: `http://127.0.0.1:${port}/v1beta` } } }, update: "disable" }, env: { GEMINI_API_KEY: "gem-probe-key" } })
  const tap = await tapEvents(s, `${dir}/ev.jsonl`)
  await Bun.sleep(4000)
  const models = await s.api("GET", "/api/model", undefined, repo)
  const g = (models.body?.data ?? []).filter((m: any) => (m.providerID ?? m.provider?.id) === "google").map((m: any) => m.id)
  const ses = await createSession(s, repo)
  const set = await s.api("POST", `/api/session/${ses.id}/model`, { model: { providerID: "google", id: "gemini-4-neon" } })
  const pr = await s.api("POST", `/api/session/${ses.id}/prompt`, { text: "Say hi." })
  await Bun.sleep(8000)
  const errs = tap.events.filter((e: any) => e.data?.sessionID === ses.id && /failed|error/.test(e.type)).map((e: any) => ({ type: e.type, err: JSON.stringify(e.data?.error ?? e.data).slice(0, 300) }))
  console.log(name, JSON.stringify({ googleModels: g.length, hasNeon: g.includes("gemini-4-neon"), sample: g.slice(0, 5), setModel: set.status, prompt: pr.status, paths: seen, errs }))
  tap.close(); await s.stop()
}
process.exit(0)
