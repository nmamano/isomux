#!/usr/bin/env bun
// The handoff surface, driven in a real browser with the BOX faked.
//
// Its sibling `handoff.e2e.ts` is the real-box driver and stays the primary
// evidence. This one exists because the real box's certificate is subject to
// Let's Encrypt's duplicate-certificate limit (5 per week per name), so the
// dashboard legs cannot always be re-run on demand - and the collection race
// this file pins was found by a real run and must be provable afterwards.
//
// WHAT IS REAL HERE: the store, the signup rows, requests.ts, the projection,
// the key the browser makes, the sweep that opens its install, the invite hold,
// the mint seam, the Next app and a real Chrome. WHAT IS FAKED: the box (it
// keeps the customer's key, and its mint returns a distinct URL per call), the
// payment (a subscription row) and the
// revocation (marked succeeded directly, since proving removal needs a box).
// Nothing about the invite's handling is faked - that is the point.
//
//   bun run --cwd control-plane/web e2e:handoff-local

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { sweepCustomerKeyInstalls } from "../../customer-key.ts";
import { boxHandlers } from "../../handlers.ts";
import { InviteHold } from "../../invite-hold.ts";
import { startMintSeam } from "../../mint-seam.ts";
import { Reporter, type Sink } from "../../report.ts";
import { saveRun, type RunRecord } from "../../run-record.ts";
import { accountForDevSignIn, reserveOffice } from "../../signup.ts";
import { Store } from "../../store.ts";
import { insertSubscription } from "../../stripe/billing-store.ts";
import { databaseUrl } from "../../config.ts";
import { quoteIdentifier } from "../../testing/pg.ts";
import type { Exec, ExecOptions, ExecResult } from "../../ssh.ts";
import { Ticker } from "../../tick.ts";

const PORT = Number(process.env.E2E_PORT ?? 3313);
const SEAM_PORT = Number(process.env.E2E_SEAM_PORT ?? 4319);
const BASE = `http://localhost:${PORT}`;
const WEB_DIR = path.join(import.meta.dir, "..");
const CHROME = "/usr/bin/google-chrome";
const TOKEN = "local-transcript-credential-0123456789abcdef";

const transcript: string[] = [];
function say(line: string): void {
  const safe = line
    .replace(/https?:\/\/\S*\/(?:i|invite)\/\S+/g, "<invite url redacted>")
    .replace(/[A-Za-z0-9_-]{40,}/g, "<credential redacted>");
  transcript.push(safe);
  console.log(safe);
}

function check(label: string, ok: boolean, detail = ""): void {
  say(`${ok ? "OK  " : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

/** A different link every time, so "the resend gave me a new one" is provable
 * without printing either. */
let minted = 0;
class FakeBox implements Exec {
  /** The customer key lines the box holds, as `<algorithm> <blob>`. */
  readonly customerKeys: string[] = [];
  readonly files = new Map<string, string>();

  async run(argv: string[], opts?: ExecOptions): Promise<ExecResult> {
    const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
    const stdin = opts?.stdin ?? "";
    if (argv.includes("/dev/stdin")) {
      this.files.set(argv.at(-1)!, stdin);
      return ok();
    }
    if (stdin.includes("RESULT: customer key installed")) {
      const [, algorithm, blob] = argv.slice(argv.indexOf("--") + 1);
      this.customerKeys.push(`${algorithm} ${blob}`);
      return ok("RESULT: customer key installed\nCUSTOMER-KEY: added\n");
    }
    if (stdin.includes("systemctl show")) {
      const timer = [...this.files].find(([file]) => file.endsWith(".timer"));
      const at = /^OnCalendar=(.*)$/m.exec(timer?.[1] ?? "")?.[1] ?? "";
      return ok(
        "UnitFileState=enabled\nActiveState=active\nPersistent=yes\n" +
          "NextElapseUSecRealtime=later\n" +
          `TimersCalendar={ OnCalendar=${at} ; next_elapse=later }\n`,
      );
    }
    if (stdin.includes("daemon-reload")) return ok();
    minted++;
    return ok(`https://cp1.test.isomux.app/i/local-link-${minted}\n`);
  }
}

async function waitForServer(url: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status > 0) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`${url} never came up`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function textOf(page: Page, testid: string): Promise<string> {
  const node = await page.$(`[data-testid="${testid}"]`);
  return node ? ((await node.textContent()) ?? "").trim() : "";
}

async function waitFor(
  page: Page,
  testid: string,
  ms = 60_000,
): Promise<string> {
  try {
    await page.waitForSelector(`[data-testid="${testid}"]`, { timeout: ms });
  } catch {
    return "";
  }
  return textOf(page, testid);
}

/** waitFor() swallows its timeout, so a page that did not load would surface
 * as a missing element several lines later. Fail at the navigation instead. */
async function openOffice(page: Page, name: string): Promise<void> {
  const res = await page.goto(`${BASE}/office/${name}`);
  if (!res?.ok()) {
    throw new Error(`/office/${name} answered ${res?.status() ?? "nothing"}`);
  }
}

async function collect(page: Page): Promise<string> {
  await page.click('[data-testid="invite-button"]');
  const shown = await waitFor(page, "invite-link");
  if (!shown) return "";
  return (await page.getAttribute('[data-testid="invite-link"]', "href")) ?? "";
}

/** No part of the page is wider than the window, on a computer or a phone. */
async function fits(page: Page, what: string): Promise<void> {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    check(`${what} fits a ${width}px window`, over <= 0, `${over}px over`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

/** Save the server administrator key as the customer does, and wait for the
 * box to have it. */
async function saveKey(page: Page, box: FakeBox): Promise<void> {
  await page.waitForSelector(".key-download:not([disabled])");
  check(
    "a serving office with no key offers no invite and no removal",
    !(await page.$('[data-testid="invite-button"]')) &&
      !(await page.$('[data-testid="revoke-button"]')),
  );
  check(
    "the private key is absent until the customer asks for it",
    !(await page.content()).includes("OPENSSH PRIVATE KEY"),
  );
  check(
    "the key cannot be sent before the customer says it is saved",
    await page.locator('[data-testid="server-key-save"]').isDisabled(),
  );
  await page.click(".key-copy");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const downloading = page.waitForEvent("download");
  await page.click(".key-download");
  const file = await (await downloading).path();
  check(
    "copy and download give the same private key",
    copied.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----") &&
      fs.readFileSync(file, "utf8") === copied,
  );
  await page.click(".key-reveal");
  await fits(page, "the key card with the private key shown");
  await page.click(".key-confirm input");
  const sending = page.waitForRequest(`${BASE}/api/server-key`);
  await page.click('[data-testid="server-key-save"]');
  const sent = (await sending).postData() ?? "";
  check(
    "the browser sends the public half only",
    sent.includes("ssh-ed25519 ") && !sent.includes("PRIVATE KEY"),
  );
  check(
    "the invite opens once the key is on the server",
    (await waitFor(page, "invite-button")) !== "",
  );
  const keyFile = path.join(path.dirname(file), "browser-key");
  fs.writeFileSync(keyFile, copied, { mode: 0o600 });
  const derived = Bun.spawnSync(["ssh-keygen", "-y", "-f", keyFile]);
  fs.rmSync(keyFile, { force: true });
  check(
    "the box holds the public half of the saved file, and nothing else",
    derived.exitCode === 0 &&
      box.customerKeys.join("|") ===
        derived.stdout.toString().trim().split(" ").slice(0, 2).join(" "),
  );
  await page.reload();
  await waitFor(page, "server-key");
  await fits(page, "the office page with the key done");
  check(
    "a reload shows the key as done and offers no second one",
    (await page.getAttribute(
      '[data-testid="server-key"]',
      "data-key-state",
    )) === "installed" && !(await page.$(".server-key-box")),
  );
}

async function succeed(
  store: Store,
  instanceId: string,
  kind: string,
): Promise<void> {
  const op = await store.enqueue({
    id: `op-${kind}-${await store.nextSeq("audit")}`,
    instance_id: instanceId,
    kind,
    inactivity_deadline_at: 0,
    absolute_deadline_at: 0,
  });
  const leased = (await store.tryLease(
    op.id,
    op.version,
    "seed",
    0,
    Date.now(),
  ))!;
  await store.casOperation(
    { id: leased.id, version: leased.version, holder: "seed" },
    { status: "succeeded" },
  );
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cp4b-local-"));
  const db = databaseUrl();
  const store = await Store.open(db);
  say("# slice 4b local transcript: the handoff surface with the box faked");
  say(`database: ${store.describe()}`);

  const account = await accountForDevSignIn(store, "local@example.com");
  const reserved = await reserveOffice(store, {
    accountId: account.id,
    officeName: "cp1",
    plan: "office",
  });
  if (!reserved.ok) throw new Error(reserved.reason);
  const instanceId = reserved.reservation.instance_id;

  const rec: RunRecord = {
    runId: "run-local",
    state: "reachable",
    host: "cp1.test.isomux.app",
    instanceId: "999999999",
    ipv4: "203.0.113.10",
    loginUser: "root",
    privateKeyPath: path.join(dir, "key"),
    publicKeyPath: path.join(dir, "key.pub"),
    algorithm: "ssh-ed25519",
    blob: "AAAAC3NzaC1lZDI1NTE5AAAAILOCALBLOB",
    knownHostsFile: path.join(dir, "known_hosts"),
  };
  saveRun(dir, rec);
  const instance = (await store.getInstance(instanceId))!;
  await store.casInstance(instance.id, instance.version, {
    run_id: "run-local",
    service_state: "live",
  });
  const asset = (await store.assetForInstance(instanceId))!;
  await store.casAsset(asset.id, asset.version, {
    // An obviously synthetic provider id: nothing in this file may act on a
    // real box, and the seed-instance helper's rule applies here too.
    provider_id: "999999999",
    ipv4: "203.0.113.10",
    asset_state: "active",
  });
  await succeed(store, instanceId, "create_instance");
  await succeed(store, instanceId, "first_contact");
  await succeed(store, instanceId, "arm_revocation");
  await succeed(store, instanceId, "verify_https");
  await store.tx(() =>
    insertSubscription(store, {
      id: "sub_handoff_local",
      account_id: account.id,
      instance_id: instanceId,
      stripe_customer_id: "cus_handoff_local",
      status: "active",
      current_period_end: null,
      cancel_at_period_end: 0,
      ended_at: null,
      canceled_at: null,
      cancellation_reason: null,
      discount_percent_off: null,
      discount_coupon_id: null,
      discount_ends_at: null,
      ever_full_discount: 0,
      latest_invoice_id: null,
      payment_failures: 0,
      exhaustion_observed_at: null,
      coupon_grace_until: null,
      episode_id: null,
      last_event_id: null,
      last_event_created: null,
    }),
  );

  // A second office pins the origin exception: an adopted office can already
  // have a signed-in owner, so requiring this dashboard to mint a new invite
  // would turn a safety gate into compulsory credential rotation.
  const adoptedAccount = await accountForDevSignIn(
    store,
    "adopted@example.com",
  );
  const adoptedReserved = await reserveOffice(store, {
    accountId: adoptedAccount.id,
    officeName: "cp2",
    plan: "office",
  });
  if (!adoptedReserved.ok) throw new Error(adoptedReserved.reason);
  const adoptedInstanceId = adoptedReserved.reservation.instance_id;
  const adoptedRun: RunRecord = {
    ...rec,
    runId: "run-local-adopted",
    host: "cp2.test.isomux.app",
    instanceId: "999999998",
  };
  saveRun(dir, adoptedRun);
  const adoptedInstance = (await store.getInstance(adoptedInstanceId))!;
  await store.casInstance(adoptedInstance.id, adoptedInstance.version, {
    run_id: adoptedRun.runId,
    service_state: "live",
    customer_ssh_key_fingerprint: "SHA256:adopted",
    ssh_login_user: "root",
  });
  const adoptedAsset = (await store.assetForInstance(adoptedInstanceId))!;
  await store.casAsset(adoptedAsset.id, adoptedAsset.version, {
    provider_id: adoptedRun.instanceId,
    ipv4: adoptedRun.ipv4,
    asset_state: "active",
  });
  await succeed(store, adoptedInstanceId, "first_contact");
  await succeed(store, adoptedInstanceId, "verify_https");

  const hold = new InviteHold();
  const lines: string[] = [];
  const sink: Sink = { out: (l) => lines.push(l), err: (l) => lines.push(l) };
  const reporter = new Reporter(sink);
  const box = new FakeBox();
  const ticker = new Ticker({
    store,
    handlers: boxHandlers({
      exec: box,
      reporter,
      runsDir: dir,
      keysDir: dir,
      deliver: hold,
    }),
    report: (l) => lines.push(l),
  });
  const seam = startMintSeam({ store, hold, token: TOKEN, port: SEAM_PORT });
  // The provisioner's loop, in miniature: the same Ticker the real one runs.
  let ticking = true;
  const loop = (async () => {
    while (ticking) {
      await sweepCustomerKeyInstalls(store, (kind) => ticker.handles(kind));
      await ticker.once();
      await new Promise((r) => setTimeout(r, 500));
    }
  })();

  // Under Node, not `bun --bun`: see the same spawn in lifecycle.e2e.ts.
  const server = Bun.spawn(
    ["node", "node_modules/.bin/next", "dev", "-p", String(PORT)],
    {
      cwd: WEB_DIR,
      env: {
        ...process.env,
        CONTROL_PLANE_DB: db,
        CONTROL_PLANE_DEV_AUTH: "1",
        NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH: "1",
        AUTH_SECRET: "slice-4b-local-secret",
        AUTH_URL: BASE,
        NEXTAUTH_URL: BASE,
        CONTROL_PLANE_MINT_URL: `http://127.0.0.1:${seam.port}`,
        CONTROL_PLANE_MINT_TOKEN: TOKEN,
      },
      stdout: "ignore",
      stderr: "inherit",
    },
  );

  let browser: Browser | null = null;
  try {
    await waitForServer(`${BASE}/signin`);
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext();
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: BASE,
    });
    const page = await context.newPage();
    await page.goto(`${BASE}/signin`);
    await page.fill('[data-testid="dev-email"]', "local@example.com");
    await page.click('[data-testid="dev-submit"]');
    await page.waitForURL(`${BASE}/`, { timeout: 20_000 });
    await openOffice(page, reserved.reservation.name);
    await saveKey(page, box);
    await waitFor(page, "revoke-button");

    check("nothing minted before the customer asked", minted === 0);
    say(`access: ${await textOf(page, "access-window")}`);
    say(`nag: ${await textOf(page, "handoff-nag")}`);
    check(
      "an ordinary office requires an invite before confirmation",
      await page.$eval(
        '[data-testid="signed-in-confirmation"]',
        (checkbox) => (checkbox as HTMLInputElement).disabled,
      ),
    );
    check(
      "revocation stays gated before an invite",
      await page.$eval(
        '[data-testid="revoke-button"]',
        (button) => (button as HTMLButtonElement).disabled,
      ),
    );

    const first = await collect(page);
    check("the first invite was shown", first.length > 0);
    check("exactly one mint happened", minted === 1, `${minted}`);
    check(
      "the owner invite opens in a new tab",
      (await page.getAttribute('[data-testid="invite-link"]', "target")) ===
        "_blank",
    );
    await page.reload();
    await waitFor(page, "handoff");
    check(
      "the invite mint enables signed-in confirmation",
      !(await page.$eval(
        '[data-testid="signed-in-confirmation"]',
        (checkbox) => (checkbox as HTMLInputElement).disabled,
      )),
    );
    await page.click('[data-testid="signed-in-confirmation"]');
    check(
      "signed-in confirmation enables revocation",
      !(await page.$eval(
        '[data-testid="revoke-button"]',
        (button) => (button as HTMLButtonElement).disabled,
      )),
    );
    await page.click('[data-testid="signed-in-confirmation"]');
    check(
      "clearing signed-in confirmation disables revocation again",
      await page.$eval(
        '[data-testid="revoke-button"]',
        (button) => (button as HTMLButtonElement).disabled,
      ),
    );
    check(
      "the handoff remains a three-step ordered flow",
      (await page.$$(".handoff-steps > li")).length === 3,
    );

    const adoptedPage = await browser.newPage();
    await adoptedPage.goto(`${BASE}/signin`);
    await adoptedPage.fill('[data-testid="dev-email"]', "adopted@example.com");
    await adoptedPage.click('[data-testid="dev-submit"]');
    await adoptedPage.waitForURL(`${BASE}/`, { timeout: 20_000 });
    await openOffice(adoptedPage, adoptedReserved.reservation.name);
    await waitFor(adoptedPage, "revoke-button");
    check(
      "an adopted office can confirm without minting a new invite",
      !(await adoptedPage.$eval(
        '[data-testid="signed-in-confirmation"]',
        (checkbox) => (checkbox as HTMLInputElement).disabled,
      )),
    );
    await adoptedPage.click('[data-testid="signed-in-confirmation"]');
    check(
      "signed-in confirmation enables adopted-office revocation",
      !(await adoptedPage.$eval(
        '[data-testid="revoke-button"]',
        (button) => (button as HTMLButtonElement).disabled,
      )),
    );
    await adoptedPage.close();

    check(
      "a reload does not show it again",
      !(await page.$('[data-testid="invite-shown"]')),
    );
    check(
      "reload guidance says the one-time link is no longer kept",
      (await textOf(page, "sign-in-guidance")).includes("shown once"),
    );

    // THE REGRESSION THIS FILE EXISTS FOR. The resend must collect the link
    // ITS OWN request minted, not the one the projection still describes.
    const second = await collect(page);
    check("the resend was shown a link", second.length > 0);
    check("and it is a different link", !!second && second !== first);
    check("two mints happened in total", minted === 2, `${minted}`);
    say(`resend caveat: ${await textOf(page, "resend-caveat")}`);

    // The seam refuses a second collection of the same one.
    const opId = (await store.operationsFor(instanceId))
      .filter((o) => o.kind === "mint_invite")
      .map((o) => o.id)
      .pop()!;
    const again = await fetch(`http://127.0.0.1:${seam.port}/internal/invite`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        accountId: account.id,
        instanceId,
        operationId: opId,
      }),
    });
    const body = (await again.json()) as { status?: string };
    say(`collecting the same invite twice: ${body.status}`);
    check(
      "a collected invite cannot be collected again",
      body.status === "expired_or_lost",
    );

    // ---- the window closes
    await succeed(store, instanceId, "revoke_access");
    await page.reload();
    await waitFor(page, "handoff");
    say(`access after revocation: ${await textOf(page, "revocation-state")}`);
    say(`closed-window copy: ${await textOf(page, "invite-closed")}`);
    check(
      "the page says our key is gone",
      (await textOf(page, "revocation-state")).includes("no longer has a key"),
    );
    check(
      "the invite button is gone rather than shown and broken",
      !(await page.$('[data-testid="invite-button"]')),
    );
    check(
      "the nag is gone once the handoff is done",
      !(await textOf(page, "handoff-nag")),
    );
    check(
      "closed handoff does not promise another sign-in link",
      !(await page.$('[data-testid="sign-in-guidance"]')),
    );

    const closed = await fetch(
      `http://127.0.0.1:${seam.port}/internal/invite`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          accountId: account.id,
          instanceId,
          operationId: opId,
        }),
      },
    );
    const closedBody = (await closed.json()) as { status?: string };
    say(`seam answer after the window closed: ${closedBody.status}`);
    check(
      "the seam refuses after the window closes",
      closedBody.status === "window_closed",
    );

    // Nothing anywhere durable carries a link. The database is a server now,
    // so this asks it for every value in every table rather than reading a
    // file: same question, and the same one invite-persistence.test.ts pins
    // with a positive control.
    const dump = (
      await Promise.all(
        (
          await store.sqlAll<{ tablename: string }>(
            "select tablename from pg_tables where schemaname = current_schema()",
          )
        ).map(async ({ tablename }) =>
          (
            await store.sqlAll<{ row: string }>(
              `select t::text as row from ${quoteIdentifier(tablename)} t`,
            )
          )
            .map((r) => r.row)
            .join("\n"),
        ),
      )
    ).join("\n");
    check(
      "no invite anywhere in the database",
      !/https?:\/\/\S*\/i\/local-link/.test(dump),
    );
    check(
      "no invite in the provisioner's own output",
      !/local-link/.test(lines.join("\n")),
    );
  } finally {
    ticking = false;
    await loop;
    if (browser) await browser.close();
    server.kill();
    await seam.stop();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  say("");
  say(`# ${transcript.length} lines, no invite material above`);
}

await main();
