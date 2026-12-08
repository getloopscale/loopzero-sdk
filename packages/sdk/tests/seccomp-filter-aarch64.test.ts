// OC-133: the seccomp program for aarch64 hosts (NVIDIA Jetson, Graviton, Raspberry Pi 5).
//
// The x86_64 program is pinned structurally in `seccomp-filter.test.ts`. This file adds what a
// structural check cannot give: it RUNS both programs through a classic-BPF interpreter over
// `struct seccomp_data` and asserts that each architecture reaches the same verdict for the same
// syscall. The syscall numbers below are copied from the kernel's uapi headers
// (`asm-generic/unistd.h` for aarch64, `syscall_64.tbl` for x86_64), independently of the table
// in `src/sandbox/seccomp.ts`, so a wrong number in the source fails here.
//
// What this cannot prove without an aarch64 kernel: that the kernel accepts the program through
// `bwrap --seccomp` and that a real `ptrace`/`connect` from a confined process returns EPERM.
// `linux-sandbox-integration.test.ts` proves that on x86_64; on aarch64 it needs an arm64 host.

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { buildSeccompFilter } from "../src/sandbox/seccomp.js";
import { SandboxNotAvailableError } from "../src/sandbox/types.js";

const ALLOW = 0x7fff0000;
const EPERM = 0x00050001;
const KILL = 0x80000000;

const AUDIT_ARCH_X86_64 = 0xc000003e;
const AUDIT_ARCH_AARCH64 = 0xc00000b7;
const AUDIT_ARCH_ARM = 0x40000028; // AArch32 compat tasks on an aarch64 kernel
const AUDIT_ARCH_I386 = 0x40000003;

const AF_UNIX = 1;
const AF_INET = 2;

type Arch = "x64" | "arm64";
type Syscall =
  | "read"
  | "execve"
  | "ptrace"
  | "process_vm_readv"
  | "process_vm_writev"
  | "io_uring_setup"
  | "io_uring_enter"
  | "io_uring_register"
  | "connect"
  | "accept"
  | "accept4"
  | "bind"
  | "listen"
  | "shutdown"
  | "sendto"
  | "sendmmsg"
  | "recvmmsg"
  | "socket"
  | "socketpair"
  | "recvfrom"
  | "sendmsg"
  | "getsockname"
  | "getpeername"
  | "setsockopt"
  | "getsockopt";

const NUMBERS: Record<Arch, Record<Syscall, number>> = {
  x64: {
    read: 0,
    execve: 59,
    ptrace: 101,
    process_vm_readv: 310,
    process_vm_writev: 311,
    io_uring_setup: 425,
    io_uring_enter: 426,
    io_uring_register: 427,
    connect: 42,
    accept: 43,
    accept4: 288,
    bind: 49,
    listen: 50,
    shutdown: 48,
    sendto: 44,
    sendmmsg: 307,
    recvmmsg: 299,
    socket: 41,
    socketpair: 53,
    recvfrom: 45,
    sendmsg: 46,
    getsockname: 51,
    getpeername: 52,
    setsockopt: 54,
    getsockopt: 55,
  },
  arm64: {
    read: 63,
    execve: 221,
    ptrace: 117,
    process_vm_readv: 270,
    process_vm_writev: 271,
    io_uring_setup: 425,
    io_uring_enter: 426,
    io_uring_register: 427,
    connect: 203,
    accept: 202,
    accept4: 242,
    bind: 200,
    listen: 201,
    shutdown: 210,
    sendto: 206,
    sendmmsg: 269,
    recvmmsg: 243,
    socket: 198,
    socketpair: 199,
    recvfrom: 207,
    sendmsg: 211,
    getsockname: 204,
    getpeername: 205,
    setsockopt: 208,
    getsockopt: 209,
  },
};

const AUDIT_ARCH: Record<Arch, number> = { x64: AUDIT_ARCH_X86_64, arm64: AUDIT_ARCH_AARCH64 };

/** One `sock_filter`: `{u16 code, u8 jt, u8 jf, u32 k}`, little-endian. */
interface Insn {
  code: number;
  jt: number;
  jf: number;
  k: number;
}

function decodeProgram(program: Buffer): Insn[] {
  const insns: Insn[] = [];
  for (let offset = 0; offset < program.length; offset += 8) {
    insns.push({
      code: program.readUInt16LE(offset),
      jt: program.readUInt8(offset + 2),
      jf: program.readUInt8(offset + 3),
      k: program.readUInt32LE(offset + 4),
    });
  }
  return insns;
}

/** `struct seccomp_data`: nr@0, arch@4, instruction_pointer@8, args[6]@16, little-endian. */
function seccompData(call: { nr: number; arch: number; arg0?: number }): Buffer {
  const data = Buffer.alloc(64);
  data.writeInt32LE(call.nr, 0);
  data.writeUInt32LE(call.arch, 4);
  data.writeUInt32LE(call.arg0 ?? 0, 16);
  return data;
}

type Outcome = { accumulator: number; skip: number } | { action: number };

/**
 * One instruction. Only the opcodes a seccomp program built here may use are implemented; any
 * other one fails the test instead of being guessed.
 */
function execute(insn: Insn, accumulator: number, data: Buffer): Outcome {
  switch (insn.code) {
    case 0x20: // BPF_LD | BPF_W | BPF_ABS
      return { accumulator: data.readUInt32LE(insn.k), skip: 0 };
    case 0x15: // BPF_JMP | BPF_JEQ | BPF_K
      return { accumulator, skip: accumulator === insn.k ? insn.jt : insn.jf };
    case 0x35: // BPF_JMP | BPF_JGE | BPF_K
      return { accumulator, skip: accumulator >= insn.k ? insn.jt : insn.jf };
    case 0x06: // BPF_RET | BPF_K
      return { action: insn.k };
    default:
      throw new Error(`opcode 0x${insn.code.toString(16)} is not one this interpreter runs`);
  }
}

/** Runs a classic-BPF seccomp program over one syscall and returns the action it returns. */
function runFilter(program: Buffer, call: { nr: number; arch: number; arg0?: number }): number {
  const insns = decodeProgram(program);
  const data = seccompData(call);
  let accumulator = 0;
  let pc = 0;
  for (let insn = insns[pc]; insn !== undefined; insn = insns[pc]) {
    const outcome = execute(insn, accumulator, data);
    if ("action" in outcome) return outcome.action;
    accumulator = outcome.accumulator;
    pc += 1 + outcome.skip;
  }
  throw new Error("the program ran past its last instruction without returning");
}

function verdict(arch: Arch, networkRestricted: boolean, syscall: Syscall, arg0?: number): number {
  const program = buildSeccompFilter({ networkRestricted, arch });
  return runFilter(program, { nr: NUMBERS[arch][syscall], arch: AUDIT_ARCH[arch], arg0 });
}

const ALWAYS_DENIED: Syscall[] = [
  "ptrace",
  "process_vm_readv",
  "process_vm_writev",
  "io_uring_setup",
  "io_uring_enter",
  "io_uring_register",
];
const NETWORK_DENIED: Syscall[] = [
  "connect",
  "accept",
  "accept4",
  "bind",
  "listen",
  "shutdown",
  "sendto",
  "sendmmsg",
  "recvmmsg",
];
const NEVER_DENIED: Syscall[] = [
  "read",
  "execve",
  "recvfrom",
  "sendmsg",
  "getsockname",
  "getpeername",
  "setsockopt",
  "getsockopt",
];

describe("the aarch64 seccomp program", () => {
  it("denies the always-denied syscalls with EPERM, network on or off", () => {
    for (const networkRestricted of [false, true]) {
      for (const syscall of ALWAYS_DENIED) {
        expect(verdict("arm64", networkRestricted, syscall), syscall).toBe(EPERM);
      }
    }
  });

  it("denies the address-taking network syscalls only when the network is restricted", () => {
    for (const syscall of NETWORK_DENIED) {
      expect(verdict("arm64", true, syscall), syscall).toBe(EPERM);
      expect(verdict("arm64", false, syscall), syscall).toBe(ALLOW);
    }
  });

  it("lets socket and socketpair open AF_UNIX and refuses AF_INET when restricted", () => {
    for (const syscall of ["socket", "socketpair"] as const) {
      expect(verdict("arm64", true, syscall, AF_UNIX), syscall).toBe(ALLOW);
      expect(verdict("arm64", true, syscall, AF_INET), syscall).toBe(EPERM);
      expect(verdict("arm64", false, syscall, AF_INET), syscall).toBe(ALLOW);
    }
  });

  it("allows ordinary and fd-only socket syscalls", () => {
    for (const syscall of NEVER_DENIED) {
      expect(verdict("arm64", true, syscall), syscall).toBe(ALLOW);
    }
  });

  it("kills a syscall from any other architecture, AArch32 compat included", () => {
    const program = buildSeccompFilter({ networkRestricted: true, arch: "arm64" });
    for (const arch of [AUDIT_ARCH_ARM, AUDIT_ARCH_X86_64, AUDIT_ARCH_I386]) {
      expect(runFilter(program, { nr: NUMBERS.arm64.read, arch })).toBe(KILL);
    }
  });

  it("names no x86_64 syscall number and carries no x32 guard", () => {
    const jumps = decodeProgram(buildSeccompFilter({ networkRestricted: true, arch: "arm64" }));
    const compared = jumps.filter((insn) => insn.code === 0x15).map((insn) => insn.k);
    expect(compared).toContain(AUDIT_ARCH_AARCH64);
    expect(compared).not.toContain(AUDIT_ARCH_X86_64);
    // ptrace and connect on x86_64; on aarch64 101 is nanosleep and 42 is nfsservctl
    expect(compared).not.toContain(NUMBERS.x64.ptrace);
    expect(compared).not.toContain(NUMBERS.x64.connect);
    expect(jumps.some((insn) => insn.code === 0x35)).toBe(false);
  });
});

describe("one deny policy on both architectures", () => {
  it("gives every listed syscall the same verdict on x86_64 and aarch64", () => {
    const syscalls = Object.keys(NUMBERS.x64) as Syscall[];
    for (const networkRestricted of [false, true]) {
      for (const syscall of syscalls) {
        for (const arg0 of [AF_UNIX, AF_INET]) {
          expect(
            verdict("arm64", networkRestricted, syscall, arg0),
            `${syscall} network=${networkRestricted} arg0=${arg0}`,
          ).toBe(verdict("x64", networkRestricted, syscall, arg0));
        }
      }
    }
  });

  it("kills an x32-ABI syscall on x86_64", () => {
    const program = buildSeccompFilter({ networkRestricted: false, arch: "x64" });
    expect(runFilter(program, { nr: 0x40000000, arch: AUDIT_ARCH_X86_64 })).toBe(KILL);
  });
});

describe("the x86_64 program is unchanged", () => {
  // Digests of the program as built before aarch64 support was added (2026-12-02).
  const PINNED = {
    base: "723a27cbd9c2b183ce44c26d49f432c41b1eac287ad7377cf6f61fda030a6816",
    restricted: "07f96d5ff959b86d09821964df0b95ccb1d449ecd0c40feb3462f49d0dbe1e40",
  };
  const digest = (program: Buffer): string => createHash("sha256").update(program).digest("hex");

  it("keeps its bytes, with and without the arch option", () => {
    expect(digest(buildSeccompFilter({ networkRestricted: false }))).toBe(PINNED.base);
    expect(digest(buildSeccompFilter({ networkRestricted: true }))).toBe(PINNED.restricted);
    expect(digest(buildSeccompFilter({ networkRestricted: false, arch: "x64" }))).toBe(PINNED.base);
    expect(digest(buildSeccompFilter({ networkRestricted: true, arch: "x64" }))).toBe(
      PINNED.restricted,
    );
  });
});

describe("an architecture with no syscall table", () => {
  it("is refused with a typed error that names the covered architectures", () => {
    // A JavaScript caller can pass any string; the type only covers TypeScript callers.
    const build = (): Buffer =>
      buildSeccompFilter({ networkRestricted: true, arch: "riscv64" as unknown as "x64" });
    expect(build).toThrow(SandboxNotAvailableError);
    expect(build).toThrow(
      "seccomp: no syscall table for architecture riscv64; covered architectures: x64, arm64",
    );
  });
});
