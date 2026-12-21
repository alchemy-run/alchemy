# Zig: tooling

The build system is Zig code. Back to [overview](overview.md). Version 0.17.1. `build.zig` as a code generator and its role as the IO stage before pure comptime are in [metaprogramming.md](metaprogramming.md#hermeticity-and-buildzig-as-code-generation).

---

## `build.zig` is Zig

The build description is a Zig program that builds a **step graph**. `zig build` runs it, then executes the graph in parallel with content-addressed caching.

```zig
const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});   // debug | safe | fast | small

    const exe = b.addExecutable(.{
        .name = "app",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    b.installArtifact(exe);

    const run = b.addRunArtifact(exe);
    b.step("run", "Run the app").dependOn(&run.step);

    const tests = b.addTest(.{ .root_module = exe.root_module });
    b.step("test", "Run tests").dependOn(&b.addRunArtifact(tests).step);
}
```

## Packages and configuration (0.17)

| Change | Detail |
| --- | --- |
| Packages | Declared in `build.zig.zon` and pinned by hash |
| Package management | All of it lives in the build system rather than the compiler |
| Configuration | Serializes to a binary format; a Build Server Protocol exposes it to tools |
| C translation | **`@cImport` was removed in 0.17** in favor of an external `translate-c` package used from `build.zig` |

## Sources

- Build system guide: https://ziglang.org/learn/build-system/
- Release notes 0.17.0 (build system): https://ziglang.org/download/0.17.0/release-notes.html
- Tools: https://ziglang.org/learn/tools/
