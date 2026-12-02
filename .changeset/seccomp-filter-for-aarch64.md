---
"loopzero-sdk": minor
---

The Linux sandbox now installs its seccomp syscall filter on arm64 hosts as well as x86_64. `buildSeccompFilter` takes an optional `arch` (`"x64"`, the default, or `"arm64"`), and `LinuxSandbox` picks the host's architecture. The aarch64 program denies the same syscalls as the x86_64 one, using the aarch64 syscall numbers, and kills any syscall from another ABI, AArch32 compat included. Before this, an arm64 host ran the sandbox without the filter and printed a warning. A host on any other architecture still runs without the filter, and the warning now lists the covered architectures. Passing `buildSeccompFilter` an architecture it has no syscall table for throws `SandboxNotAvailableError`. The x86_64 program is byte for byte the same as before.
