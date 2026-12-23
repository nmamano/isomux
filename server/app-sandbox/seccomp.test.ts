// The system call list, run through a small interpreter of the BPF subset that
// seccomp uses: what the program answers, not how it is built.

import { describe, expect, it } from "bun:test";
import { seccompProgram, type SeccompArch } from "./seccomp.ts";

const ALLOW = "allow";
const EPERM = 1;
const ENOSYS = 38;

interface Call {
  nr: number;
  arch: number;
  args?: bigint[];
}

// Answers "allow", an errno, or "kill".
function run(program: Uint8Array, call: Call): string | number {
  expect(program.length % 8).toBe(0);
  const data = new DataView(new ArrayBuffer(64));
  data.setInt32(0, call.nr, true);
  data.setUint32(4, call.arch, true);
  (call.args ?? []).forEach((arg, i) =>
    data.setBigUint64(16 + i * 8, arg, true),
  );
  const code = new DataView(program.buffer, program.byteOffset, program.length);
  let a = 0;
  let pc = 0;
  for (let steps = 0; steps < 5000; steps++) {
    const at = pc * 8;
    if (at >= program.length) throw new Error("ran off the program");
    const op = code.getUint16(at, true);
    const jt = code.getUint8(at + 2);
    const jf = code.getUint8(at + 3);
    const k = code.getUint32(at + 4, true);
    pc++;
    const jump = (yes: boolean) => (pc += yes ? jt : jf);
    switch (op) {
      case 0x20:
        a = data.getUint32(k, true);
        break;
      case 0x54:
        a = (a & k) >>> 0;
        break;
      case 0x05:
        pc += k;
        break;
      case 0x15:
        jump(a === k);
        break;
      case 0x25:
        jump(a > k);
        break;
      case 0x35:
        jump(a >= k);
        break;
      case 0x45:
        jump((a & k) !== 0);
        break;
      case 0x06: {
        const action = (k & 0x7fff0000) >>> 0;
        if (k === 0x7fff0000) return ALLOW;
        if (action === 0x00050000) return k & 0xffff;
        return "kill";
      }
      default:
        throw new Error(`instruction 0x${op.toString(16)} is not known here`);
    }
  }
  throw new Error("no answer");
}

// Numbers from the kernel's tables (arch/x86/entry/syscalls/syscall_64.tbl and
// include/uapi/asm-generic/unistd.h).
const TABLES: Record<
  SeccompArch,
  {
    arch: number;
    foreign: number;
    socket: number;
    setsockopt: number;
    denied: Record<string, number>;
    normal: Record<string, number>;
  }
> = {
  x64: {
    arch: 0xc000003e,
    foreign: 0x40000003,
    socket: 41,
    setsockopt: 54,
    denied: {
      ptrace: 101,
      pivot_root: 155,
      mount: 165,
      umount2: 166,
      init_module: 175,
      delete_module: 176,
      kexec_load: 246,
      add_key: 248,
      request_key: 249,
      keyctl: 250,
      unshare: 272,
      perf_event_open: 298,
      setns: 308,
      finit_module: 313,
      kexec_file_load: 320,
      bpf: 321,
      userfaultfd: 323,
      open_tree: 428,
      move_mount: 429,
      fsopen: 430,
      fsconfig: 431,
      fsmount: 432,
      fspick: 433,
      mount_setattr: 442,
    },
    normal: {
      read: 0,
      mmap: 9,
      ioctl: 16,
      connect: 42,
      bind: 49,
      clone: 56,
      execve: 59,
      futex: 202,
      epoll_wait: 232,
      openat: 257,
      memfd_create: 319,
      statx: 332,
      clone3: 435,
    },
  },
  arm64: {
    arch: 0xc00000b7,
    foreign: 0x40000028,
    socket: 198,
    setsockopt: 208,
    denied: {
      umount2: 39,
      mount: 40,
      pivot_root: 41,
      unshare: 97,
      kexec_load: 104,
      init_module: 105,
      delete_module: 106,
      ptrace: 117,
      add_key: 217,
      request_key: 218,
      keyctl: 219,
      perf_event_open: 241,
      setns: 268,
      finit_module: 273,
      bpf: 280,
      userfaultfd: 282,
      kexec_file_load: 294,
      open_tree: 428,
      move_mount: 429,
      fsopen: 430,
      fsconfig: 431,
      fsmount: 432,
      fspick: 433,
      mount_setattr: 442,
    },
    normal: {
      ioctl: 29,
      openat: 56,
      read: 63,
      futex: 98,
      bind: 200,
      connect: 203,
      clone: 220,
      execve: 221,
      mmap: 222,
      memfd_create: 279,
      statx: 291,
      clone3: 435,
    },
  },
};

const HIGH = 1n << 32n;

for (const name of ["x64", "arm64"] as const) {
  const t = TABLES[name];
  describe(`app-sandbox: system calls on ${name}`, () => {
    const program = () => seccompProgram(name);
    const ask = (nr: number, ...args: bigint[]) =>
      run(program(), { nr, arch: t.arch, args });

    it("lets a normal program run", () => {
      for (const [call, nr] of Object.entries(t.normal))
        expect([call, ask(nr)]).toEqual([call, ALLOW]);
    });

    it("denies each call of the list", () => {
      for (const [call, nr] of Object.entries(t.denied))
        expect([call, ask(nr)]).toEqual([call, expect.any(Number)]);
    });

    // A runtime falls back to epoll on ENOSYS, not on EPERM.
    it("says that io_uring is not there", () => {
      for (const nr of [425, 426, 427]) expect(ask(nr)).toBe(ENOSYS);
    });

    it("refuses another architecture, whatever the number", () => {
      for (const nr of [t.normal.read, t.normal.execve, 1])
        expect(run(program(), { nr, arch: t.foreign })).not.toBe(ALLOW);
    });

    it("allows only unix, internet and route sockets", () => {
      const socket = (family: number, protocol = 0) =>
        ask(t.socket, BigInt(family), 1n, BigInt(protocol));
      for (const family of [1, 2, 10]) expect(socket(family)).toBe(ALLOW);
      expect(socket(2, 17)).toBe(ALLOW); // UDP by name
      expect(socket(16, 0)).toBe(ALLOW); // NETLINK_ROUTE
      expect(socket(16, 12)).not.toBe(ALLOW); // NETLINK_NETFILTER
      for (const family of [17, 38, 40, 44])
        // packet, alg, vsock, xdp
        expect(socket(family)).not.toBe(ALLOW);
    });

    // SO_BINDTODEVICE (25) and SO_BINDTOIFINDEX (62) skip the routes.
    it("denies binding a socket to a device, and no other option", () => {
      const option = (level: bigint, opt: bigint) =>
        ask(t.setsockopt, 3n, level, opt);
      expect(option(1n, 25n)).toBe(EPERM);
      expect(option(1n, 62n)).toBe(EPERM);
      expect(option(1n, 2n)).toBe(ALLOW); // SO_REUSEADDR
      expect(option(6n, 25n)).toBe(ALLOW); // another level
    });

    // The kernel reads these arguments as 32-bit ints and ignores the rest of
    // the register. MUTANT: the program compares the high word too, and lets
    // everything unknown through.
    it("is not misled by the unused half of an argument", () => {
      expect(ask(t.socket, HIGH + 17n, 3n, 0n)).not.toBe(ALLOW);
      expect(ask(t.setsockopt, 3n, HIGH + 1n, HIGH + 25n)).toBe(EPERM);
    });
  });
}

// The same calls under a second set of numbers (bit 30).
it("app-sandbox: x64 refuses the x32 numbers", () => {
  const program = seccompProgram("x64");
  for (const nr of [0, 101, 165, 321])
    expect(
      run(program, { nr: 0x40000000 + nr, arch: TABLES.x64.arch }),
    ).not.toBe(ALLOW);
});
