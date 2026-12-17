// Programs that write files through their own grammar (task dcfc28eb): tar,
// unzip, the gzip family, split, csplit, uniq, iconv and xxd. Each grammar
// was probed on GNU tar 1.35, Info-ZIP unzip 6.0, gzip 1.12, pigz 2.8,
// bzip2 1.0.8, xz 5.4.5, zstd 1.5.5, coreutils 9.4, glibc iconv and xxd
// 2023-10-25. An archive's contents are unknown, so an extract writes every
// name below its folder. Each denied row has a twin that differs only in
// the thing under test, and the twin passes. These commands are classified
// only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { basename, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();
const root = STATE_ROOT;
const up = dirname(root);
const name = basename(root);
// A folder that holds no office state.
const at = { cwd: "/tmp/t-x" };
const inRoot = { cwd: root };

function decide(command: string, context: PolicyContext = at) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context: PolicyContext = at): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

function allows(command: string, context: PolicyContext = at) {
  expect(decide(command, context).decision).toBe("allow");
}

// Reference denials: a literal write to office state, a write the hook
// cannot pin to a path (a tree, a glob over the state root), and an option
// that runs a program.
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');
const codeOption = reason("sort --compress-program=gzip -o /tmp/x a");

// A write that reaches office state, as a literal path or as a tree or
// glob over it.
function deniesWrite(command: string, context: PolicyContext = at) {
  expect([stateRoot, nonLiteral]).toContain(reason(command, context));
}

// A write to any path that one option causes (task 62ca8f2b): the reason
// names that option, unlike the plain state-root denial, and the line the
// reason points to passes.
function deniesAnyPath(command: string, option: string, fixed: string) {
  const text = reason(command);
  expect([stateRoot, nonLiteral]).not.toContain(text);
  expect(text).toContain(option);
  allows(fixed);
}

describe("tar", () => {
  // Each row: the line, and its twin with the write outside office state.
  it.each([
    // The task's line.
    ["tar -xf a.tar -C ~/.isomux", "tar -xf a.tar -C /tmp/t-x/o"],
    [`tar -xf a.tar -C ${root}`, "tar -xf a.tar -C /tmp/t-x/o"],
    [`tar -xf a.tar -C${root}`, "tar -xf a.tar -C/tmp/t-x/o"],
    [
      `tar -xzf a.tgz --directory=${root}`,
      "tar -xzf a.tgz --directory=/tmp/t-x/o",
    ],
    // A long option by prefix.
    [
      `tar --extr -f a.tar --direc ${root}`,
      "tar --extr -f a.tar --direc /tmp/t-x/o",
    ],
    // The old-style first word: its value letters take the next words.
    [`tar xzfC a.tgz ${root}`, "tar xzfC a.tgz /tmp/t-x/o"],
    [`tar xCf ${root} a.tar`, "tar xCf /tmp/t-x/o a.tar"],
    // -C is cumulative: the second one is below the first.
    [
      `tar -x -f a.tar -C ${up} -C ${name}`,
      `tar -x -f a.tar -C /tmp/t-x -C ${name}`,
    ],
    // A member before the first -C extracts into the working folder.
    [
      `cd ${root} && tar -xf a.tar m -C /tmp/t-x/o`,
      "tar -xf a.tar m -C /tmp/t-x/o",
    ],
    // Options after an operand.
    [`tar -xf a.tar m -C ${root}`, "tar -xf a.tar m -C /tmp/t-x/o"],
    // Writing modes write the archive.
    [`tar -cf ${root}/a.tar src`, "tar -cf /tmp/t-x/a.tar src"],
    ["tar -czf ~/.isomux/a.tgz src", "tar -czf /tmp/t-x/a.tgz src"],
    [`tar cf ${root}/a.tar src`, "tar cf /tmp/t-x/a.tar src"],
    [`tar -rf ${root}/a.tar f`, "tar -rf /tmp/t-x/a.tar f"],
    [`tar -uf ${root}/a.tar f`, "tar -uf /tmp/t-x/a.tar f"],
    [`tar -Af ${root}/a.tar b.tar`, "tar -Af /tmp/t-x/a.tar b.tar"],
    [`tar --delete -f ${root}/a.tar m`, "tar --delete -f /tmp/t-x/a.tar m"],
    [
      `tar --create --file=${root}/a.tar src`,
      "tar --create --file=/tmp/t-x/a.tar src",
    ],
    // Files tar writes in every mode.
    [
      `tar -tf a.tar --index-file=${root}/i`,
      "tar -tf a.tar --index-file=/tmp/t-x/i",
    ],
    [
      `tar -cf /tmp/t-x/a.tar -g ${root}/snar src`,
      "tar -cf /tmp/t-x/a.tar -g /tmp/t-x/snar src",
    ],
    [
      `tar -cf /tmp/t-x/a.tar --listed-incremental=${root}/snar src`,
      "tar -cf /tmp/t-x/a.tar --listed-incremental=/tmp/t-x/snar src",
    ],
    [
      `tar -cf /tmp/t-x/a.tar --volno-file=${root}/v src`,
      "tar -cf /tmp/t-x/a.tar --volno-file=/tmp/t-x/v src",
    ],
    // --remove-files removes each member, below the -C in effect there.
    [
      `tar -cf /tmp/t-x/a.tar --remove-files ${root}/x`,
      "tar -cf /tmp/t-x/a.tar --remove-files /tmp/t-x/x",
    ],
    [
      `tar -cf /tmp/t-x/a.tar --remove-files -C ${up} ${name}`,
      `tar -cf /tmp/t-x/a.tar --remove-files -C /tmp/t-x ${name}`,
    ],
    // Through a wrapper and a block.
    [
      `timeout 5 tar -xf a.tar -C ${root}`,
      "timeout 5 tar -xf a.tar -C /tmp/t-x/o",
    ],
    [`{ tar -xf a.tar -C ${root}; }`, "{ tar -xf a.tar -C /tmp/t-x/o; }"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    deniesWrite(line);
  });

  // The second -C is below the first, not below the working folder. The
  // first -C is a sibling of the run folder, so only the join reaches it.
  it("joins each -C to the one before it", () => {
    const deeper = { cwd: "/tmp/t-x/a/b" };
    const second = `../${basename(up)}/${name}`;
    allows(`tar -xf a.tar -C /tmp/t-x/q -C ${second}`, deeper);
    deniesWrite(`tar -xf a.tar -C ${dirname(up)}/q -C ${second}`, deeper);
  });

  it.each([
    // A tree: the archive can hold any name, the remove a folder's tree.
    ["tar -xf a.tar", home],
    ["tar xf a.tar", home],
    ["tar -x", home],
    ["tar -xf a.tar -C ~", "/tmp/t-x"],
    ["tar -cf /tmp/t-x/a.tar --remove-files -C ~ .", "/tmp/t-x"],
  ])("denies %p at %p", (line, cwd) => {
    deniesWrite(line, { cwd });
  });

  it.each([
    // -P keeps absolute names; a -T list can hold -C lines.
    ["tar -xPf a.tar -C /tmp/t-x/o", "-P", "tar -xf a.tar -C /tmp/t-x/o"],
    [
      "tar -x --absolute-names -f a.tar -C /tmp/t-x/o",
      "--absolute-names",
      "tar -x -f a.tar -C /tmp/t-x/o",
    ],
    [
      "tar -xf a.tar -T /tmp/t-x/list -C /tmp/t-x/o",
      "-T",
      "tar -xf a.tar m1 -C /tmp/t-x/o",
    ],
    [
      "tar -cf /tmp/t-x/a.tar --remove-files -T /tmp/t-x/list",
      "-T",
      "tar -cf /tmp/t-x/a.tar --remove-files m1",
    ],
  ])("denies %p as any path, naming %p; allows %p", (line, option, fixed) => {
    deniesAnyPath(line, option, fixed);
  });

  it.each([
    "tar -czf /tmp/t-x/a.tgz src",
    "tar -xf a.tar -C /tmp/t-x/o",
    "tar -xf a.tar",
    "tar -cf /tmp/t-x/a.tar --remove-files -C /tmp/t-x src",
    // The archive and the members are read.
    `tar -tf ${root}/a.tar`,
    `tar -xf ${root}/a.tar -C /tmp/t-x/o`,
    `tar -cf /tmp/t-x/a.tar ${root}`,
    `tar -cf /tmp/t-x/a.tar -C ${root} .`,
    `tar -cf /tmp/t-x/a.tar -T ${root}/list`,
    // stdout.
    "tar -cf - src",
    "tar -c src",
    // A local archive: a / before the first colon.
    "tar -xf ./a:b.tar -C /tmp/t-x/o",
    "tar --force-local -cf a:b src",
    'read f; tar --force-local -xf "$f" -C /tmp/t-x/o',
    'read f; tar -xf ./"$f" -C /tmp/t-x/o',
    // Checkpoint actions that only print.
    "tar --checkpoint-action=dot -cf /tmp/t-x/a.tar .",
    "tar --checkpoint-action=totals -cf /tmp/t-x/a.tar .",
    "tar --checkpoint=10 --checkpoint-action=echo -cf /tmp/t-x/a.tar .",
  ])("allows %p", (command) => {
    allows(command);
  });

  // Modes that write no file, in office state.
  it.each([
    "tar -tf a.tar",
    "tar tf a.tar",
    "tar --list -f a.tar",
    "tar -df a.tar",
    "tar -xOf a.tar m",
    "tar -x --to-stdout -f a.tar",
    "tar xOf a.tar",
  ])("allows %p in office state", (command) => {
    expect(decide("tar -xf a.tar", inRoot).decision).toBe("deny");
    allows(command, inRoot);
  });

  // Options and archives that make tar run a program. Each twin without
  // it passes.
  it.each([
    [
      "tar --to-command=sh -xf a.tar -C /tmp/t-x/o",
      "tar -xf a.tar -C /tmp/t-x/o",
    ],
    ["tar --to-c=sh -xf a.tar -C /tmp/t-x/o", "tar -xf a.tar -C /tmp/t-x/o"],
    [
      "tar --to-command sh -xf a.tar -C /tmp/t-x/o",
      "tar -xf a.tar -C /tmp/t-x/o",
    ],
    ["tar -I ./x -xf a.tar -C /tmp/t-x/o", "tar -xf a.tar -C /tmp/t-x/o"],
    ["tar -xIzstd -f a.tar -C /tmp/t-x/o", "tar -xf a.tar -C /tmp/t-x/o"],
    [
      "tar --use-compress-program=./x -cf /tmp/t-x/a.tar .",
      "tar -cf /tmp/t-x/a.tar .",
    ],
    ["tar --rsh-command=./x -cf /tmp/t-x/a.tar .", "tar -cf /tmp/t-x/a.tar ."],
    ["tar --rmt-command=./x -cf /tmp/t-x/a.tar .", "tar -cf /tmp/t-x/a.tar ."],
    ["tar -F ./x -cf /tmp/t-x/a.tar .", "tar -cf /tmp/t-x/a.tar ."],
    ["tar --info-script=./x -cf /tmp/t-x/a.tar .", "tar -cf /tmp/t-x/a.tar ."],
    [
      "tar --new-volume-script=./x -cf /tmp/t-x/a.tar .",
      "tar -cf /tmp/t-x/a.tar .",
    ],
    [
      "tar --checkpoint-action=exec=sh -cf /tmp/t-x/a.tar .",
      "tar -cf /tmp/t-x/a.tar .",
    ],
    [
      "tar --checkpoint-action exec=sh -cf /tmp/t-x/a.tar .",
      "tar -cf /tmp/t-x/a.tar .",
    ],
    // An action the hook does not know may run one.
    [
      "tar --checkpoint-action=nosuch=sh -cf /tmp/t-x/a.tar .",
      "tar -cf /tmp/t-x/a.tar .",
    ],
    ["tar cf - . --to-command=sh", "tar cf - ."],
    // A colon before the first / names a remote archive: tar runs the rsh
    // command, and rmt writes on that host, which may be this one.
    ["tar -cf localhost:/tmp/x src", "tar -cf /tmp/t-x/x src"],
    ["tar -xf h:a.tar -C /tmp/t-x/o", "tar -xf a.tar -C /tmp/t-x/o"],
    ["tar --file=u@h:a.tar -t", "tar --file=a.tar -t"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    expect(reason(line)).toBe(codeOption);
  });
});

describe("unzip", () => {
  it.each([
    // The task's line.
    [`read f; unzip ./"$f" -d ${root}`, 'read f; unzip ./"$f" -d /tmp/t-x/o'],
    [`unzip -qod ${root} a.zip`, "unzip -qod /tmp/t-x/o a.zip"],
    [`unzip -d${root} a.zip`, "unzip -d/tmp/t-x/o a.zip"],
    ["unzip a.zip -d ~/.isomux", "unzip a.zip -d /tmp/t-x/o"],
    [`unzip a.zip -d${root}`, "unzip a.zip -d/tmp/t-x/o"],
    [`unzip -q -- a.zip -d ${root}`, "unzip -q -- a.zip -d /tmp/t-x/o"],
    // After the archive, -d is read also after -x.
    [`unzip a.zip -x m1 -d ${root}`, "unzip a.zip -x m1 -d /tmp/t-x/o"],
    [`unzip a.zip -x m1 -d${root}`, "unzip a.zip -x m1 -d/tmp/t-x/o"],
    // Every -d value counts (unzip takes the first one).
    [
      `unzip -d /tmp/t-x/o a.zip -x m2 -d ${root}`,
      "unzip -d /tmp/t-x/o a.zip -x m2 -d /tmp/t-x/p",
    ],
    // A listing letter after the archive is a member name.
    [`unzip a.zip m1 -l -d ${root}`, "unzip a.zip m1 -l -d /tmp/t-x/o"],
    [`unzip a.zip -t -d ${root}`, "unzip a.zip -t -d /tmp/t-x/o"],
    // -T sets the archive's time.
    [
      `unzip -T ${root}/a.zip -d /tmp/t-x/o`,
      `unzip ${root}/a.zip -d /tmp/t-x/o`,
    ],
    // Through a wrapper.
    [`env unzip a.zip -d ${root}`, "env unzip a.zip -d /tmp/t-x/o"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    deniesWrite(line);
  });

  // The working folder is the folder when no -d is certain.
  it.each([
    "unzip a.zip",
    "unzip -o a.zip m1",
    // After the archive, a cluster is a member name.
    "unzip a.zip -qd /tmp/t-x/o",
    "unzip a.zip -x m1 -qd /tmp/t-x/o",
    "unzip a.zip -l",
    // A - in a cluster negates the letters after it.
    "unzip --l a.zip",
    "unzip -q-l a.zip",
    "unzip -l --l a.zip",
    // -P takes the next word.
    "unzip -P -l a.zip",
  ])("denies %p in office state", (command) => {
    allows(command);
    deniesWrite(command, inRoot);
  });

  // -: keeps ../ and absolute names: any path.
  it.each([
    ["unzip -: a.zip -d /tmp/t-x/o", "unzip a.zip -d /tmp/t-x/o"],
    ["unzip -o: a.zip -d /tmp/t-x/o", "unzip -o a.zip -d /tmp/t-x/o"],
  ])("denies %p as any path; allows %p", (command, fixed) => {
    deniesAnyPath(command, "-:", fixed);
  });

  it.each([
    "unzip -l a.zip",
    "unzip -ql a.zip",
    "unzip -l- a.zip",
    "unzip -t a.zip",
    "unzip -tq a.zip",
    "unzip -v a.zip",
    "unzip -z a.zip",
    "unzip -p a.zip m1",
    "unzip -c a.zip",
    "unzip -Z a.zip",
    "unzip -Z -l a.zip",
  ])("allows %p in office state", (command) => {
    expect(decide("unzip a.zip", inRoot).decision).toBe("deny");
    allows(command, inRoot);
  });

  it.each([
    "unzip a.zip -d /tmp/t-x/o",
    `unzip ${root}/a.zip -d /tmp/t-x/o`,
    `unzip -l ${root}/a.zip`,
    `unzip a.zip -x ${root} -d /tmp/t-x/o`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("the gzip family", () => {
  // Each row: the line, and its twin on a file outside office state.
  it.each([
    // The task's line: gzip replaces f with f.gz.
    [`gzip ${root}/x`, "gzip /tmp/t-x/x"],
    ["gzip ~/.isomux/x", "gzip /tmp/t-x/x"],
    [`gzip -- ${root}/x`, "gzip -- /tmp/t-x/x"],
    [`gzip -9 ${root}/x`, "gzip -9 /tmp/t-x/x"],
    [`gzip -k ${root}/x`, "gzip -k /tmp/t-x/x"],
    [`gzip -S .z ${root}/x`, "gzip -S .z /tmp/t-x/x"],
    [`gunzip ${root}/x.gz`, "gunzip /tmp/t-x/x.gz"],
    [`gzip -d ${root}/x.gz`, "gzip -d /tmp/t-x/x.gz"],
    [`gzip --decompress ${root}/x.gz`, "gzip --decompress /tmp/t-x/x.gz"],
    [`pigz ${root}/x`, "pigz /tmp/t-x/x"],
    [`unpigz ${root}/x.gz`, "unpigz /tmp/t-x/x.gz"],
    [`bzip2 ${root}/x`, "bzip2 /tmp/t-x/x"],
    [`bunzip2 ${root}/x.bz2`, "bunzip2 /tmp/t-x/x.bz2"],
    [`xz ${root}/x`, "xz /tmp/t-x/x"],
    [`unxz ${root}/x.xz`, "unxz /tmp/t-x/x.xz"],
    [`xz --format=lzma ${root}/x`, "xz --format=lzma /tmp/t-x/x"],
    [`lzma ${root}/x`, "lzma /tmp/t-x/x"],
    [`unlzma ${root}/x.lzma`, "unlzma /tmp/t-x/x.lzma"],
    // zstd keeps its input and writes F.zst.
    [`zstd ${root}/x`, "zstd /tmp/t-x/x"],
    [`zstd --rm ${root}/x`, "zstd --rm /tmp/t-x/x"],
    [`zstdmt ${root}/x`, "zstdmt /tmp/t-x/x"],
    [`unzstd ${root}/x.zst`, "unzstd /tmp/t-x/x.zst"],
    [`zstd -d ${root}/x.zst`, "zstd -d /tmp/t-x/x.zst"],
    // Decompress writes the name without its suffix: here the state root.
    [`gunzip ${up}/${name}.gz`, `gunzip /tmp/t-x/${name}.gz`],
    [`bunzip2 ${up}/${name}.bz2`, `bunzip2 /tmp/t-x/${name}.bz2`],
    [`unxz ${up}/${name}.xz`, `unxz /tmp/t-x/${name}.xz`],
    [`zstd -d ${up}/${name}.zst`, `zstd -d /tmp/t-x/${name}.zst`],
    [`gunzip -S abc ${up}/${name}abc`, `gunzip -S abc /tmp/t-x/${name}abc`],
    [
      `gunzip --suffix=abc ${up}/${name}abc`,
      `gunzip --suffix=abc /tmp/t-x/${name}abc`,
    ],
    [`gzip -dSabc ${up}/${name}abc`, `gzip -dSabc /tmp/t-x/${name}abc`],
    [
      `xz -d --suffix=abc ${up}/${name}abc`,
      `xz -d --suffix=abc /tmp/t-x/${name}abc`,
    ],
    // -N restores the name in the header: any name in the folder.
    [`gunzip -N ${up}/a.gz`, `gunzip ${up}/a.gz`],
    [`gzip -dN ${up}/a.gz`, `gzip -d ${up}/a.gz`],
    [`gunzip --name ${up}/a.gz`, `gunzip ${up}/a.gz`],
    [`unpigz -N ${up}/a.gz`, `unpigz ${up}/a.gz`],
    [`pigz -dN ${up}/a.gz`, `pigz -d ${up}/a.gz`],
    // -r goes below a folder.
    [`gzip -r ${up}`, "gzip -r /tmp/t-x/d"],
    [`gzip --recursive ${up}`, "gzip --recursive /tmp/t-x/d"],
    [`pigz -r ${up}`, "pigz -r /tmp/t-x/d"],
    [`zstd -r ${up}`, "zstd -r /tmp/t-x/d"],
    // zstd's own outputs, -o in every mode.
    [`zstd -o ${root}/x a`, "zstd -o /tmp/t-x/x a"],
    [`zstd -c -o ${root}/x a`, "zstd -c -o /tmp/t-x/x a"],
    [`zstdcat -o ${root}/x a.zst`, "zstdcat -o /tmp/t-x/x a.zst"],
    [`zstd --output-dir-flat ${root} a`, "zstd --output-dir-flat /tmp/t-x/o a"],
    [
      `zstd --output-dir-mirror=${root} a`,
      "zstd --output-dir-mirror=/tmp/t-x/o a",
    ],
    [`zstd -c --trace ${root}/t a`, "zstd -c --trace /tmp/t-x/t a"],
    [`zstd --train a b -o ${root}/d`, "zstd --train a b -o /tmp/t-x/d"],
    [
      `cd ${root} && zstd --train /tmp/t-x/a /tmp/t-x/b`,
      "zstd --train /tmp/t-x/a /tmp/t-x/b",
    ],
    // pigz: a value letter takes the rest of its word, or the next word.
    [`pigz -p2 ${root}/x`, "pigz -p2 /tmp/t-x/x"],
    [`pigz -b128 ${root}/x`, "pigz -b128 /tmp/t-x/x"],
    [`unpigz -p4 ${root}/x.gz`, "unpigz -p4 /tmp/t-x/x.gz"],
    [`pigz -kp 2 ${root}/x`, "pigz -kp 2 /tmp/t-x/x"],
    // zstd: -o=FILE, and a value letter in a cluster takes the next word.
    [`zstd -o=${root}/x a`, "zstd -o=/tmp/t-x/x a"],
    [`zstd -q -o=${root}/x a`, "zstd -q -o=/tmp/t-x/x a"],
    [`zstdcat -o=${root}/x a.zst`, "zstdcat -o=/tmp/t-x/x a.zst"],
    [`zstd -qo ${root}/x a`, "zstd -qo /tmp/t-x/x a"],
    [`zstd -c -of ${root}/x a`, "zstd -c -of /tmp/t-x/x a"],
    // A suffix the hook cannot read: any name that starts like the input.
    [
      `read s; gunzip -S "$s" ${up}/${name}abc`,
      `read s; gunzip -S "$s" /tmp/t-x/${name}abc`,
    ],
    // Through a wrapper.
    [`nice -n 5 gzip ${root}/x`, "nice -n 5 gzip /tmp/t-x/x"],
    [`{ bzip2 ${root}/x; }`, "{ bzip2 /tmp/t-x/x; }"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    deniesWrite(line);
  });

  // A file list can name any file.
  it.each([
    ["zstd --filelist=/tmp/t-x/l", "--filelist", "zstd /tmp/t-x/l"],
    ["xz --files=/tmp/t-x/l", "--files", "xz /tmp/t-x/l"],
    ["xz --files0=/tmp/t-x/l", "--files0", "xz /tmp/t-x/l"],
  ])("denies %p as any path, naming %p; allows %p", (line, option, fixed) => {
    deniesAnyPath(line, option, fixed);
  });

  // stdout, a test or a list writes no file.
  it.each([
    `gzip -c ${root}/x > /tmp/t-x/x.gz`,
    `gzip --stdout ${root}/x > /tmp/t-x/x.gz`,
    `gunzip -c ${root}/x.gz`,
    `gzip -t ${root}/x.gz`,
    `gzip -l ${root}/x.gz`,
    `zcat ${root}/x.gz`,
    `bzip2 -dc ${root}/x.bz2`,
    `bzcat ${root}/x.bz2`,
    `xz -dc ${root}/x.xz`,
    `xz --to-stdout ${root}/x`,
    `xzcat ${root}/x.xz`,
    `xz -l ${root}/x.xz`,
    `zstd -c ${root}/x`,
    `zstd -t ${root}/x.zst`,
    `zstdcat ${root}/x.zst`,
    `zstd -c --rm ${root}/x`,
    `gzip - < ${root}/x > /tmp/t-x/x.gz`,
    `gzip < ${root}/x > /tmp/t-x/x.gz`,
    "ZSTD_CLEVEL=19 zstd /tmp/t-x/x",
    "find . -name '*.log' -exec gzip {} +",
  ])("allows %p", (command) => {
    allows(command);
  });

  it("refuses a file list from xargs, as it refuses rm", () => {
    expect(decide("find . -name '*.log' | xargs rm").decision).toBe("deny");
    expect(decide("find . -name '*.log' | xargs gzip").decision).toBe("deny");
  });
});

// lz4 1.9.4, lzop 1.04, lzip 1.24, plzip 1.11, lunzip 1.14, brotli 1.1.0,
// ncompress 5.0, pbzip2 1.1.13 and lbzip2 2.5 (task 62ca8f2b): the gzip
// model, a write next to each input and the input removed unless kept.
describe("lz4, lzop, lzip, brotli, compress, pbzip2 and lbzip2", () => {
  it.each([
    // The task's line: lz4's second operand is its output.
    ["lz4 a ~/.isomux/x", "lz4 a /tmp/t-x/x"],
    [`lz4 a ${root}/x`, "lz4 a /tmp/t-x/x"],
    [`lz4 -9 a ${root}/x`, "lz4 -9 a /tmp/t-x/x"],
    [`lz4 a -f ${root}/x`, "lz4 a -f /tmp/t-x/x"],
    [`lz4 -D /tmp/t-x/d a ${root}/x`, "lz4 -D /tmp/t-x/d a /tmp/t-x/x"],
    [`lz4 -- a ${root}/x`, "lz4 -- a /tmp/t-x/x"],
    [`lz4c a ${root}/x`, "lz4c a /tmp/t-x/x"],
    [`unlz4 a.lz4 ${root}/x`, "unlz4 a.lz4 /tmp/t-x/x"],
    // One operand: lz4 writes F.lz4, unlz4 the name without .lz4.
    [`lz4 ${root}/x`, "lz4 /tmp/t-x/x"],
    [`unlz4 ${up}/${name}.lz4`, `unlz4 /tmp/t-x/${name}.lz4`],
    [`lz4 -d ${up}/${name}.lz4`, `lz4 -d /tmp/t-x/${name}.lz4`],
    // --rm removes the input; -m and -r take every operand as an input.
    [`lz4 --rm ${root}/x /tmp/t-x/o`, `lz4 ${root}/x /tmp/t-x/o`],
    [`lz4 -m ${root}/x /tmp/t-x/y`, "lz4 -m /tmp/t-x/x /tmp/t-x/y"],
    [`lz4 -r ${up}`, "lz4 -r /tmp/t-x/d"],
    // An option the table does not know may take the next word: then the
    // output moves (task 62ca8f2b, design point 2).
    [`lz4 --no-such ${root}/x a`, `lz4 ${root}/x a`],
    // lzop keeps its input and writes F.lzo; -U removes the input.
    [`lzop ${root}/x`, "lzop /tmp/t-x/x"],
    [`lzop -d ${up}/${name}.lzo`, `lzop -d /tmp/t-x/${name}.lzo`],
    [`lzop -o ${root}/x a`, "lzop -o /tmp/t-x/x a"],
    [`lzop --output=${root}/x a`, "lzop --output=/tmp/t-x/x a"],
    [`lzop -U -o /tmp/t-x/o ${root}/x`, `lzop -o /tmp/t-x/o ${root}/x`],
    [`lzop --delete -o /tmp/t-x/o ${root}/x`, `lzop -o /tmp/t-x/o ${root}/x`],
    [`lzop --path=${root} /tmp/t-x/a`, "lzop --path=/tmp/t-x/o /tmp/t-x/a"],
    // lzip removes its input unless -k.
    [`lzip ${root}/x`, "lzip /tmp/t-x/x"],
    [`lzip -k ${root}/x`, "lzip -k /tmp/t-x/x"],
    [`lzip -o ${root}/x a`, "lzip -o /tmp/t-x/x a"],
    [`lzip -d ${up}/${name}.lz`, `lzip -d /tmp/t-x/${name}.lz`],
    [`lunzip ${up}/${name}.lz`, `lunzip /tmp/t-x/${name}.lz`],
    [`plzip ${root}/x`, "plzip /tmp/t-x/x"],
    [`plzip -n 4 ${root}/x`, "plzip -n 4 /tmp/t-x/x"],
    // brotli keeps its input unless --rm or -j.
    [`brotli ${root}/x`, "brotli /tmp/t-x/x"],
    [`brotli -o ${root}/x a`, "brotli -o /tmp/t-x/x a"],
    // A long option by prefix; brotli takes its value only after =.
    [`brotli --outp=${root}/x a`, "brotli --outp=/tmp/t-x/x a"],
    [`brotli -d ${up}/${name}.br`, `brotli -d /tmp/t-x/${name}.br`],
    [`brotli --rm -o /tmp/t-x/o ${root}/x`, `brotli -o /tmp/t-x/o ${root}/x`],
    [`brotli -j -o /tmp/t-x/o ${root}/x`, `brotli -o /tmp/t-x/o ${root}/x`],
    // compress replaces F with F.Z.
    [`compress ${root}/x`, "compress /tmp/t-x/x"],
    [`compress -b 12 ${root}/x`, "compress -b 12 /tmp/t-x/x"],
    [`uncompress ${up}/${name}.Z`, `uncompress /tmp/t-x/${name}.Z`],
    [`compress -r ${up}`, "compress -r /tmp/t-x/d"],
    // pbzip2 and lbzip2 as bzip2.
    [`pbzip2 ${root}/x`, "pbzip2 /tmp/t-x/x"],
    [`pbzip2 -d ${up}/${name}.bz2`, `pbzip2 -d /tmp/t-x/${name}.bz2`],
    [`lbzip2 ${root}/x`, "lbzip2 /tmp/t-x/x"],
    [`lbzip2 -n 4 ${root}/x`, "lbzip2 -n 4 /tmp/t-x/x"],
    [`lbunzip2 ${up}/${name}.bz2`, `lbunzip2 /tmp/t-x/${name}.bz2`],
    // Through a wrapper, and as a program find runs.
    [`nice lzip ${root}/x`, "nice lzip /tmp/t-x/x"],
    [
      `find ${root} -name x -exec lzip {} +`,
      "find /tmp/t-x -name x -exec lzip {} +",
    ],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    deniesWrite(line);
  });

  // stdout, a test or a list writes no file; a kept input is only read.
  it.each([
    `lz4 -c ${root}/x`,
    `lz4 ${root}/x stdout`,
    `lz4 ${root}/x - > /tmp/t-x/o`,
    `lz4cat ${root}/x.lz4`,
    `lz4 -t ${root}/x.lz4`,
    `lz4 --list ${root}/x.lz4`,
    `lz4 -D ${root}/d a /tmp/t-x/o`,
    `lzop -c ${root}/x`,
    `lzop -t ${root}/x.lzo`,
    `lzip -c ${root}/x`,
    `lzip -t ${root}/x.lz`,
    `brotli -c ${root}/x`,
    `compress -c ${root}/x`,
    `pbzip2 -c ${root}/x`,
    `lbzip2 -c ${root}/x`,
  ])("allows %p", (command) => {
    allows(command);
  });

  // An option's value is no operand.
  it.each([
    "lbzip2 -k -n 4 /tmp/t-x/x",
    "plzip -k -n 4 /tmp/t-x/x",
    "compress -c -b 12 /tmp/t-x/x",
  ])("allows %p in office state", (command) => {
    expect(decide("lbzip2 -k 4", inRoot).decision).toBe("deny");
    allows(command, inRoot);
  });
});

describe("split, csplit, uniq, iconv and xxd", () => {
  it.each([
    // The task's lines.
    ["split a ~/.isomux/p", "split a /tmp/t-x/p"],
    ["uniq a ~/.isomux/x", "uniq a /tmp/t-x/x"],
    [`split -l 10 a ${root}/p`, "split -l 10 a /tmp/t-x/p"],
    [`split -- a ${root}/p`, "split -- a /tmp/t-x/p"],
    [`split a ${root}/p -l 10`, "split a /tmp/t-x/p -l 10"],
    [`cd ${root} && split a`, "split a"],
    [`csplit -f ${root}/p a 1`, "csplit -f /tmp/t-x/p a 1"],
    [`csplit --prefix=${root}/p a 1`, "csplit --prefix=/tmp/t-x/p a 1"],
    [`cd ${root} && csplit a 1`, "csplit a 1"],
    [`uniq -c a ${root}/x`, "uniq -c a /tmp/t-x/x"],
    [`uniq -f 1 a ${root}/x`, "uniq -f 1 a /tmp/t-x/x"],
    [`uniq -- a ${root}/x`, "uniq -- a /tmp/t-x/x"],
    [`iconv -o ${root}/x a`, "iconv -o /tmp/t-x/x a"],
    [`iconv --output=${root}/x a`, "iconv --output=/tmp/t-x/x a"],
    [
      `iconv -f utf8 -t ascii -o ~/.isomux/x a`,
      "iconv -f utf8 -t ascii -o /tmp/t-x/x a",
    ],
    [`xxd a ${root}/x`, "xxd a /tmp/t-x/x"],
    [`xxd -r a ${root}/x`, "xxd -r a /tmp/t-x/x"],
    [`xxd -r -p a ${root}/x`, "xxd -r -p a /tmp/t-x/x"],
    [`xxd -c 4 a ${root}/x`, "xxd -c 4 a /tmp/t-x/x"],
    [`xxd -cols 4 a ${root}/x`, "xxd -cols 4 a /tmp/t-x/x"],
    // xxd's options end at the first operand: -c4 is the output file.
    [`cd ${root} && xxd /tmp/t-x/a -c4`, "xxd /tmp/t-x/a -c4"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    deniesWrite(line);
  });

  it.each([
    `split -l 10 ${root}/a /tmp/t-x/p`,
    `csplit -f /tmp/t-x/p ${root}/a 1`,
    `uniq ${root}/a`,
    `uniq ${root}/a /tmp/t-x/b`,
    `iconv -f utf8 -t ascii ${root}/a`,
    `xxd ${root}/a`,
    `xxd -p ${root}/a`,
    `xxd -r ${root}/a -`,
  ])("allows %p", (command) => {
    allows(command);
  });

  // An option's value is no operand.
  it.each([
    "uniq -f 1 a",
    "uniq -s 2 -w 3 a",
    "xxd -len 4 /tmp/t-x/a",
    "xxd -s 8 -l 4 /tmp/t-x/a",
    "split -b 1k -a 3 /tmp/t-x/a /tmp/t-x/p",
  ])("allows %p in office state", (command) => {
    expect(decide("uniq a b", inRoot).decision).toBe("deny");
    expect(decide("xxd /tmp/t-x/a b", inRoot).decision).toBe("deny");
    allows(command, inRoot);
  });

  // A / in the suffix format leaves the prefix's folder.
  it("denies a csplit suffix format with a / as any path", () => {
    deniesAnyPath(
      `csplit -f /tmp/t-x/sub -b '/../../..${root}/x%02d' a 1`,
      "-b",
      "csplit -f /tmp/t-x/sub -b 'x%02d' a 1",
    );
  });

  it("denies split --filter, a command line split runs", () => {
    allows("split a /tmp/t-x/p");
    expect(reason("split --filter=sh a /tmp/t-x/p")).toBe(codeOption);
    expect(reason("split --filt 'cat > $FILE' a /tmp/t-x/p")).toBe(codeOption);
  });
});

describe("an environment variable that adds options", () => {
  // Each row: the line, and its twin without the variable.
  it.each([
    [
      "TAR_OPTIONS=--to-command=sh tar -xf a.tar -C /tmp/t-x/o",
      "tar -xf a.tar -C /tmp/t-x/o",
    ],
    [
      "export TAR_OPTIONS=-C/x; tar -xf a.tar -C /tmp/t-x/o",
      "tar -xf a.tar -C /tmp/t-x/o",
    ],
    ["read TAR_OPTIONS; export TAR_OPTIONS; tar -tf a.tar", "tar -tf a.tar"],
    // The name as bash reads it, not as written.
    [
      'declare -x "TAR_""OPTIONS=--to-command=sh"; tar -xf a.tar -C /tmp/t-x/o',
      "tar -xf a.tar -C /tmp/t-x/o",
    ],
    ["env TAR_OPTIONS=-C/x tar -tf a.tar", "env tar -tf a.tar"],
    // TAPE names the default archive.
    [`TAPE=${root}/a.tar tar -c src`, "tar -c src"],
    ["UNZIP=-d/x unzip a.zip -d /tmp/t-x/o", "unzip a.zip -d /tmp/t-x/o"],
    ["UNZIPOPT=-: unzip a.zip -d /tmp/t-x/o", "unzip a.zip -d /tmp/t-x/o"],
    ["GZIP=-N gunzip /tmp/t-x/a.gz", "gunzip /tmp/t-x/a.gz"],
    ["PIGZ=-N unpigz /tmp/t-x/a.gz", "unpigz /tmp/t-x/a.gz"],
    ["GZIP=-N unpigz /tmp/t-x/a.gz", "unpigz /tmp/t-x/a.gz"],
    ["BZIP2=-d bzip2 /tmp/t-x/a", "bzip2 /tmp/t-x/a"],
    ["BZIP=-d bzip2 /tmp/t-x/a", "bzip2 /tmp/t-x/a"],
    ["XZ_OPT=-d xz /tmp/t-x/a", "xz /tmp/t-x/a"],
    ["XZ_DEFAULTS=-d xz /tmp/t-x/a", "xz /tmp/t-x/a"],
    ["LZOP=-U lzop -o /tmp/t-x/o /tmp/t-x/a", "lzop -o /tmp/t-x/o /tmp/t-x/a"],
    ["LBZIP2=-d lbzip2 /tmp/t-x/a", "lbzip2 /tmp/t-x/a"],
    ["BZIP2=-d lbzip2 /tmp/t-x/a", "lbzip2 /tmp/t-x/a"],
    ["BZIP=-d lbzip2 /tmp/t-x/a", "lbzip2 /tmp/t-x/a"],
    [
      "export LZOP=-U; lzop -o /tmp/t-x/o /tmp/t-x/a",
      "lzop -o /tmp/t-x/o /tmp/t-x/a",
    ],
    // A program that find runs.
    [
      "export TAR_OPTIONS=--to-command=sh; find . -name a.tar -exec tar -xf {} -C /tmp/t-x/o \\;",
      "find . -name a.tar -exec tar -xf {} -C /tmp/t-x/o \\;",
    ],
    [
      "GZIP=-N find . -name '*.gz' -exec gunzip {} +",
      "find . -name '*.gz' -exec gunzip {} +",
    ],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    expect(decide(line).decision).toBe("deny");
  });

  // A whole name only.
  it.each([
    "UNZIP_DIR=x unzip -l a.zip",
    "MY_TAR_OPTIONS=x tar -tf a.tar",
    "TAPES=x tar -tf a.tar",
    "GZIP_LEVEL=9 gzip /tmp/t-x/x",
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("env with a word the hook cannot read", () => {
  // The word may be -S, which runs the split string, or -C. Each row was
  // allowed before task dcfc28eb.
  it.each([
    [
      'read v; env "$v" tar -xf a.tar -C /tmp/t-x/o',
      "env tar -xf a.tar -C /tmp/t-x/o",
    ],
    ['read v; env "$v" ls', "env ls"],
    ['read v; env -S "$v" ls', "env -S 'ls -l' ls"],
    ['read v; env -i "$v" ls', "env -i ls"],
    // A bare - is -i: NAME=VALUE words follow it.
    [
      'read v; env - "$v" tar -xf a.tar -C /tmp/t-x/o',
      "env - tar -xf a.tar -C /tmp/t-x/o",
    ],
    // coreutils 9.5 -a (--argv0) takes a value.
    ['read v; env -a x "$v" ls', "env -a x ls"],
    ['read v; env --argv0=x "$v" ls', "env --argv0=x ls"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    expect(decide(line).decision).toBe("deny");
  });

  // A value of a literal name sets only that name.
  it.each([
    'read v; env X="$v" tar -xf a.tar -C /tmp/t-x/o',
    'read v; X="$v" gzip /tmp/t-x/x',
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("an unknown word in an archiver", () => {
  // An archive name the hook cannot read may hold a remote host.
  it("refuses an unread tar archive without --force-local", () => {
    expect(decide('read f; tar -xf "$f" -C /tmp/t-x/o').decision).toBe("deny");
    expect(decide('read f; tar -x --file "$f" -C /tmp/t-x/o').decision).toBe(
      "deny",
    );
    allows('read f; tar --force-local -xf "$f" -C /tmp/t-x/o');
  });

  // A file named -r makes gzip recursive, and one named -I<program> makes
  // tar run it (task 645b61f1): the fixed line takes `--`.
  it.each([
    [
      'for f in *.log; do gzip "$f"; done',
      'for f in *.log; do gzip -- "$f"; done',
    ],
    ['read f; tar cf x.tar "$f"', 'read f; tar cf x.tar -- "$f"'],
    ["tar czf out.tgz *", "tar czf out.tgz -- *"],
  ])("refuses %p and shows %p", (line, fix) => {
    const result = decide(line);
    expect(result.decision).toBe("deny");
    expect(result.decision === "deny" ? result.fix : undefined).toBe(fix);
    allows(fix);
  });

  // unzip reads -d after `--` too: the fixed line leads with ./.
  it("refuses an unread unzip word", () => {
    expect(decide('read f; unzip "$f" -d /tmp/t-x/o').decision).toBe("deny");
    allows('read f; unzip ./"$f" -d /tmp/t-x/o');
    expect(decide('read f; unzip a.zip "$f" -d /tmp/t-x/o').decision).toBe(
      "deny",
    );
  });

  // The name gzip removes is a write target: no line fixes it.
  it("refuses gzip of an unread name", () => {
    expect(decide('read f; gzip "$f"').decision).toBe("deny");
    expect(decide('read f; gzip -- "$f"').decision).toBe("deny");
  });
});
