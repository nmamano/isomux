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

// A container that gets host-level power can write office state from inside
// with no mount the check reads (task 33781106): --privileged, a capability
// that reaches the host, a raw device, the host's process table, or an
// engine socket (a socket works through a read-only mount, and a container
// that reaches it can start another with any mount). The image's own
// command is not on the line, so the run is refused outright.
describe("a container with host-level power is refused", () => {
  const sock = "/var/run/docker.sock";
  // [command, the word of the line that grants the power, which the reason
  // names]. Each row is allowed on main.
  it.each([
    // The task's lines.
    [
      "docker run --privileged alpine sh -c 'mount /dev/sda1 /mnt && touch /mnt/x'",
      "--privileged",
    ],
    [`docker run -v ${sock}:/s img`, sock],
    ["docker run --device /dev/sda img", "/dev/sda"],
    ["docker run --cap-add SYS_ADMIN img", "SYS_ADMIN"],
    ["docker run --pid=host img", "--pid"],
    // --privileged in each spelling, program and subcommand.
    ["docker run --privileged=true img", "--privileged"],
    ["docker run --privileged=1 img", "--privileged"],
    ["docker create --privileged img", "--privileged"],
    ["docker exec --privileged ctr sh", "--privileged"],
    ["podman run --privileged img", "--privileged"],
    ["nerdctl run --privileged img", "--privileged"],
    ["docker compose run --privileged svc", "--privileged"],
    // A capability off the allow list, in each spelling.
    ["docker run --cap-add=SYS_ADMIN img", "SYS_ADMIN"],
    ["docker run --cap-add sys_admin img", "sys_admin"],
    ["docker run --cap-add CAP_SYS_ADMIN img", "CAP_SYS_ADMIN"],
    ["docker run --cap-add ALL img", "ALL"],
    ["docker run --cap-add NET_ADMIN,SYS_MODULE img", "SYS_MODULE"],
    ["docker run --cap-add SYS_PTRACE img", "SYS_PTRACE"],
    ["docker run --cap-add DAC_READ_SEARCH img", "DAC_READ_SEARCH"],
    ["docker run --cap-add SYS_RAWIO img", "SYS_RAWIO"],
    ["docker run --cap-add NOT_A_CAP img", "NOT_A_CAP"],
    // A raw device, and a device rule (with the default MKNOD it gives
    // any device).
    ["docker run --device=/dev/sda:/dev/xvda img", "/dev/sda"],
    ["docker run --device /dev/nvme0n1 img", "/dev/nvme0n1"],
    ["docker run --device /dev/mem img", "/dev/mem"],
    ["docker run --device-cgroup-rule 'b 8:* rmw' img", "--device-cgroup-rule"],
    ["docker run --device-cgroup-rule='b 8:* rmw' img", "--device-cgroup-rule"],
    // The host's process table.
    ["docker run --pid host img", "--pid"],
    ["podman run --pid=host img", "--pid"],
    // podman joins the namespace at a path: pid 1's is the host's.
    ["podman run --pid=ns:/proc/1/ns/pid img", "--pid"],
    ["podman run --pid ns:/proc/self/ns/pid img", "--pid"],
    // An engine socket, or a folder that holds one, read-only or not.
    [`docker run -v ${sock}:/s:ro img`, sock],
    ["docker run -v /run/docker.sock:/s img", "/run/docker.sock"],
    ["docker run -v /run/user/1000/podman/podman.sock:/s img", "/run/user"],
    ["docker run -v /var/run:/r:ro img", "/var/run"],
    ["docker run -v /run:/r:ro img", "/run"],
    ["docker run -v /var:/v:ro img", "/var"],
    ["docker run -v /:/h:ro img", "/"],
    ["docker run -v /tmp/t-x/engine.sock:/s img", "engine.sock"],
    [`docker run --mount type=bind,src=${sock},dst=/s,readonly img`, sock],
    [`docker run --mount type=bind,source=/run,target=/r,ro img`, "/run"],
    // A per-user engine socket below home (Docker Desktop, podman machine).
    ["docker run -v ~/.docker:/d:ro img", ".docker"],
    ["docker run -v ~/.docker/desktop/docker.sock:/s img", ".docker"],
    ["docker run -v ~/.local/share/containers:/c:ro img", "containers"],
    [`docker run -v ${homedir()}:/h:ro img`, homedir()],
    // A volume bound to a socket folder.
    [
      "docker volume create -o type=none -o o=bind -o device=/var/run v",
      "/var/run",
    ],
    [
      "docker run --mount type=volume,dst=/r,volume-opt=type=none,volume-opt=o=bind,volume-opt=device=/run img",
      "/run",
    ],
    // A socket name after a folder the line does not set (rootless
    // docker's usual mount).
    [
      'docker run -v "$XDG_RUNTIME_DIR"/docker.sock:/var/run/docker.sock img',
      "docker.sock",
    ],
    // The socket by a value the line sets.
    [`S=${sock}; docker run -v "$S":/s img`, sock],
  ])("refuses %s", (command, grant) => {
    const text = reason(command);
    expect(text).not.toBe(folderRefusal());
    expect(text).toContain(grant);
  });

  // A path resolves from the shell folder before the compare.
  it.each([
    ["docker run -v ./var:/v:ro img", { cwd: "/" }],
    ["docker run -v ./docker.sock:/s img", { cwd: "/var/run" }],
    ["docker run -v ..:/r:ro img", { cwd: "/run/user" }],
  ] as [string, PolicyContext][])("refuses %s", (command, context) => {
    refused(command, context);
  });

  // A value the check cannot read may grant anything.
  it.each([
    'read c; docker run --cap-add "$c" img',
    'read d; docker run --device "$d" img',
    'read p; docker run --privileged="$p" img',
  ])("refuses %s", (command) => {
    refused(command);
  });

  // The program name from a variable, and under a wrapper, xargs and find.
  it.each([
    "D=docker; $D run --privileged img",
    "timeout 60 docker run --privileged img",
    "echo img | xargs docker run --privileged",
    "find . -maxdepth 0 -exec docker run --privileged img \\;",
    "sudo docker run --cap-add SYS_ADMIN img",
  ])("refuses %s", (command) => {
    refused(command);
  });

  it.each([
    "docker run --privileged=false img",
    // A value the line sets is read through the variable.
    'P=false; docker run --privileged="$P" img',
    'C=NET_ADMIN; docker run --cap-add "$C" img',
    "docker run --cap-add NET_ADMIN img",
    "docker run --cap-add=cap_net_admin img",
    "docker run --cap-drop ALL --cap-add CHOWN --cap-add NET_BIND_SERVICE img",
    "docker run --cap-add SYS_NICE,IPC_LOCK img",
    "docker run --device /dev/fuse img",
    "docker run --device /dev/kvm:/dev/kvm img",
    "docker run --device /dev/net/tun img",
    "docker run --device /dev/dri/renderD128 img",
    "docker run --device nvidia.com/gpu=all img",
    "docker run --gpus all img",
    "docker run --network=host img",
    "docker run --pid=container:other img",
    "docker run --ipc=host img",
    "docker run --security-opt no-new-privileges img",
    `docker run -v ${repo}:/w:ro img`,
    `docker run -v ${repo}:/w img`,
    "docker run -v /etc/ssl/certs:/certs:ro img",
    "docker run -v /var/lib/x:/x:ro img",
    "docker run -v ~/nil:/w:ro img",
    'docker run -v "$PWD":/w img',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

// k3d binds a host path into its node containers with -v SRC:DST, then an
// optional @NODEFILTER (task 33781106). The source is a write target as for
// docker, and an engine socket folder is refused.
describe("k3d's volumes", () => {
  // Each row is allowed on main.
  it.each([
    `k3d cluster create t -v ${above}:/w`,
    `k3d cluster create t --volume ${above}:/w`,
    `k3d cluster create t -v ${above}:/w@server:0`,
    `k3d cluster create t --volume=${above}:/w@agent:*`,
    `k3d node create n -v ${above}:/w`,
  ])("refuses %s", (command) => {
    expect(reason(command)).toBe(folderRefusal());
  });

  it("refuses a socket folder", () => {
    expect(reason("k3d cluster create t -v /var/run:/r@server:0")).toContain(
      "/var/run",
    );
  });

  it.each([
    `k3d cluster create t -v ${repo}:/w@server:0`,
    `k3d cluster create t -v ${above}:/w:ro@server:0`,
    "k3d cluster create t-x --agents 2",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});
