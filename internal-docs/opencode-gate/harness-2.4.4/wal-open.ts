// Task be6635ff, GitHub #87 / upstream #64532: how long does a server take to
// answer after a start on a profile whose database has a large WAL?
// Per version and run: make a profile (one turn), stop, grow the WAL by MB,
// start again; time to GET /api/info and to GET /api/session.
import { statSync } from "node:fs"
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startServer, createSession, writeJson, GATE_ROOT, startMock, mockProviderConfig } = await import(`${H}/common.ts`)
const MB = Number(process.env.MB ?? 400), N = Number(process.env.N ?? 3)
const mock = await startMock(`${GATE_ROOT}/wal-mock.log`)
const out: any = { MB, N, runs: [] }
for (const [name, bin] of [[versionOf(process.env.GATE_V1_BIN!), process.env.GATE_V1_BIN!], [versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]]) for (let r = 0; r < N; r++) {
  const dir = `${GATE_ROOT}/wal-${name}-${r}`; const p = makeProfile(dir); const repo = makeRepo(`${dir}/repo`)
  const config = mockProviderConfig(mock)
  let s = await startServer(p, { bin, config }); await createSession(s, repo); await s.stop()
  const db = `${p.data}/opencode/opencode.db`
  const fill = Bun.spawnSync(["python3", "-I", `${import.meta.dir}/wal-fill.py`, db, String(MB)])
  const walMb = Math.round(statSync(`${db}-wal`).size / 1048576)
  const t0 = Date.now()
  s = await startServer(p, { bin, config })
  const healthMs = Date.now() - t0
  const l0 = Date.now(); const list = await s.api("GET", "/api/session", undefined, repo); const listMs = Date.now() - l0
  // A check during the first seconds: does the server answer while it runs?
  const lat: number[] = []
  for (let i = 0; i < 20; i++) { const a = performance.now(); await s.api("GET", "/api/info"); lat.push(Math.round(performance.now() - a)); await Bun.sleep(100) }
  await s.stop()
  const walAfter = (() => { try { return Math.round(statSync(`${db}-wal`).size / 1048576) } catch { return 0 } })()
  const res = { version: name, run: r, fillOut: fill.stdout.toString().trim(), walMbBefore: walMb, healthMs, listStatus: list.status, listMs, infoMaxMs: Math.max(...lat), walMbAfterStop: walAfter }
  out.runs.push(res); console.log(JSON.stringify(res))
  Bun.spawnSync(["rm", "-rf", dir])
}
writeJson(`${GATE_ROOT}/evidence/wal-open.json`, out)
mock.stop(); process.exit(0)
