/**
 * cBPF loaded by bubblewrap after it creates the workload namespace. Docker's
 * outer seccomp profile must permit the trusted Supervisor to create that
 * namespace; this filter removes the same escape primitives from the actual
 * App/Plugin/Skill process before it starts.
 */
const ARCHITECTURES: Record<string, { audit: number; clone: number; clone3: number; ioctl: number; denied: number[] }> = {
  x64: {
    audit: 0xc000003e, clone: 56, clone3: 435, ioctl: 16,
    denied: [101, 155, 165, 166, 175, 176, 246, 248, 249, 250, 272, 298, 303, 304, 308, 310, 311, 313, 321, 323, 425, 428, 429, 430, 431, 432, 433, 442]
  },
  arm64: {
    audit: 0xc00000b7, clone: 220, clone3: 435, ioctl: 29,
    denied: [97, 117, 40, 39, 41, 104, 105, 106, 217, 218, 219, 241, 264, 265, 268, 270, 271, 273, 280, 282, 425, 428, 429, 430, 431, 432, 433, 442]
  }
};

const BPF_LD_W_ABS = 0x20;
const BPF_ALU_AND_K = 0x54;
const BPF_JMP_JEQ_K = 0x15;
const BPF_JMP_JSET_K = 0x45;
const BPF_RET_K = 0x06;
const SECCOMP_RET_KILL_PROCESS = 0x80000000;
const SECCOMP_RET_ERRNO = 0x00050000;
const EPERM = 1;
const ENOSYS = 38;
const CLONE_NAMESPACE_FLAGS = 0x00000080 | 0x00020000 | 0x02000000 | 0x04000000 | 0x08000000 | 0x10000000 | 0x20000000 | 0x40000000;

type Instruction = { code: number; jumpTrue?: number; jumpFalse?: number; value: number };

/** Return a compiled cBPF program in the format accepted by `bwrap --seccomp`. */
export function createSupervisorSeccompProgram(architecture: string): Buffer {
  const target = ARCHITECTURES[architecture];
  if (!target) throw new Error(`Unsupported Linux Supervisor architecture: ${architecture}`);
  const program: Instruction[] = [
    { code: BPF_LD_W_ABS, value: 4 },
    { code: BPF_JMP_JEQ_K, jumpTrue: 1, jumpFalse: 0, value: target.audit },
    { code: BPF_RET_K, value: SECCOMP_RET_KILL_PROCESS },
    { code: BPF_LD_W_ABS, value: 0 }
  ];
  if (architecture === "x64") {
    // The x32 ABI shares AUDIT_ARCH_X86_64 but uses different syscall numbers.
    program.push(
      { code: BPF_JMP_JSET_K, jumpFalse: 1, value: 0x40000000 },
      { code: BPF_RET_K, value: SECCOMP_RET_KILL_PROCESS },
    );
  }
  // Filesystem management belongs to the host. In particular, workload
  // processes must not create a nested Btrfs subvolume with separate accounting.
  // Preserve the standard file clone operations used by copy tools; other
  // ioctl families (terminal, sockets, graphics) are unaffected.
  program.push(
    { code: BPF_JMP_JEQ_K, jumpFalse: 11, value: target.ioctl },
    { code: BPF_LD_W_ABS, value: 24 }, // ioctl's request argument
    { code: BPF_ALU_AND_K, value: 0x0000ffff },
    // Project ID and inheritance are host-managed on XFS/ext4. Cover both
    // attribute interfaces, including the newer file_setattr syscall below.
    { code: BPF_JMP_JEQ_K, jumpTrue: 1, value: 0x5820 },
    { code: BPF_JMP_JEQ_K, jumpFalse: 1, value: 0x6602 },
    { code: BPF_RET_K, value: SECCOMP_RET_ERRNO | EPERM },
    { code: BPF_JMP_JEQ_K, jumpTrue: 4, value: 0x9409 }, // FICLONE
    { code: BPF_JMP_JEQ_K, jumpTrue: 3, value: 0x940d }, // FICLONERANGE
    { code: BPF_ALU_AND_K, value: 0x0000ff00 },
    { code: BPF_JMP_JEQ_K, jumpFalse: 1, value: 0x9400 },
    { code: BPF_RET_K, value: SECCOMP_RET_ERRNO | EPERM },
    { code: BPF_LD_W_ABS, value: 0 }, // restore syscall number
  );
  // Ordinary child processes are allowed, but a workload must not create a
  // second namespace of its own. Return ENOSYS for clone3 so libc/runtime
  // implementations use their clone fallback, where namespace flags can be
  // inspected and denied.
  program.push(
    { code: BPF_JMP_JEQ_K, jumpTrue: 0, jumpFalse: 1, value: target.clone3 },
    { code: BPF_RET_K, value: SECCOMP_RET_ERRNO | ENOSYS },
    { code: BPF_JMP_JEQ_K, jumpTrue: 0, jumpFalse: 3, value: target.clone },
    { code: BPF_LD_W_ABS, value: 16 },
    { code: BPF_JMP_JSET_K, jumpTrue: 0, jumpFalse: 1, value: CLONE_NAMESPACE_FLAGS },
    { code: BPF_RET_K, value: SECCOMP_RET_ERRNO | EPERM },
  );
  // Namespace-changing syscalls remain denied below (unshare/setns), and the
  // outer project container plus bwrap namespace remain the hard boundary.
  for (const syscall of [...target.denied, 469]) {
    program.push(
      { code: BPF_JMP_JEQ_K, jumpTrue: 0, jumpFalse: 1, value: syscall },
      { code: BPF_RET_K, value: SECCOMP_RET_ERRNO | EPERM }
    );
  }
  program.push({ code: BPF_RET_K, value: 0x7fff0000 }); // SECCOMP_RET_ALLOW
  // Classic BPF uses a byte offset for the absolute args load; seccomp_data's
  // first argument starts at offset 16, as required by the kernel ABI.
  const result = Buffer.alloc(program.length * 8);
  program.forEach((instruction, index) => {
    const offset = index * 8;
    result.writeUInt16LE(instruction.code, offset);
    result.writeUInt8(instruction.jumpTrue ?? 0, offset + 2);
    result.writeUInt8(instruction.jumpFalse ?? 0, offset + 3);
    result.writeUInt32LE(instruction.value >>> 0, offset + 4);
  });
  return result;
}
