// Which candidate commit has a green Build on main, read from GitHub's API.
// auto-deploy.sh runs it inside the deployed provisioner image, so the host
// needs no JavaScript runtime. Node built-ins only.
//
//   bun build-runs.ts <api base> <owner/repo> <sha>...   (newest first)
//
// Prints the first given sha whose Build is green, or `none`. Green: the newest
// run (highest run_number) of build.yml for a push to main with that head_sha
// is completed with conclusion success; the API reports a rerun's latest
// attempt. It reads pages of 100 runs, newest first, and stops after the first
// page on which a candidate is green, or after three pages; a candidate whose
// run is not among them counts as not green. auto-deploy.sh passes the
// deployed commit last: its run is green and recent, so a tick that waits for
// a Build reads one page.
//
// The early stop takes the API's order (newest run first) as given. Were a
// newer candidate's run listed on a later page than an older green one, this
// prints the older commit, and the next tick finds the newer one: one tick
// late, never a commit that is not green.
//
// With ISOMUX_HOSTED_GITHUB_TOKEN set and not empty, every request carries it
// as a bearer token (GitHub's limit is then 5,000 requests an hour, not 60 for
// the host's IP address). It comes in the environment, never as an argument.
//
// Exit 3 when GitHub's quota is used up (403 or 429 with no requests left and
// a reset time): stdout is `limited <reset time, UTC>`. Exit 1 on a failed
// request, any other status than 200, or an answer that does not have the
// expected shape. Nothing is printed to stdout then.

const PAGES = 3;
const PER_PAGE = 100;
const TIMEOUT_MS = 20_000;

interface Run {
  sha: string;
  number: number;
  green: boolean;
}

function fail(message: string): never {
  console.error(`build-runs: ${message}`);
  process.exit(1);
}

// The reset time of a used-up quota, as %FT%TZ, or null when the answer is not
// one.
function quotaReset(response: Response): string | null {
  if (response.status !== 403 && response.status !== 429) return null;
  if (response.headers.get("x-ratelimit-remaining") !== "0") return null;
  const reset = response.headers.get("x-ratelimit-reset") ?? "";
  if (!/^[1-9]\d{0,11}$/.test(reset)) return null;
  return new Date(Number(reset) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function limited(reset: string): never {
  console.error(`build-runs: GitHub rate limit, resets at ${reset}`);
  console.log(`limited ${reset}`);
  process.exit(3);
}

function runsOf(body: unknown): Run[] {
  const list = (body as { workflow_runs?: unknown })?.workflow_runs;
  if (!Array.isArray(list)) fail("the answer has no workflow_runs list");
  return list.map((raw: unknown) => {
    const run = raw as Record<string, unknown>;
    const sha = run.head_sha;
    const number = run.run_number;
    const { status, conclusion } = run;
    if (
      typeof sha !== "string" ||
      !/^[0-9a-f]{40}$/.test(sha) ||
      typeof number !== "number" ||
      !Number.isSafeInteger(number) ||
      typeof status !== "string" ||
      (conclusion !== null && typeof conclusion !== "string")
    ) {
      fail("a run does not have the expected fields");
    }
    return {
      sha,
      number,
      green: status === "completed" && conclusion === "success",
    };
  });
}

export async function newestGreen(
  api: string,
  repo: string,
  candidates: readonly string[],
  token = "",
): Promise<string> {
  const newest = new Map<string, Run>();
  const green = () => candidates.find((sha) => newest.get(sha)?.green);
  for (let page = 1; page <= PAGES; page++) {
    const url =
      `${api}/repos/${repo}/actions/workflows/build.yml/runs` +
      `?branch=main&event=push&per_page=${PER_PAGE}&page=${page}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "isomux-hosted-auto-deploy",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "error",
      });
    } catch (error) {
      fail(`the request failed (${(error as Error).name})`);
    }
    const reset = quotaReset(response);
    if (reset) limited(reset);
    if (response.status === 401 && token)
      fail("the API refused the token (401)");
    if (response.status !== 200) fail(`the API answered ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      fail("the answer is not JSON");
    }
    const runs = runsOf(body);
    for (const run of runs) {
      const seen = newest.get(run.sha);
      if (!seen || run.number > seen.number) newest.set(run.sha, run);
    }
    if (runs.length < PER_PAGE || green()) break;
  }
  return green() ?? "none";
}

if (import.meta.main) {
  const [api, repo, ...candidates] = process.argv.slice(2);
  if (
    !api ||
    !/^https?:\/\/[^\s/]+(:\d+)?$/.test(api) ||
    !repo ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    candidates.length === 0 ||
    !candidates.every((sha) => /^[0-9a-f]{40}$/.test(sha))
  ) {
    fail("usage: build-runs.ts <api base> <owner/repo> <sha>...");
  }
  console.log(
    await newestGreen(
      api,
      repo,
      candidates,
      process.env.ISOMUX_HOSTED_GITHUB_TOKEN ?? "",
    ),
  );
}
