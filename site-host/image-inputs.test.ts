// The site image's inputs, named in three places, must agree. The Dockerfile
// COPY sources are what the image holds; Dockerfile.dockerignore lets them into
// the build context; the "Key the image inputs" step of site-image.yml hashes
// them to decide whether a push needs a new image. That step runs under
// `bash -e` with no pipefail, so a name missing from its find list does not
// fail the run: the key leaves the file out, a push that changes only that file
// moves the tags to the old image, and the VPS keeps serving stale files.
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROUTES_FILE } from "./server.ts";

const REPO = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(REPO, path), "utf8");

/** The build-context sources of every COPY in site-host/Dockerfile. */
function copySources(): string[] {
  const sources: string[] = [];
  for (const line of read("site-host/Dockerfile").split("\n")) {
    const words = line.trim().split(/\s+/);
    if (words[0] !== "COPY") continue;
    const args = words.slice(1);
    // A COPY --from takes files from another stage, not from the context.
    if (args.some((word) => word.startsWith("--from"))) continue;
    sources.push(...args.filter((word) => !word.startsWith("--")).slice(0, -1));
  }
  return sources;
}

/** The paths that the image key's find command walks. */
function keyedPaths(): string[] {
  const workflow = read(".github/workflows/site-image.yml");
  const step = workflow.indexOf("name: Key the image inputs");
  expect(step).toBeGreaterThan(-1);
  const command = /key=\$\(find (.+?) -type f /.exec(workflow.slice(step));
  expect(command).not.toBeNull();
  return command![1].trim().split(/\s+/);
}

/** The `!` lines of the build context's ignore file, without the `!`. */
function admitted(): string[] {
  return read("site-host/Dockerfile.dockerignore")
    .split("\n")
    .filter((line) => line.startsWith("!"))
    .map((line) => line.slice(1).trim());
}

describe("site image inputs", () => {
  it("the image copies the routes file that the server reads at boot", () => {
    expect(existsSync(join(REPO, ROUTES_FILE))).toBe(true);
    expect(copySources()).toContain(ROUTES_FILE);
  });

  it("the build context admits every COPY source", () => {
    const allow = admitted();
    const sources = copySources();
    expect(sources).toContain(ROUTES_FILE);
    for (const source of sources)
      expect({
        source,
        admitted: allow.some(
          (line) => line === source || line.startsWith(`${source}/`),
        ),
      }).toEqual({ source, admitted: true });
  });

  it("the image copies every file and package that its server imports", () => {
    const sources = copySources();
    const copied = (path: string) =>
      sources.some(
        (source) => path === source || path.startsWith(`${source}/`),
      );
    const scan = new Bun.Transpiler({ loader: "ts" });
    // server.ts loads the middleware and the functions by name.
    const files = [
      "site-host/server.ts",
      "middleware.ts",
      ...new Bun.Glob("api/[!_]*.ts").scanSync(REPO),
    ];
    const packages = new Set<string>();
    for (const file of files)
      for (const { path } of scan.scanImports(read(file))) {
        if (path.startsWith("node:")) continue;
        if (!path.startsWith(".")) {
          const name = /^(?:@[^/]+\/)?[^/]+/.exec(path)![0];
          packages.add(`node_modules/${name}`);
          continue;
        }
        const target = join(dirname(file), path).replace(/(?<!\.ts)$/, ".ts");
        if (!files.includes(target)) files.push(target);
      }
    expect(files).toContain("site-host/blog.ts");
    expect(files).toContain("api/_content-negotiation.ts");
    expect(packages).toContain("node_modules/path-to-regexp-6");
    expect([...files, ...packages].filter((path) => !copied(path))).toEqual([]);
  });

  // Without --in-place the steps work on a copy, and the image would get a site
  // that is not built and has no versions.
  it("the workflow builds, versions and tests the site in place before it keys the image", () => {
    const workflow = Bun.YAML.parse(
      read(".github/workflows/site-image.yml"),
    ) as { jobs: { image: { steps: { id?: string; run?: string }[] } } };
    const { steps } = workflow.jobs.image;
    const tests = steps.findIndex(({ run }) =>
      /^bun run test:site-image --in-place$/.test(run?.trim() ?? ""),
    );
    expect(tests).toBeGreaterThan(-1);
    expect(tests).toBeLessThan(steps.findIndex(({ id }) => id === "key"));
    // One list of the site tests, in the script: a second one goes out of step.
    expect(steps.filter(({ run }) => run?.includes("bun test"))).toEqual([]);
  });

  it("the image key hashes every COPY source and the two build files", () => {
    const sources = copySources();
    expect(sources).toContain(ROUTES_FILE);
    const expected = [
      ...sources,
      "site-host/Dockerfile",
      "site-host/Dockerfile.dockerignore",
    ].sort();
    expect([...keyedPaths()].sort()).toEqual(expected);
    for (const path of expected)
      expect({ path, exists: existsSync(join(REPO, path)) }).toEqual({
        path,
        exists: true,
      });
  });
});
