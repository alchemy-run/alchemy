# Zig: runtime and compiler

Memory management, targets, backends and incremental compilation. Back to [overview](overview.md). Version 0.17.1. Optimization modes and safety checks are in [type-system.md](type-system.md#soundness-and-safety-checks).

---

## Allocators as explicit parameters

Zig has no default allocator. Anything that allocates takes an `std.mem.Allocator`, and the standard library's containers are "unmanaged": they don't store an allocator, so each method that allocates takes one as an argument.

```zig
fn join(gpa: std.mem.Allocator, names: []const []const u8) ![]u8 {
    var out: std.ArrayList(u8) = .empty;
    errdefer out.deinit(gpa);
    for (names, 0..) |n, i| {
        if (i != 0) try out.appendSlice(gpa, ", ");
        try out.appendSlice(gpa, n);
    }
    return out.toOwnedSlice(gpa);      // caller owns the result
}

test "leaks fail the test" {
    const s = try join(std.testing.allocator, &.{ "a", "b" });
    defer std.testing.allocator.free(s);
}
```

`main` gets an `arena` and a `gpa` from `std.process.Init` (`SafeAllocator` in debug/safe builds, otherwise `c_allocator`, `wasm_allocator` or `smp_allocator`; [memory](memory.md#3-who-frees-and-when)) ([overview idea 6](assessment.md#6-authority-is-passed-explicitly)). The same discipline applied to I/O is `std.Io` ([effects.md](effects.md#stdio-as-a-capability)).

## Cross-compilation

Every supported target is available from every host without a separate toolchain. Zig ships libc headers and sources (musl, glibc, MinGW, wasi-libc, BSD libcs) and builds the libc it needs, then caches it.

```text
$ zig build-exe hello.zig -target aarch64-linux
$ zig build-exe hello.zig -target x86_64-windows
$ zig build-exe hello.c -lc -target x86_64-linux-musl   # static, musl built from source
$ zig build -Dtarget=wasm32-wasi
```

`@import("builtin")` exposes the target, optimize mode and backend as comptime constants, so per-target code is ordinary comptime branching.

## Self-hosted backends vs LLVM

| Backend | Status (0.17.1) |
| --- | --- |
| x86_64 (self-hosted) | **Default in `debug`** on x86_64 (not yet on Windows). Compiles faster and has better debug info than LLVM, with worse machine code |
| LLVM 22 | Default for release modes and most targets; supports incremental since 0.16 |
| aarch64 | Work in progress; to become the debug default after linker work |
| wasm (self-hosted) | Passes all LLVM behavior tests; not default (lacks debug info) |
| SPIR-V | Multi-threaded; shader calling conventions; ~49% of behavior tests |

The roadmap goes further. It aims to drop LLD and to replace the library dependency on LLVM with a process dependency on Clang.

## Incremental compilation

The compiler tracks dependencies at declaration granularity and re-analyzes only what changed. The 0.16 type-resolution rework made that dependency graph acyclic. The feature is **opt-in** and pairs with the file watcher:

```text
$ zig build -fincremental --watch
```

As of 0.17 it is usable for most x86_64-linux projects, with the new ELF linker and with the LLVM backend (LLVM's own "emit object" step is not incremental). Known miscompilations kept it off by default in 0.16. A Mach-O linker and incremental builds without `--watch` are still on the roadmap.

## What we take

- **Declaration-level incremental analysis.** Zig fixed incremental compilation by making the dependency graph between declarations acyclic. Our content-addressed store ([§13](../../design.md#13-codebase-store-identity-gates)) needs the same invariant.

## What we leave

- **Manual memory management.** `defer`/`errdefer` and ownership-by-documentation don't fit a purely functional language whose memory model is still open ([§12](../../design.md#12-memory-model)).

## Sources

- Release notes 0.17.0 (compiler, backends, roadmap): https://ziglang.org/download/0.17.0/release-notes.html
- Release notes 0.16.0 (reworked type resolution, incremental): https://ziglang.org/download/0.16.0/release-notes.html
- Platform support: https://ziglang.org/learn/platform-support/
- Devlogs 2025 and 2026 (incremental with LLVM, new ELF linker, type resolution redesign): https://ziglang.org/devlog/2025/, https://ziglang.org/devlog/2026/
