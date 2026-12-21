# Hylo: tooling

Hylo's tooling is young and conventional: a command-line compiler `hc` with prebuilt archives for six platform/architecture pairs, module archives with an interface hash for incremental builds, experimental CMake support, a language server with editor integrations, a documentation generator, a browser playground that runs the whole compiler as WebAssembly, and DWARF debug-info codes. There is no package manager, no formatter for Hylo code, no test framework, no content-addressed codebase, and no stability policy beyond 0.0.x releases. Back to [overview](overview.md).

Status labels are defined on the [overview](assessment.md#status-labels).

## Compiler and build

`hc` compiles files or a directory into one module; modules are archived and imported by name. **(real, [build systems](https://hylo-lang.org/docs/user/tooling/build-systems/); Implemented)**

```bash
# Compiling Foo:
hc --module-name Foo
    --emit object
    -o Foo.o
    --emit-module-to build/Foo.hylomodule
    --emit-module-interface-hash-to build/Foo.hash
    Sources/Foo

# Compiling App, importing Foo:
hc --module-name App
    --import Foo
    --module-search-path build
    --emit object
    -o App.o
    Sources/App

# Compile the parts of the standard library that contain linkable symbols:
clang -c "$(hc --print-stdlib-root)/shims.c" -o build/stdlib_shims.o

# Link everything:
cd build
clang App.o Foo.o stdlib_shims.o -o app
```

The interface hash is the rebuild key: "The dependant module `App` only needs to be recompiled if the interface hash of `Foo` is changed or if any of the source files in `App` are changed." That is early cutoff on a module's public interface, at module granularity. Modules are also API resilience boundaries: changes to non-public declarations or to bodies of public functions "cannot cause code outside the module to fail compilation"; `@exposed` opts a function's IR into the archive for cross-module inlining.

| Tool | Status |
| --- | --- |
| `hc` prebuilt for Linux, macOS, Windows × x64, arm64 | Implemented (v0.0.1, May 2026, through v0.0.11, 2026-12-15) |
| CMake integration | Experimental, in a contributor's repository; upstreaming blocked by CMake limitations |
| Package manager | Planned ("probably using GitHub as a package registry, at least initially", CI blog draft) |
| GitHub Action `setup-hylo`, dev-container images | Implemented |
| Compiler self-hosting | No; compiler is Swift |

## Editors and LSP

`hylo-language-server` (Swift, on the new front end) ships through the VS Code / Open VSX extension (downloads the server automatically), Neovim via Mason, a JetBrains plugin and an Emacs mode. The strategy page sets goals, not measurements: "Reasonably fast compile time from scratch (for a medium-sized project, 2-3 minutes)", "Fast incremental compile time (under 8 seconds)", "Responsive IDE experience (under 200ms for common operations - todo clarify)". A tree-sitter grammar is wanted.

## Playground

The website embeds a playground: the compiler is compiled to WebAssembly (~15 MB) and runs in a Web Worker, showing diagnostics, Hylo IR, LLVM IR and assembly, then running the produced Wasm under an in-memory WASI. Packaged as `@hylo-lang/hylo-wasm` (npm 0.0.10, 2026-11-04, from a contributor's fork). Tour examples are marked `expect="ok"` or `expect="error"` and checked in CI, which is why tour snippets that cannot compile yet (strings, `print`) carry notes like "expected to fail compilation until strings are implemented".

## Documentation and debugging

| Tool | State |
| --- | --- |
| HyloDoc (documentation compiler, a 2024 student project) | Exists for the old front end; migrating it to the new front end is listed as a next step |
| Debugger | LLDB prototype in a 2025 TU Delft thesis; DWARF 6 assigns `DW_LANG_Hylo = 0x0042`; existential and concurrency debugging are open research |
| Formatter | None for Hylo code (the repo's `swift-format` fork formats the Swift compiler) |
| Diagnostics | Terse messages in both compilers; a "principled diagnostic reporting & fixing system" is an open research topic |

## Codebase store

None. Code is files; modules are directories; the compiler's archives are a cache keyed by interface hash, not a content-addressed store. Compiler-internal identities are deterministic ("two runs of the compiler on the same input will assign the same identity to any particular instance", Serialization.md) but are offsets, not hashes.

## AI and agent workflow

Nothing specific. The compiler's front end compiles to Wasm and the playground exposes a JSON-like request/response protocol (`compile({ files, emit: ["executable", "ir", "llvm", "assembly"] })` returning diagnostics with sites), which is the most scriptable interface.

## Stability policy

None stated. Releases are `v0.0.x`. The language changed surface syntax between the two compilers (`type` → `struct`, `conformance A: P` → `given A is P`, `subscript s(): T` → `subscript s() -> T`, union types removed), and the site warns "Hylo is under active development and is not ready to be used yet."

## Sources

All read 2026-12-20.

- Site docs: [installation](https://hylo-lang.org/docs/user/installation/), [build systems](https://hylo-lang.org/docs/user/tooling/build-systems/), [editors](https://hylo-lang.org/docs/user/tooling/editors/), [debugger](https://hylo-lang.org/docs/user/tooling/debugger/), [HyloDoc](https://hylo-lang.org/docs/user/tooling/hylodoc/), [CI](https://hylo-lang.org/docs/user/tooling/ci/) (listed), [infrastructure](https://hylo-lang.org/docs/reference/infra/), [strategy](https://hylo-lang.org/strategy/), [modules tour](https://hylo-lang.org/docs/user/language-tour/modules/), blog drafts (`ci-infra`, `nvim-lsp`), playground sources.
- `hylo-new`: `README.md`, `Docs/Serialization.md`, `Tests/CompilerTests/README.md`, [releases](https://github.com/hylo-lang/hylo-new/releases).
- [GitHub organization](https://github.com/hylo-lang) repository list (language server, VS Code, JetBrains, Emacs, setup-hylo, dev toolchain, hylodoc).
- [`@hylo-lang/hylo-wasm`](https://www.npmjs.com/package/@hylo-lang/hylo-wasm).
