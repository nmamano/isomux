// A container program (docker, podman and the programs that take their
// mount options) writes the host folder a mount names (task a28a1539). The
// source of each -v / --volume / --mount value, the device of a volume bound
// to a host folder and the dest of a build output are write targets with
// the folder rule: a folder that holds office state is refused. Named
// volumes and read-only mounts pass. These commands are classified only;
// none of them run.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { homedir, tmpdir } from "os";
import { basename, dirname, join } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

// A folder that holds office state. The tests' state root is below /tmp, so
// /tmp holds it too: safe rows use a fresh project folder, never /tmp.
const above = dirname(STATE_ROOT);
// A project folder: no protected path is in it or above it.
const repo = mkdtempSync(join(tmpdir(), "safety-mounts-"));
mkdirSync(join(repo, "src"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const atRepo: PolicyContext = { cwd: repo };
const atHome: PolicyContext = { cwd: homedir() };
const belowAbove: PolicyContext = { cwd: join(above, "sub") };

function decide(command: string, context: PolicyContext = atRepo) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// A refusal, and the fixed line it shows, if any, passes.
function refused(command: string, context: PolicyContext = atRepo) {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  if (result.fix !== undefined) {
    expect(result.reason).toContain(result.fix);
    expect(decide(result.fix, context).decision).toBe("allow");
  }
  return result;
}

// The reason paragraph of a refusal.
const reason = (command: string, context: PolicyContext = atRepo) =>
  refused(command, context).reason.split("\n\n")[1];

// The folder rule's refusal of the literal folder `above`.
const folderRefusal = () => reason(`prog ${above}`);

describe("the source of a bind mount is a write target", () => {
  // Each row is allowed on main: the mount word read as one path, SRC:DST.
  // The reason is the folder rule on the source itself.
  it.each([
    // The task's line.
    `docker run -v ${above}:/w img sh -c 'touch /w/.isomux/x'`,
    // Each spelling of the option.
    `docker run -v ${above}:/w img`,
    `docker run -v${above}:/w img`,
    `docker run -v=${above}:/w img`,
    `docker run -itv ${above}:/w img`,
    `docker run -itv${above}:/w img`,
    `docker run -itv=${above}:/w img`,
    `docker run --volume ${above}:/w img`,
    `docker run --volume=${above}:/w img`,
    `docker run --mount type=bind,source=${above},target=/w img`,
    `docker run --mount=type=bind,src=${above},dst=/w img`,
    `docker run --mount "type=bind,source=${above},target=/w" img`,
    // A CSV field in quotes, a key in capitals (docker lowercases keys).
    `docker run --mount 'type=bind,"source=${above}",target=/w' img`,
    `docker run --mount type=bind,SOURCE=${above},target=/w img`,
    `docker run --mount type=bind,Src=${above},target=/w img`,
    // A repeated key: docker takes the last, the check reads each.
    `docker run --mount type=bind,source=${repo},source=${above},target=/w img`,
    `docker run --mount type=bind,source=${above},source=${repo},target=/w img`,
    // Options that do not make the mount read-only.
    `docker run -v ${above}:/w:rw img`,
    `docker run -v ${above}:/w:z img`,
    // Each program and subcommand.
    `docker create -v ${above}:/w img`,
    `docker container run -v ${above}:/w img`,
    `docker compose run -v ${above}:/w svc`,
    `docker-compose run -v ${above}:/w svc`,
    `podman run -v ${above}:/w img`,
    `podman-compose run -v ${above}:/w svc`,
    `nerdctl run -v ${above}:/w img`,
    `buildah run -v ${above}:/w ctr ls`,
  ])("refuses %s", (command) => {
    expect(reason(command)).toBe(folderRefusal());
  });

  // Each row is allowed on main.
  it.each([
    // A source relative to the shell folder.
    ["docker run -v .:/w img", atHome],
    ["docker run -v ./:/w img", atHome],
    ["docker run --mount type=bind,source=.,target=/w img", atHome],
    ["docker run -v ..:/w img", belowAbove],
    [`cd ${above} && docker run -v .:/w img`, atRepo],
    // A --mount source is a path whatever it looks like: the check does
    // not read the type, so a bind source may be a relative name.
    [
      `cd ${dirname(above)} && podman run --mount type=bind,src=${basename(above)},dst=/w img`,
      atRepo,
    ],
    // The shell folder by $PWD and $(pwd).
    ['docker run -v "$(pwd)":/w img', atHome],
    ["docker run -v $PWD:/w img", atHome],
    ['docker run -v "$PWD":/w img', atHome],
    // HOME and a variable with a known value, in each spelling. (-v and
    // --volume= with "$HOME" are refused on main too, as a word the check
    // cannot read; the whole word is still read.)
    ['docker run -v "$HOME":/w img', atRepo],
    ['docker run --volume="$HOME":/w img', atRepo],
    ['docker run --mount type=bind,source="$HOME",target=/w img', atRepo],
    ['docker run --mount "type=bind,source=$HOME,target=/w" img', atRepo],
    [`X=${above}; docker run -v "$X":/w img`, atRepo],
    // A colon inside a value: the source ends there.
    [`X=${above}:/w; docker run -v "$X" img`, atRepo],
    // The source is known; an unknown part comes after it.
    [`read u; docker run -v ${above}:/w"$u" img`, atRepo],
    [
      `read u; docker run --mount type=bind,source=${above},target=/w"$u" img`,
      atRepo,
    ],
    // The program name from a variable, and a call under xargs and find.
    [`D=docker; $D run -v ${above}:/w img`, atRepo],
    [`echo img | xargs docker run -v ${above}:/w`, atRepo],
    [`find . -maxdepth 0 -exec docker run -v ${above}:/w img \\;`, atRepo],
    [`timeout 60 podman run -v ${above}:/w img`, atRepo],
  ] as [string, PolicyContext][])("refuses %s", (command, context) => {
    refused(command, context);
  });

  // A source the check cannot read may be any folder.
  it.each([
    'read u; docker run -v "$u":/w img',
    'read u; docker run --mount "type=bind,source=$u,target=/w" img',
    // A key inside a value the check does not know.
    'read u; docker run --mount "type=bind,$u" img',
    'read u; docker run --mount "$u" img',
    'read u; docker run -v "$u":/w:ro img',
  ])("refuses %s", (command) => {
    refused(command);
  });

  it("names the program as the writer", () => {
    expect(refused(`podman run -v ${above}:/w img`).reason).toContain(
      "`podman`",
    );
  });
});

describe("a read-only mount passes only when nothing writes the source", () => {
  it.each([
    `docker run -v ${above}:/w:ro img`,
    `podman run -v ${above}:/w:ro img`,
    `docker run --mount type=bind,source=${above},target=/w,readonly img`,
    `docker run --mount type=bind,source=${above},target=/w,ro img`,
    `docker run --mount type=bind,source=${above},target=/w,readonly=true img`,
    `docker run --mount type=bind,source=${above},target=/w,ro=1 img`,
    `docker run --mount type=bind,source=${above},target=/w,READONLY img`,
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // podman's U and chown change the owner of the host folder, z and Z its
  // label, read-only or not; a later readonly=false or rw wins.
  it.each([
    `podman run -v ${above}:/w:ro,U img`,
    `podman run -v ${above}:/w:U,ro img`,
    `podman run -v ${above}:/w:ro,z img`,
    `podman run -v ${above}:/w:ro,Z img`,
    `docker run -v ${above}:/w:ro,rw img`,
    `docker run --mount type=bind,source=${above},target=/w,readonly=false img`,
    `docker run --mount type=bind,source=${above},target=/w,readonly,readonly=false img`,
    `docker run --mount type=bind,source=${above},target=/w,ro,rw img`,
    `podman run --mount type=bind,source=${above},target=/w,ro,U=true img`,
    `podman run --mount type=bind,source=${above},target=/w,ro,chown=true img`,
    `podman run --mount type=bind,source=${above},target=/w,ro,relabel=private img`,
  ])("refuses %s", (command) => {
    expect(reason(command)).toBe(folderRefusal());
  });
});

describe("a volume bound to a host folder, and a build output", () => {
  // Each row is allowed on main.
  it.each([
    `docker run --mount type=volume,src=v,dst=/w,volume-opt=device=${above},volume-opt=o=bind img`,
    `docker run --mount 'type=volume,src=v,dst=/w,"volume-opt=device=${above}",volume-opt=o=bind' img`,
    `docker volume create --opt=device=${above} v`,
    `docker build -o type=local,dest=${above} .`,
    `docker buildx build --output=type=local,dest=${above} .`,
    `docker buildx build --cache-to type=local,dest=${above} .`,
    `docker buildx build --cache-to=type=local,dest=${above} .`,
  ])("refuses %s", (command) => {
    expect(reason(command)).toBe(folderRefusal());
  });
});

describe("mounts that name no folder above office state pass", () => {
  it.each([
    // Named and anonymous volumes.
    "docker run -v myvol:/w img",
    "docker run -v my_vol-1:/w:ro img",
    "docker run --mount type=volume,source=myvol,target=/w img",
    "docker run --mount type=tmpfs,target=/w img",
    "docker run -v /w img",
    // A project folder, and a folder below home.
    `docker run -v ${repo}:/w img`,
    `docker run -v ${repo}/src:/w img`,
    `docker run --mount type=bind,source=${repo},target=/w img`,
    "docker run -v ~/nil:/w img",
    'docker run -v "$HOME"/nil:/w img',
    `read u; docker run -v ${repo}/"$u":/w img`,
    // A build output and a volume device in the project.
    `docker build -o type=local,dest=${repo}/out .`,
    `docker volume create --opt=device=${repo} v`,
    // -v that is no mount: a name is no path.
    "docker compose down -v",
    "docker rm -v ctr",
    "docker exec ctr grep -v foo src/a.ts",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("the value of --opt= holds a known HOME", () => {
  // Each row is allowed on main: the value of HOME read as a literal ~.
  it.each([
    'prog --out="$HOME"',
    "prog --out=$HOME",
    'X=$HOME; prog --out="$X"',
  ])("refuses %s", (command) => {
    refused(command);
  });

  it.each([
    // bash keeps a literal ~ after --opt=.
    "prog --out=~",
    'prog --out="$HOME"/nil',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});
