// Programs that pack, unpack, sign or create files through their own
// grammar (task 62ca8f2b): the zip family, 7-Zip, cpio, pax, ar, bsdtar,
// gpg, ssh-keygen, uudecode, age, mktemp, bsdunzip, dpkg-deb, sdiff,
// ditto, mkfile, unshar and the plain operand writers (sponge, shred,
// chgrp, unlink, link, mkfifo, mknod, fallocate). Each denied row has a
// twin that differs only in the thing under test, and the twin passes.
// These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { basename, dirname } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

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

function denies(command: string, context: PolicyContext = at) {
  expect(decide(command, context).decision).toBe("deny");
}

// Reference denials: a literal write to office state, a write the hook
// cannot pin to a path, and an option that runs a program.
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');
const codeOption = reason("sort --compress-program=gzip -o /tmp/x a");

function deniesWrite(command: string, context: PolicyContext = at) {
  expect([stateRoot, nonLiteral]).toContain(reason(command, context));
}

// A write to any path that one option or mode causes: the reason names
// the option, unlike the plain state-root denial, and the line it points
// to passes (when the pointer is mechanical).
function deniesAnyPath(command: string, option: string, fixed?: string) {
  const text = reason(command);
  expect([stateRoot, nonLiteral]).not.toContain(text);
  expect(text).toContain(option);
  if (fixed) allows(fixed);
}

function eachPair(rows: [string, string][]) {
  return it.each(rows)("denies %p, allows %p", (line, twin) => {
    allows(twin);
    deniesWrite(line);
  });
}

describe("zip and its family", () => {
  eachPair([
    // The task's line: -m removes the inputs.
    ["zip -m a.zip ~/.isomux/x", "zip a.zip ~/.isomux/x"],
    [`zip -m a.zip ${root}/x`, `zip a.zip ${root}/x`],
    // Options anywhere, until `--`.
    [`zip a.zip -m ${root}/x`, `zip a.zip ${root}/x`],
    [`zip a.zip ${root}/x -m`, `zip a.zip ${root}/x`],
    [`zip -m a.zip -- ${root}/x`, `zip a.zip -- ${root}/x`],
    [`zip --move a.zip ${root}/x`, `zip a.zip ${root}/x`],
    [`zip -qm a.zip ${root}/x`, `zip -q a.zip ${root}/x`],
    // -m with -r removes the tree.
    [`zip -rm a.zip ${up}`, `zip -r a.zip ${up}`],
    // The archive, with or without its suffix.
    [`zip ${root}/a.zip f`, "zip /tmp/t-x/a.zip f"],
    [`zip ${root}/a f`, "zip /tmp/t-x/a f"],
    [`zip -d ${root}/a.zip m`, "zip -d /tmp/t-x/a.zip m"],
    // --out, its prefix, the log and the temp folder.
    [`zip -O ${root}/b.zip a.zip f`, "zip -O /tmp/t-x/b.zip a.zip f"],
    [`zip --out ${root}/b.zip a.zip`, "zip --out /tmp/t-x/b.zip a.zip"],
    [`zip --outp ${root}/b.zip a.zip`, "zip --outp /tmp/t-x/b.zip a.zip"],
    [`zip -lf ${root}/log a.zip f`, "zip -lf /tmp/t-x/log a.zip f"],
    [`zip -b ${root} a.zip f`, "zip -b /tmp/t-x/o a.zip f"],
    // An option the table does not know may take the next word: then the
    // archive moves (design point 2).
    [`zip --no-such a.zip ${root}/x`, `zip a.zip ${root}/x`],
    // zipnote -w rewrites the archive; zipcloak writes it or -O.
    [`zipnote -w ${root}/a.zip`, `zipnote ${root}/a.zip`],
    [`zipcloak ${root}/a.zip`, "zipcloak /tmp/t-x/a.zip"],
    [
      `zipcloak -O ${root}/b.zip /tmp/t-x/a.zip`,
      "zipcloak -O /tmp/t-x/b.zip /tmp/t-x/a.zip",
    ],
    // zipsplit writes its parts in -b or the working folder.
    [`zipsplit -b ${root} a.zip`, "zipsplit -b /tmp/t-x/o a.zip"],
    [`cd ${root} && zipsplit /tmp/t-x/a.zip`, "zipsplit /tmp/t-x/a.zip"],
  ]);

  it.each([
    // A file list on stdin can name any file to remove.
    ["zip -m -@ a.zip < /tmp/t-x/l", "zip -@ a.zip < /tmp/t-x/l"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    denies(line);
  });

  it.each([
    // The task's line: -TT runs a program to test the archive.
    ['zip -TT "sh -c id" a.zip b', "zip -T a.zip b"],
    ["zip -T --unzip-command=sh a.zip b", "zip -T a.zip b"],
    ["zip a.zip b -TT sh", "zip a.zip b -T"],
  ])("denies %p as code, allows %p", (line, twin) => {
    allows(twin);
    expect(reason(line)).toBe(codeOption);
  });

  it.each([
    `zip -r /tmp/t-x/a.zip ${root}`,
    "zip /tmp/t-x/a.zip -- -TT",
    `zipnote ${root}/a.zip`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("7-Zip", () => {
  eachPair([
    [`7z x a.7z -o${root}`, "7z x a.7z -o/tmp/t-x/o"],
    [`7z e a.7z -o${root}`, "7z e a.7z -o/tmp/t-x/o"],
    // Switches anywhere, before the command too.
    [`7z -o${root} x a.7z`, "7z -o/tmp/t-x/o x a.7z"],
    [`cd ${root} && 7z x /tmp/t-x/a.7z`, "7z x /tmp/t-x/a.7z"],
    [`7z a ${root}/a.7z src`, "7z a /tmp/t-x/a.7z src"],
    [`7z u ${root}/a.7z f`, "7z u /tmp/t-x/a.7z f"],
    [`7z d ${root}/a.7z m`, "7z d /tmp/t-x/a.7z m"],
    [`7z rn ${root}/a.7z m n`, "7z rn /tmp/t-x/a.7z m n"],
    // -sdel removes the inputs; -w is the temp folder.
    [`7z a -sdel a.7z ${root}/x`, `7z a a.7z ${root}/x`],
    [`7z a a.7z ${root}/x -sdel`, `7z a a.7z ${root}/x`],
    [`7z a -w${root} a.7z f`, "7z a -w/tmp/t-x/o a.7z f"],
    // Every name of the program.
    [`7za x a.7z -o${root}`, "7za x a.7z -o/tmp/t-x/o"],
    [`7zr x a.7z -o${root}`, "7zr x a.7z -o/tmp/t-x/o"],
    [`7zz x a.7z -o${root}`, "7zz x a.7z -o/tmp/t-x/o"],
  ]);

  it.each([
    ["7z x -spf a.7z -o/tmp/t-x/o", "-spf", "7z x a.7z -o/tmp/t-x/o"],
    ["7z x -snld a.7z -o/tmp/t-x/o", "-snld", "7z x a.7z -o/tmp/t-x/o"],
  ])("denies %p as any path, naming %p; allows %p", (line, option, fixed) => {
    deniesAnyPath(line, option, fixed);
  });

  it.each([
    `7z a /tmp/t-x/a.7z ${root}`,
    `7z l ${root}/a.7z`,
    `7z t ${root}/a.7z`,
    `7z x -so ${root}/a.7z > /tmp/t-x/o`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("cpio", () => {
  it.each([
    // The task's line: copy-in keeps absolute names.
    [
      "cpio -i < a.cpio",
      "--no-absolute-filenames",
      "cpio -i --no-absolute-filenames < a.cpio",
    ],
    [
      "rpm2cpio a.rpm | cpio -idmv",
      "--no-absolute-filenames",
      "rpm2cpio a.rpm | cpio -idmv --no-absolute-filenames",
    ],
    [
      "cpio --extract < a.cpio",
      "--no-absolute-filenames",
      "cpio --extract --no-abs < a.cpio",
    ],
    // bsdcpio 3.7.2 refuses absolute and .. names unless --insecure.
    ["bsdcpio -i --insecure < a.cpio", "--insecure", "bsdcpio -i < a.cpio"],
  ])("denies %p as any path, naming %p; allows %p", (line, option, fixed) => {
    deniesAnyPath(line, option, fixed);
  });

  it("denies pass mode as any path", () => {
    deniesAnyPath("find src | cpio -p /tmp/t-x/o", "-p");
    deniesAnyPath("find src | cpio -pdm /tmp/t-x/o", "-p");
  });

  eachPair([
    [
      `cd ${root} && cpio -i --no-absolute-filenames < /tmp/t-x/a.cpio`,
      "cpio -i --no-absolute-filenames < /tmp/t-x/a.cpio",
    ],
    [
      `cpio -i --no-absolute-filenames -D ${root} < a.cpio`,
      "cpio -i --no-absolute-filenames -D /tmp/t-x/o < a.cpio",
    ],
    [
      `cpio -i --no-absolute-filenames --directory=${root} < a.cpio`,
      "cpio -i --no-absolute-filenames --directory=/tmp/t-x/o < a.cpio",
    ],
    [
      `cd ${root} && bsdcpio -i < /tmp/t-x/a.cpio`,
      "bsdcpio -i < /tmp/t-x/a.cpio",
    ],
    [`cpio -o -O ${root}/a.cpio < l`, "cpio -o -O /tmp/t-x/a.cpio < l"],
    [`cpio -o -F ${root}/a.cpio < l`, "cpio -o -F /tmp/t-x/a.cpio < l"],
    [`cpio -o --file=${root}/a.cpio < l`, "cpio -o --file=/tmp/t-x/a.cpio < l"],
  ]);

  it.each([
    // A host before a colon runs rsh.
    ["cpio -o -F h:a.cpio < l", "cpio -o --force-local -F h:a.cpio < l"],
    ["cpio -it -I u@h:a.cpio", "cpio -it -I /tmp/t-x/a.cpio"],
    [
      "cpio -o --rsh-command=sh -F /tmp/t-x/a.cpio < l",
      "cpio -o -F /tmp/t-x/a.cpio < l",
    ],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    denies(line);
  });

  it.each([
    `cpio -t < ${root}/a.cpio`,
    `cpio -it < ${root}/a.cpio`,
    `cpio -i --to-stdout < ${root}/a.cpio`,
    `cpio -o < l > /tmp/t-x/a.cpio`,
    `cd ${root} && find . | cpio -o > /tmp/t-x/a.cpio`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("pax and ar", () => {
  it("denies pax read and copy modes as any path", () => {
    deniesAnyPath("pax -r -f /tmp/t-x/a.tar", "-r");
    deniesAnyPath("pax -rw src /tmp/t-x/o", "-r");
    allows("pax -f /tmp/t-x/a.tar");
  });

  eachPair([
    [`pax -w -f ${root}/a.tar src`, "pax -w -f /tmp/t-x/a.tar src"],
    [`ar rc ${root}/a.a o.o`, "ar rc /tmp/t-x/a.a o.o"],
    [`ar -rcs ${root}/a.a o.o`, "ar -rcs /tmp/t-x/a.a o.o"],
    [`ar q ${root}/a.a o.o`, "ar q /tmp/t-x/a.a o.o"],
    [`ar d ${root}/a.a m.o`, "ar d /tmp/t-x/a.a m.o"],
    [`ar s ${root}/a.a`, "ar s /tmp/t-x/a.a"],
    // A relpos word, then the archive.
    [`ar ma p.o ${root}/a.a m.o`, "ar ma p.o /tmp/t-x/a.a m.o"],
    [`ar rb p.o ${root}/a.a m.o`, "ar rb p.o /tmp/t-x/a.a m.o"],
    // x writes into the working folder, or --output.
    [`cd ${root} && ar x /tmp/t-x/a.a`, "ar x /tmp/t-x/a.a"],
    [`cd ${root} && ar xN 2 /tmp/t-x/a.a m.o`, "ar xN 2 /tmp/t-x/a.a m.o"],
    [`ar x --output ${root} a.a`, "ar x --output /tmp/t-x/o a.a"],
    [`ar x --output=${root} a.a`, "ar x --output=/tmp/t-x/o a.a"],
    // An option the table does not know may take the next word.
    [`ar --no-such rc a.a ${root}/x`, `ar rc a.a ${root}/x`],
    // Options before the key: the first operand is then the key (probed
    // on GNU ar 2.42: each line below wrote its archive or folder).
    [`ar -v rc ${root}/a.a o.o`, "ar -v rc /tmp/t-x/a.a o.o"],
    [`ar -U rc ${root}/a.a o.o`, "ar -U rc /tmp/t-x/a.a o.o"],
    [
      `ar --target=elf64-x86-64 rc ${root}/a.a o.o`,
      "ar --target=elf64-x86-64 rc /tmp/t-x/a.a o.o",
    ],
    [
      `ar --output ${root} x /tmp/t-x/a.a`,
      "ar --output /tmp/t-x/o x /tmp/t-x/a.a",
    ],
    [
      `cd ${root} && ar --record-libdeps l x /tmp/t-x/a.a`,
      "ar --record-libdeps l x /tmp/t-x/a.a",
    ],
    // Until it has an operation, ar reads each next word as a key, also
    // after `--` (probed on GNU ar 2.42: each line wrote its archive).
    [`ar -- rc ${root}/a.a o.o`, "ar -- rc /tmp/t-x/a.a o.o"],
    [`ar -v -- rc ${root}/a.a o.o`, "ar -v -- rc /tmp/t-x/a.a o.o"],
    [`ar v rc ${root}/a.a o.o`, "ar v rc /tmp/t-x/a.a o.o"],
    [`ar -v v rc ${root}/a.a o.o`, "ar -v v rc /tmp/t-x/a.a o.o"],
    // ranlib is ar s: it rewrites each archive.
    [`ranlib ${root}/a.a`, "ranlib /tmp/t-x/a.a"],
    [`ranlib -D ${root}/a.a`, "ranlib -D /tmp/t-x/a.a"],
    [`ranlib /tmp/t-x/b.a ${root}/a.a`, "ranlib /tmp/t-x/b.a /tmp/t-x/c.a"],
  ]);

  it("denies ar P, which keeps full names, as any path", () => {
    deniesAnyPath("ar xP /tmp/t-x/a.a", "P", "ar x /tmp/t-x/a.a");
  });

  it.each([
    // An MRI script on stdin names any archive.
    ["ar -M < /tmp/t-x/s", "ar t /tmp/t-x/a.a"],
    // Options from a file, and a plugin the hook cannot read.
    ["ar @/tmp/t-x/opts", "ar t /tmp/t-x/a.a"],
    ["ar --plugin /tmp/t-x/p.so t /tmp/t-x/a.a", "ar t /tmp/t-x/a.a"],
    ["ranlib --plugin /tmp/t-x/p.so /tmp/t-x/a.a", "ranlib /tmp/t-x/a.a"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    denies(line);
  });

  it.each([
    `ar t ${root}/a.a`,
    `ar p ${root}/a.a`,
    `ar rc /tmp/t-x/a.a ${root}/x`,
    `pax -w ${root} > /tmp/t-x/a.tar`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("bsdtar", () => {
  eachPair([
    [`bsdtar -xf a.tar -C ${root}`, "bsdtar -xf a.tar -C /tmp/t-x/o"],
    [`cd ${root} && bsdtar -xf /tmp/t-x/a.tar`, "bsdtar -xf /tmp/t-x/a.tar"],
    [`bsdtar -cf ${root}/a.tar src`, "bsdtar -cf /tmp/t-x/a.tar src"],
    // bsdtar's -L is a flag: -C follows. GNU tar's -L takes "-C" as its
    // value, so only the bsdtar reading sees the -C. The name tar is read
    // both ways.
    [`tar -xL -C ${root} -f a.tar`, "tar -xL -C /tmp/t-x/o -f a.tar"],
    [`bsdtar -xL -C ${root} -f a.tar`, "bsdtar -xL -C /tmp/t-x/o -f a.tar"],
  ]);

  it("denies -P as any path", () => {
    deniesAnyPath("bsdtar -xPf a.tar -C /tmp/t-x/o", "-P");
    allows("bsdtar -xf a.tar -C /tmp/t-x/o");
  });

  it("refuses a compress program in both readings", () => {
    allows("bsdtar -xf a.tar -C /tmp/t-x/o");
    expect(
      reason("bsdtar --use-compress-program=sh -xf a.tar -C /tmp/t-x/o"),
    ).toBe(codeOption);
  });

  // bsdtar's -s takes the rest of its word, here "f": no archive is named,
  // and the office-state name is a member bsdtar reads.
  it("reads bsdtar only as bsdtar", () => {
    allows(`bsdtar -csf ${root}/a.tar src`);
    deniesWrite(`tar -csf ${root}/a.tar src`);
  });
});

describe("gpg", () => {
  eachPair([
    // The task's line.
    ["gpg -o ~/.isomux/x -d a", "gpg -o /tmp/t-x/x -d a"],
    [`gpg -o ${root}/x -d a`, "gpg -o /tmp/t-x/x -d a"],
    [`gpg -o${root}/x -d a`, "gpg -o/tmp/t-x/x -d a"],
    [`gpg --output ${root}/x -d a`, "gpg --output /tmp/t-x/x -d a"],
    [`gpg --output=${root}/x -d a`, "gpg --output=/tmp/t-x/x -d a"],
    [`gpg --outp ${root}/x -d a`, "gpg --outp /tmp/t-x/x -d a"],
    [`gpg2 -o ${root}/x -d a`, "gpg2 -o /tmp/t-x/x -d a"],
    // An input's output sits next to it: F.gpg, F.asc, F.sig, or F
    // without its suffix.
    [`gpg -c ${root}/x`, "gpg -c /tmp/t-x/x"],
    [`gpg --armor --sign ${root}/x`, "gpg --armor --sign /tmp/t-x/x"],
    [`gpg ${up}/${name}.gpg`, `gpg /tmp/t-x/${name}.gpg`],
    [
      `gpg --decrypt-files ${up}/${name}.gpg`,
      `gpg --decrypt-files /tmp/t-x/${name}.gpg`,
    ],
    // Files the options name.
    [
      `gpg --homedir ${root} --list-keys`,
      "gpg --homedir /tmp/t-x/g --list-keys",
    ],
    [
      `gpg --keyring ${root}/k --import a`,
      "gpg --keyring /tmp/t-x/k --import a",
    ],
    [
      `gpg --status-file ${root}/s --verify a`,
      "gpg --status-file /tmp/t-x/s --verify a",
    ],
    [
      `gpg --log-file ${root}/l --verify a`,
      "gpg --log-file /tmp/t-x/l --verify a",
    ],
    [
      `gpg --trustdb-name ${root}/t --list-keys`,
      "gpg --trustdb-name /tmp/t-x/t --list-keys",
    ],
  ]);

  it("denies --use-embedded-filename, which takes the name from the file", () => {
    allows("gpg -d a.gpg");
    denies("gpg --use-embedded-filename -d a.gpg");
  });

  it.each([
    ["gpg --exec-path /tmp/t-x/b --list-keys", "gpg --list-keys"],
    ["gpg --photo-viewer sh --list-keys", "gpg --list-keys"],
    ["gpg --agent-program /tmp/t-x/b --list-keys", "gpg --list-keys"],
    ["gpg --dirmngr-program /tmp/t-x/b --list-keys", "gpg --list-keys"],
    ["gpg --load-extension x --list-keys", "gpg --list-keys"],
    ["gpg --options /tmp/t-x/c --list-keys", "gpg --list-keys"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    denies(line);
  });

  it.each([
    "gpg --list-keys",
    "gpg -d /tmp/t-x/a.gpg > /tmp/t-x/o",
    "gpg -o - -d /tmp/t-x/a.gpg",
    `gpg --verify /tmp/t-x/a.sig /tmp/t-x/a`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("ssh-keygen", () => {
  eachPair([
    [
      `ssh-keygen -t ed25519 -N '' -f ${root}/k`,
      "ssh-keygen -t ed25519 -N '' -f /tmp/t-x/k",
    ],
    [`ssh-keygen -f${root}/k -N ''`, "ssh-keygen -f/tmp/t-x/k -N ''"],
    // Every mode counts as writing its -f file.
    [`ssh-keygen -y -f ${root}/k`, "ssh-keygen -y -f /tmp/t-x/k"],
    [`ssh-keygen -R h -f ${root}/kh`, "ssh-keygen -R h -f /tmp/t-x/kh"],
    [`ssh-keygen -A -f ${root}`, "ssh-keygen -A -f /tmp/t-x/o"],
    // An operand gets its own output: F.sig, F-cert.pub.
    [
      `ssh-keygen -Y sign -f /tmp/t-x/k -n file ${root}/x`,
      "ssh-keygen -Y sign -f /tmp/t-x/k -n file /tmp/t-x/x",
    ],
    [
      `ssh-keygen -s /tmp/t-x/ca -I id ${root}/k.pub`,
      "ssh-keygen -s /tmp/t-x/ca -I id /tmp/t-x/k.pub",
    ],
    // -K writes the keys into the working folder.
    [`cd ${root} && ssh-keygen -K`, "ssh-keygen -K"],
    // -O values that name a file.
    [
      `ssh-keygen -t ed25519-sk -O write-attestation=${root}/a -f /tmp/t-x/k`,
      "ssh-keygen -t ed25519-sk -O write-attestation=/tmp/t-x/a -f /tmp/t-x/k",
    ],
    [
      `ssh-keygen -M screen -O checkpoint=${root}/c -f /tmp/t-x/m /tmp/t-x/o`,
      "ssh-keygen -M screen -O checkpoint=/tmp/t-x/c -f /tmp/t-x/m /tmp/t-x/o",
    ],
  ]);

  it.each([
    // A library ssh-keygen loads.
    ["ssh-keygen -D /tmp/t-x/p.so", "ssh-keygen -l -f /tmp/t-x/k"],
    [
      "ssh-keygen -w /tmp/t-x/p.so -t ed25519-sk -f /tmp/t-x/k",
      "ssh-keygen -t ed25519-sk -f /tmp/t-x/k",
    ],
    // An -O value the hook cannot read may name a file.
    ['read o; ssh-keygen -O "$o" -f /tmp/t-x/k', "ssh-keygen -f /tmp/t-x/k"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    denies(line);
  });

  it.each(["ssh-keygen -t ed25519 -N ''", "ssh-keygen -l -f /tmp/t-x/k"])(
    "allows %p",
    (command) => {
      allows(command);
    },
  );
});

describe("uudecode, age and mktemp", () => {
  it("denies uudecode without -o as any path", () => {
    deniesAnyPath(
      "uudecode /tmp/t-x/a.uu",
      "-o",
      "uudecode -o /tmp/t-x/o /tmp/t-x/a.uu",
    );
  });

  eachPair([
    [`uudecode -o ${root}/x a.uu`, "uudecode -o /tmp/t-x/x a.uu"],
    [`age -d -i k -o ${root}/x a.age`, "age -d -i k -o /tmp/t-x/x a.age"],
    [`age -r R -o ${root}/x a`, "age -r R -o /tmp/t-x/x a"],
    [`mktemp -p ${root}`, "mktemp -p /tmp/t-x"],
    [`mktemp --tmpdir=${root}`, "mktemp --tmpdir=/tmp/t-x"],
    [`mktemp ${root}/x.XXXXXX`, "mktemp /tmp/t-x/x.XXXXXX"],
    [`mktemp -d ${root}/x.XXXXXX`, "mktemp -d /tmp/t-x/x.XXXXXX"],
  ]);

  it.each([`age -r R ${root}/x > /tmp/t-x/o`, "mktemp", "mktemp -d"])(
    "allows %p",
    (command) => {
      allows(command);
    },
  );
});

describe("bsdunzip, dpkg-deb, sdiff, ditto, mkfile and unshar", () => {
  eachPair([
    [`bsdunzip a.zip -d ${root}`, "bsdunzip a.zip -d /tmp/t-x/o"],
    [`bsdunzip -d ${root} a.zip`, "bsdunzip -d /tmp/t-x/o a.zip"],
    [`cd ${root} && bsdunzip /tmp/t-x/a.zip`, "bsdunzip /tmp/t-x/a.zip"],
    [`dpkg-deb -x a.deb ${root}`, "dpkg-deb -x a.deb /tmp/t-x/o"],
    [`dpkg-deb --extract a.deb ${root}`, "dpkg-deb --extract a.deb /tmp/t-x/o"],
    [`dpkg-deb -X a.deb ${root}`, "dpkg-deb -X a.deb /tmp/t-x/o"],
    [`dpkg-deb -R a.deb ${root}`, "dpkg-deb -R a.deb /tmp/t-x/o"],
    [`dpkg-deb -e a.deb ${root}`, "dpkg-deb -e a.deb /tmp/t-x/o"],
    [`dpkg-deb -b src ${root}/a.deb`, "dpkg-deb -b src /tmp/t-x/a.deb"],
    [`dpkg-deb --build src ${root}`, "dpkg-deb --build src /tmp/t-x/o"],
    [`sdiff -o ${root}/x a b`, "sdiff -o /tmp/t-x/x a b"],
    [`sdiff --output=${root}/x a b`, "sdiff --output=/tmp/t-x/x a b"],
    [`ditto src ${root}`, "ditto src /tmp/t-x/o"],
    [`ditto -x -k a.zip ${root}`, "ditto -x -k a.zip /tmp/t-x/o"],
    [`ditto -c -k src ${root}/a.zip`, "ditto -c -k src /tmp/t-x/a.zip"],
    [`mkfile 1m ${root}/x`, "mkfile 1m /tmp/t-x/x"],
  ]);

  it("refuses unshar, which runs its archive with sh", () => {
    allows("shar a b > /tmp/t-x/a.shar");
    denies("unshar /tmp/t-x/a.shar");
  });

  it.each([
    `dpkg-deb -c ${root}/a.deb`,
    `dpkg-deb -I ${root}/a.deb`,
    `sdiff ${root}/a /tmp/t-x/b`,
    `ditto ${root} /tmp/t-x/o`,
  ])("allows %p", (command) => {
    allows(command);
  });
});

describe("operand writers", () => {
  eachPair([
    // The task's lines.
    ["sponge ~/.isomux/x", "sponge /tmp/t-x/x"],
    ["shred -u ~/.isomux/x", "shred -u /tmp/t-x/x"],
    ["unlink ~/.isomux/x", "unlink /tmp/t-x/x"],
    [`sponge -a ${root}/x`, "sponge -a /tmp/t-x/x"],
    [`shred ${root}/x`, "shred /tmp/t-x/x"],
    [`shred -n 3 ${root}/x`, "shred -n 3 /tmp/t-x/x"],
    [`chgrp staff ${root}/x`, "chgrp staff /tmp/t-x/x"],
    [`link /tmp/t-x/a ${root}/x`, "link /tmp/t-x/a /tmp/t-x/b"],
    // A hard link to a state file writes it through the new name.
    [`link ${root}/x /tmp/t-x/a`, "link /tmp/t-x/b /tmp/t-x/a"],
    [`mkfifo ${root}/x`, "mkfifo /tmp/t-x/x"],
    [`mkfifo -m 600 ${root}/x`, "mkfifo -m 600 /tmp/t-x/x"],
    // -Z is a flag: the next word is the operand.
    [`mkfifo -Z ${root}/x`, "mkfifo -Z /tmp/t-x/x"],
    [`mknod ${root}/x p`, "mknod /tmp/t-x/x p"],
    [`mknod -Z ${root}/x p`, "mknod -Z /tmp/t-x/x p"],
    [`fallocate -l 1M ${root}/x`, "fallocate -l 1M /tmp/t-x/x"],
    [`fallocate -o 0 -l 1M ${root}/x`, "fallocate -o 0 -l 1M /tmp/t-x/x"],
  ]);

  // An option's value is no operand.
  it.each([
    "shred -n 3 /tmp/t-x/x",
    "shred --iterations=3 /tmp/t-x/x",
    "mkfifo -m 600 /tmp/t-x/x",
    "mknod -m 600 /tmp/t-x/x p",
    "fallocate -l 1M /tmp/t-x/x",
    "fallocate -o 4096 -l 1M /tmp/t-x/x",
  ])("allows %p in office state", (command) => {
    expect(decide("shred 3", inRoot).decision).toBe("deny");
    allows(command, inRoot);
  });

  it.each([`jq . ${root}/x | sponge /tmp/t-x/x`, "sponge /tmp/t-x/x"])(
    "allows %p",
    (command) => {
      allows(command);
    },
  );
});

describe("an environment variable that adds options or a program", () => {
  // Each row: the line, and its twin without the variable.
  it.each([
    ["ZIPOPT=-m zip a.zip /tmp/t-x/x", "zip a.zip /tmp/t-x/x"],
    ["ZIP=-m zip a.zip /tmp/t-x/x", "zip a.zip /tmp/t-x/x"],
    ["export ZIPOPT=-m; zip a.zip /tmp/t-x/x", "zip a.zip /tmp/t-x/x"],
    [
      "ZIPOPT=-m find . -name x -exec zip a.zip {} +",
      "find . -name x -exec zip a.zip {} +",
    ],
    [`GNUPGHOME=${root} gpg --list-keys`, "gpg --list-keys"],
    ["GNUPGHOME=/tmp/t-x/g gpg --list-keys", "gpg --list-keys"],
    [
      "SSH_SK_HELPER=/tmp/t-x/b ssh-keygen -t ed25519-sk -f /tmp/t-x/k",
      "ssh-keygen -t ed25519-sk -f /tmp/t-x/k",
    ],
    [
      "SSH_SK_PROVIDER=/tmp/t-x/p.so ssh-keygen -t ed25519-sk -f /tmp/t-x/k",
      "ssh-keygen -t ed25519-sk -f /tmp/t-x/k",
    ],
    [
      "SSH_ASKPASS=/tmp/t-x/b ssh-keygen -p -f /tmp/t-x/k",
      "ssh-keygen -p -f /tmp/t-x/k",
    ],
    [`TMPDIR=${root} mktemp`, "mktemp"],
    ["TMPDIR=/tmp/t-x/o mktemp", "mktemp"],
  ])("denies %p, allows %p", (line, twin) => {
    allows(twin);
    denies(line);
  });

  it.each(["ZIP_LEVEL=9 zip a.zip /tmp/t-x/x", "GNUPGHOMES=x gpg --list-keys"])(
    "allows %p",
    (command) => {
      allows(command);
    },
  );
});

describe("an unknown word in a packer", () => {
  // A file named -m or -TT changes what zip does: the fixed line takes
  // `--` (task fbfeac7f's rule).
  it.each([
    ['read f; zip /tmp/t-x/a.zip "$f"', 'read f; zip /tmp/t-x/a.zip -- "$f"'],
    ['read f; 7z a /tmp/t-x/a.7z "$f"', 'read f; 7z a /tmp/t-x/a.7z -- "$f"'],
    [
      'read f; timeout 5 zip /tmp/t-x/a.zip "$f"',
      'read f; timeout 5 zip /tmp/t-x/a.zip -- "$f"',
    ],
    [
      'read f; { zip /tmp/t-x/a.zip "$f"; }',
      'read f; { zip /tmp/t-x/a.zip -- "$f"; }',
    ],
    ["zip /tmp/t-x/a.zip *", "zip /tmp/t-x/a.zip -- *"],
  ])("refuses %p and shows %p", (line, fix) => {
    const result = decide(line);
    expect(result.decision).toBe("deny");
    expect(result.decision === "deny" ? result.fix : undefined).toBe(fix);
    allows(fix);
  });

  // The name sponge or shred writes is a write target: no line fixes it.
  it.each(['read f; sponge "$f"', 'read f; shred -u -- "$f"'])(
    "refuses %p",
    (command) => {
      denies(command);
    },
  );
});
