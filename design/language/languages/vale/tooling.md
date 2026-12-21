# Vale: tooling

Back to [overview](overview.md).

Vale's tooling is a single `valec build` command over source directories grouped into named modules, a standard library pulled from disk, a VSCode highlighting plugin by a community member, and an in-browser compile server used by the website. There is no package manager, no LSP, no formatter, no codebase store and no stability policy beyond "alpha". The last release is 0.2 "Kuma" (May 2022). Valen adds a Cargo-like `Valen.toml` with `[rust-dependencies]` resolved through Cargo, and requires a patched `rustc` ([§5](#5-valen)).

## 1. Build

**(real, guide Introduction and Modules)**

```text
valec build mymodule=~/myprogram.vale --output_dir build
valec build mymodule=src simpleterrain=~/SimpleTerrain/src
```

`module=path` adds a file or directory to a module; `import simpleterrain.*;` imports a namespace (only whole namespaces). `stdlib` is added automatically. C files under a module's `native/` directory are compiled and linked. Building needs a JDK ("If you get an error 'Unable to find program java' then you'll need to install a JDK") because the frontend is `Frontend.jar`.

Diagnostic flags that matter for the memory model: `--region_override {unsafe-fast, naive-rc, resilient-v3, safe, safe-fastest}`, `--gen_size {32,64}`, `--print_mem_overhead true` (count generation checks executed), `--census` (track every allocation, "assist mode"), `--fast_crash`, `--elide_checks_for_regions false`, `--include_bounds_checks false`, `--enable_replaying`, `--enable_side_calling` (`Backend/src/valeopts.cpp`). The guide spells it `--region-override`; the code uses underscores.

## 2. Packages

None. Libraries are cloned by hand ("Usually, this means cloning it from github"). Planned per-dependency FFI whitelisting (`--allow_ffi ListDirectoryLib:AFileLib`) and ignoring the check-override operator in dependencies by default were never built.

## 3. Editor support

A VSCode plugin ("Syntax-highlighting and basic autocompletion", by a community member) and a Vim syntax plugin (README). The planned query-based frontend for LSP was not started. The site embeds a compile server (`compileserver/`) to run examples.

## 4. Testing and stability

The frontend "has over a thousand tests, mostly under the IntegrationTests/ directory"; `TestVM` interprets the Final AST to separate frontend from backend bugs. The author credits determinism and many small tests for surviving 100,000 lines ([first-100k-lines](https://verdagon.dev/blog/first-100k-lines)). Stability: "This compiler is still in alpha, and not production-ready yet. Keep an eye out for 1.0."

| Release | Date | Notable |
| --- | --- | --- |
| 0.1.3 "Cardinal" | 2021 | Modules, imports, a standard library, downcasting |
| 0.1.4 "Ember" | 31 Dec 2021 | `break`, `foreach`, faster compiles |
| 0.2.0 "Kuma" | 12 May 2022 | Higher RAII, const generics, concept functions, LLVM 13, "no longer a readwrite-vs-readonly reference distinction" |
| (regions branch) | 2023 | Prototype, never released |

## 5. Valen

**(real, Valen README)**

```toml
[project]
name = "test_project"
version = "0.1.0"
edition = "2021"

[rust-dependencies]
chrono = "0.4"

[[bin]]
name = "main"
source = "src/main.valen"
```

```text
COMPANION_RUSTC=$(rustup which --toolchain rustc-for-valen rustc) ~/valen/target/debug/valen build --manifest-path Valen.toml
```

Building with Rust interop requires cloning and bootstrapping the patched compiler (`valen-lang/rust`, branch `per-instance-mir`, `./x build --stage 2`) and linking it as a rustup toolchain. A pure-Valen build (`valec build --no-std --builtins-dir-override ...`) needs only Cargo. The README promises a 0.1 "After a few months of solidifying and stabilizing".

## 6. AI and agent workflow

Nothing in Vale or Valen. The author's 2026 posts carry the note "0% of this article was written by AI"; no agent-facing tooling is described.

## Sources

All fetched 2026-12-20.

- vale.dev guide Introduction, Modules, Externs; download page (site source `github.com/Verdagon/Site`).
- Vale compiler: `README.md`, `compiler-overview.md`, `architectural-direction.md`, `Backend/src/valeopts.cpp`, `Coordinator/src/build.vale`.
- GitHub API: release list (v0.1.4 2021-12-31, v0.2.0 2022-05-12), repository list of the author.
- [first-100k-lines](https://verdagon.dev/blog/first-100k-lines).
- Valen README (`github.com/valen-lang/Valen`).
