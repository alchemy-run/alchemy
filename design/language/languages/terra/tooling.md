# Terra: tooling

Terra's tooling is a single `terra` executable (a Lua REPL and script runner with the Terra extensions), a C library for embedding it, a CMake build that needs LLVM and Clang, and Lua's `require` as the module system. There is no package manager, no official language server or formatter, and no codebase store. Debugging is done through reflection calls from Lua (`printpretty`, `disas`), debug info, and Terra-aware stack traces. The project's strongest tooling artifact is its written stability policy. Back to [overview](overview.md).

## 1. Running code

```
$ ./terra

Terra -- A low-level counterpart to Lua

Homepage: https://terralang.org/
Project: https://github.com/terralang/terra
Community: https://terralang.zulipchat.com/

>
```

**(real, `README.md`)** The REPL is Lua's: "expressions must be prefixed with `return` or `=`". `terra file.t` runs a script; `-e` evaluates an expression (1.0.0); `-g` turns on debug information. The C API (`terra_init`, `terra_dofile`) embeds the same thing in any program.

## 2. Build and install

| Route | Notes |
| --- | --- |
| Binary releases | Recommended "because building Terra requires a working install of LLVM and Clang, which can be difficult to accomplish" |
| CMake build | CMake ≥ 3.26.4, a C++17 compiler, LLVM + Clang 11–22, LuaJIT downloaded automatically; optional CUDA |
| Curated LLVM builds | `terralang/llvm-build` releases, because distribution packages are "known to slice their components into multiple pieces" |
| Nix | A derivation upstream in NixOS (1.0.0); Nix build updated to 26.05 in 1.2.2 |
| In-browser | The docs point to Replit; an open pull request (#744, December 2026) removes "dead Replit links" |

## 3. Modules and packages

Modules are Lua files loaded with `require`; `package.terrapath` / `TERRA_PATH` locate `.t` files, `package.path` locates plain Lua. "The `modulename` is first converted into a path by replacing any `.` with a directory separator" (`docs/api.md`). Namespaces are Lua tables. There is no package manager or registry; libraries are vendored or loaded from paths (Regent's `install.py` clones and builds Terra itself).

## 4. Editor support

None maintained by the project was found in the repository or docs (no LSP, no syntax grammar in-tree). Terra syntax is Lua plus a few keywords, so Lua tooling partly works; nothing understands Terra types.

## 5. Debugging

| Tool | Use |
| --- | --- |
| `f:printpretty()`, `quote:printpretty()` | Read the specialized, typed code a generator produced |
| `f:disas()`, `f:printstats()` | LLVM IR, machine code, compile times |
| `terralib.saveobj(..., "llvmir")` | Whole-module IR |
| Terra-aware `debug.traceback` | Lua stack traces annotated with "Errors reported during …" and the Terra source position being checked; `terra.fulltrace`, `terra.slimtrace` switches in `terralib.lua` |
| `terralib.traceback`, `backtrace`, `lookupsymbol`, `lookupline`, `disas` (Terra-callable) | Native stack traces and address→function/line in running code; on by default for segfaults ("By default, the interpreter will print this information when a program segfaults"); restored on modern LLVM and Windows in August 2026 |
| `terra_Options.verbose`, `.debug` | Compiler tracing; frame pointers and line info |
| `{ debuginfo }` AST node, `customline.t` test | Generators can attach custom file/line to emitted code |

## 6. Stability policy

`STABILITY.md` defines versioning from 1.0.0 (2022) on. A PATCH release "should never break user software"; a MINOR release may break code only *loudly*: "any potential change of behavior should be accompanied by a compile error or similar, fatal diagnostic"; a MAJOR release could break silently, and "There are no current plans to ever release a version 2.0.0 of Terra." Anticipated MINOR breaks: dropping LLVM versions (announced months ahead in the tracker, e.g. #703 for LLVM ≤ 15), OS changes, experimental features, keyword additions ("a 'keyword land rush' … may ultimately be detrimental"). Excluded from the policy: "Human readable diagnostic output" such as `:printpretty()` and `:disas()`, and generated symbol names.

## 7. AI and agent workflow

Nothing in the project targets agents. One observable use: in the RAII pull request review (2026-08-16), the maintainer reports having had an AI assistant audit the branch "specifically to find holes (either where the documentation and implementation differ, or where a behavior is undocumented and difficult to guess)", with a generated reproducer file attached.

## 8. Codebase store

None; source files and git.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Reuse the meta-language's module system and REPL | No tooling to build | No dependency resolution, no versioned packages |
| A "loud breakage only" stability rule below a never-planned 2.0 | Upgrades are safe to attempt | Limits redesign; a large change (RAII) must be opt-in or wait |
| Reflection calls as the debugger | Generated code is inspectable at every step | Output explicitly unstable; no editor integration |

## Sources

All read 2026-12-20: Terra repository at commit 97e1791 (`README.md`, `CHANGES.md`, `STABILITY.md` in full, `docs/api.md` debugging, loading and embedding sections, `docs/getting-started.md` build section, `src/terralib.lua` traceback code, `tests/customline.t` listing), GitHub API for open pull requests (#744, #689 and its comments) and issue #703, Legion `language/install.py` (Terra built from source by Regent's installer).
