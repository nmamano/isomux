// The system calls a sandboxed app may not make, as the classic BPF program
// bwrap takes on --seccomp. A denylist on top of the namespaces: it makes the
// kernel's surface smaller, it is not the wall.

export type SeccompArch = "x64" | "arm64";

interface Table {
  // AUDIT_ARCH_*.
  audit: number;
  socket: number;
  setsockopt: number;
  denied: readonly number[];
}

// The same numbers on both: the calls added since Linux 5.0.
const NEW_CALLS = [
  428, // open_tree
  429, // move_mount
  430, // fsopen
  431, // fsconfig
  432, // fsmount
  433, // fspick
  438, // pidfd_getfd
  442, // mount_setattr
  443, // quotactl_fd
  467, // open_tree_attr
];
// io_uring_setup, _enter, _register. Runtimes fall back to epoll on ENOSYS.
const IO_URING = [425, 426, 427];

const TABLES: Record<SeccompArch, Table> = {
  // arch/x86/entry/syscalls/syscall_64.tbl
  x64: {
    audit: 0xc000003e,
    socket: 41,
    setsockopt: 54,
    denied: [
      101, // ptrace
      103, // syslog
      155, // pivot_root
      163, // acct
      165, // mount
      166, // umount2
      167, // swapon
      168, // swapoff
      169, // reboot
      172, // iopl
      173, // ioperm
      175, // init_module
      176, // delete_module
      179, // quotactl
      246, // kexec_load
      248, // add_key
      249, // request_key
      250, // keyctl
      272, // unshare
      298, // perf_event_open
      300, // fanotify_init
      304, // open_by_handle_at
      308, // setns
      310, // process_vm_readv
      311, // process_vm_writev
      312, // kcmp
      313, // finit_module
      320, // kexec_file_load
      321, // bpf
      323, // userfaultfd
      ...NEW_CALLS,
    ],
  },
  // include/uapi/asm-generic/unistd.h
  arm64: {
    audit: 0xc00000b7,
    socket: 198,
    setsockopt: 208,
    denied: [
      39, // umount2
      40, // mount
      41, // pivot_root
      60, // quotactl
      89, // acct
      97, // unshare
      104, // kexec_load
      105, // init_module
      106, // delete_module
      116, // syslog
      117, // ptrace
      142, // reboot
      217, // add_key
      218, // request_key
      219, // keyctl
      224, // swapon
      225, // swapoff
      241, // perf_event_open
      262, // fanotify_init
      265, // open_by_handle_at
      268, // setns
      270, // process_vm_readv
      271, // process_vm_writev
      272, // kcmp
      273, // finit_module
      280, // bpf
      282, // userfaultfd
      294, // kexec_file_load
      ...NEW_CALLS,
    ],
  },
};

const EPERM = 1;
const ENOSYS = 38;
const EAFNOSUPPORT = 97;
const ALLOW = 0x7fff0000;
const KILL_PROCESS = 0x80000000;
const errnoAction = (errno: number) => 0x00050000 | errno;

// Offsets in struct seccomp_data. Of an argument only the low half: the kernel
// reads these arguments as 32-bit numbers and ignores the rest.
const NR = 0;
const ARCH = 4;
const arg = (index: number) => 16 + index * 8;

const AF_UNIX = 1;
const AF_INET = 2;
const AF_INET6 = 10;
const AF_NETLINK = 16;
const NETLINK_ROUTE = 0;
const SOL_SOCKET = 1;
const SO_BINDTODEVICE = 25;
const SO_BINDTOIFINDEX = 62;

type Instruction = [code: number, jt: number, jf: number, k: number];
const load = (offset: number): Instruction => [0x20, 0, 0, offset];
const ret = (action: number): Instruction => [0x06, 0, 0, action];
// Skip `no` instructions when the loaded value is not `k`.
const unlessEqual = (k: number, no: number): Instruction => [0x15, 0, no, k];
const ifEqual = (k: number, yes: number): Instruction => [0x15, yes, 0, k];

export function seccompProgram(arch: SeccompArch): Uint8Array {
  const table = TABLES[arch];
  const code: Instruction[] = [
    load(ARCH),
    ifEqual(table.audit, 1),
    ret(KILL_PROCESS),
    load(NR),
    // The x32 calls: the same calls under a second set of numbers.
    [0x35, 0, 1, 0x40000000],
    ret(errnoAction(EPERM)),
  ];
  for (const nr of table.denied)
    code.push(unlessEqual(nr, 1), ret(errnoAction(EPERM)));
  for (const nr of IO_URING)
    code.push(unlessEqual(nr, 1), ret(errnoAction(ENOSYS)));
  const socket: Instruction[] = [
    load(arg(0)),
    ifEqual(AF_UNIX, 5),
    ifEqual(AF_INET, 4),
    ifEqual(AF_INET6, 3),
    unlessEqual(AF_NETLINK, 3),
    load(arg(2)),
    unlessEqual(NETLINK_ROUTE, 1),
    ret(ALLOW),
    ret(errnoAction(EAFNOSUPPORT)),
  ];
  code.push(unlessEqual(table.socket, socket.length), ...socket);
  const setsockopt: Instruction[] = [
    load(arg(1)),
    unlessEqual(SOL_SOCKET, 4),
    load(arg(2)),
    ifEqual(SO_BINDTODEVICE, 1),
    unlessEqual(SO_BINDTOIFINDEX, 1),
    ret(errnoAction(EPERM)),
  ];
  code.push(unlessEqual(table.setsockopt, setsockopt.length), ...setsockopt);
  code.push(ret(ALLOW));

  const view = new DataView(new ArrayBuffer(code.length * 8));
  code.forEach(([op, jt, jf, k], i) => {
    view.setUint16(i * 8, op, true);
    view.setUint8(i * 8 + 2, jt);
    view.setUint8(i * 8 + 3, jf);
    view.setUint32(i * 8 + 4, k, true);
  });
  return new Uint8Array(view.buffer);
}
