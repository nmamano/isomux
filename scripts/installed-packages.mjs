import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..");

/** The version bun.lock gives each package at the top of node_modules. */
function lockedVersions(lock) {
  const versions = new Map();
  // One package per line: `    "name": ["resolved-name@version", ...`. An
  // alias resolves to another name, so the version is after the last @.
  for (const [, name, version] of lock.matchAll(
    /^ {4}"([^"]+)": \["[^"]+@([^"@]+)"/gm,
  ))
    versions.set(name, version);
  return versions;
}

function installedVersion(root, name) {
  try {
    const path = join(root, "node_modules", name, "package.json");
    return JSON.parse(readFileSync(path, "utf8")).version;
  } catch {
    return undefined;
  }
}

/**
 * What differs between the installed direct dependencies and bun.lock, with
 * the command that fixes it, or undefined. A rebase brings a new bun.lock but
 * not its packages, and ESLint then finds other things than CI does: its rules
 * come from the packages, and typed rules read the types of every dependency.
 */
export function installedPackagesProblem(root = REPO_ROOT) {
  const { dependencies, devDependencies } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const locked = lockedVersions(readFileSync(join(root, "bun.lock"), "utf8"));
  const differences = Object.keys({ ...dependencies, ...devDependencies })
    .map((name) => ({
      name,
      installed: installedVersion(root, name),
      wanted: locked.get(name),
    }))
    .filter(
      ({ installed, wanted }) => wanted === undefined || installed !== wanted,
    )
    .map(
      ({ name, installed, wanted }) =>
        `  ${name}: installed ${installed ?? "none"}, bun.lock ${wanted ?? "none"}`,
    );
  if (differences.length === 0) return undefined;
  const quotedRoot = `'${root.replaceAll("'", `'\\''`)}'`;
  return [
    "The installed packages differ from bun.lock:",
    ...differences,
    "Install them, then lint again:",
    `  bun install --frozen-lockfile --cwd ${quotedRoot}`,
  ].join("\n");
}

/** Throws the problem of installedPackagesProblem, when there is one. */
export function requireInstalledPackages(root) {
  const problem = installedPackagesProblem(root);
  if (problem !== undefined) throw new Error(problem);
}
