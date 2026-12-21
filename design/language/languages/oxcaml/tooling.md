# OxCaml: tooling

Back to [overview](overview.md). OCaml's tooling is **opam** (source package manager and compiler-switch manager), **dune** (build system), **merlin** and **ocaml-lsp-server** (editor services), **ocamlformat**, **odoc** (documentation) and **utop** (REPL). OxCaml is a compiler, distributed as an opam switch from its own package repository, which also carries patched forks of every tool that reads the parse tree or typed tree. OxCaml stays source-compatible with OCaml ("all valid OCaml programs are also valid OxCaml programs"), and most extensions are **erasable**, so Jane Street publishes its libraries twice: with extensions stripped for upstream OCaml, and in full for OxCaml. There is no content-addressed code store.

## Install

**(real, [oxcaml.org/get-oxcaml](https://oxcaml.org/get-oxcaml/), fetched 2026-12-20)**

```
opam update --all
opam switch create 5.2.0+ox --repos ox=git+https://github.com/oxcaml/opam-repository.git,default
eval $(opam env --switch 5.2.0+ox)
opam install -y ocamlformat merlin ocaml-lsp-server utop parallel core_unix
```

The website still names `5.2.0+ox`; the opam repository gained `ocaml-variants.5.4.0+ox` ("OxCaml releases branched from OCaml 5.4") with a merge on 2026-12-08, and the `5.4.0-ox9` compiler was released around 2026-11-05 (ox9 notes: `opam switch create 5.4.0-ox9 oxcaml-compiler.5.4.0-ox9 --repos ox=…,default`, with `ox` before `default` "otherwise the upstream merlin, ocamlformat and ppxlib would win"). Known issues listed: glibc only, no Windows, SIMD x86 only, "Installing OxCaml requires autoconf"; a GitHub Codespaces playground "takes 30+ minutes" to initialise.

## The OxCaml opam repository

Patched packages (`oxcaml-*` plus `*-patches`), from a listing of `oxcaml/opam-repository` on 2026-12-08: `merlin`, `ocaml-lsp-server`, `ocamlformat`, `odoc`, `sherlodoc`, `js_of_ocaml` (compiler, ppx, runtime, toplevel), `wasm_of_ocaml-compiler`, `eio` (+ `eio_linux`, `eio_posix`, `eio_main`), `dot-merlin-reader`, `opam-format`; Jane Street's OxCaml-only libraries `basement` (expert capsules), `portable` (atomics, capsules, lock-free structures), `parallel` (fork/join, schedulers), `ppx_portable`, `rpc_parallel`. About 600 package directories in total.

## Build: dune

Extensions are compiler flags, set per library **(real, get-oxcaml)**:

```
(library
 (name your_lib)
 (flags (:standard -extension-universe beta)))
```

Individual extensions: `-extension comprehensions`, `-extension layouts_alpha`, `-extension runtime_metaprogramming`. Runtime metaprogramming additionally uses `#syntax quotations on` in the source and `-uses-metaprogramming` at link time (from tests). Dune handles js_of_ocaml (`(modes js wasm)`, `--effects=…` flags).

## Stability classification

The compiler's own scheme (`parsing/language_extension.ml`):

| Universe flag | Allows | Default? |
| --- | --- | --- |
| `-extension-universe no_extensions` | Plain OCaml | — |
| `-extension-universe upstream_compatible` | Only **erasable** Stable extensions (removable without changing behaviour) | — |
| `-extension-universe stable` | Stable extensions | Stable extensions are enabled by default |
| `-extension-universe beta` | + Beta (comprehensions, runtime metaprogramming, SIMD/small-numbers beta parts) | Opt-in |
| `-extension-universe alpha` | + Alpha (overwriting, laws, mode polymorphism, layout polymorphism) | Opt-in; "the default universe is set to [Alpha] but only a limited set of extensions is enabled" |

Erasable extensions per the source: modes, uniqueness, overwriting, layouts, layout polymorphism, mode polymorphism, laws. Not erasable: comprehensions, include functor, polymorphic parameters, immutable arrays, module strengthening, SIMD, small numbers, instances, let mutable, runtime metaprogramming. The website's stance: "OxCaml makes no promises of stability or backwards compatibility for its extensions" but "remains backwards compatible with OCaml"; "Not all extensions are erasable, so some libraries will be available only for OxCaml." Features migrate upstream over time: labelled tuples and immutable arrays (OCaml 5.4), polymorphic parameters (5.5).

## Editors

merlin and ocaml-lsp-server (patched) give types, modes and jump-to-definition. The compiler repository vendors merlin under `external/merlin`, so editor support moves with each compiler change. Third-party: Emacs `neocaml` 0.11 (Nov 2026) added OxCaml syntax highlighting for `stack_`, `exclave_`, `local_` and unboxed literals. Mode-polymorphic signatures print only with `-extension mode_polymorphism_printing`.

## Testing

Upstream `ocamltest` expect tests (`[%%expect {| … |}]` blocks recording compiler output) are the compiler's main test format, and the source of most real error messages on these pages. Jane Street's `ppx_expect`/`ppx_inline_test` play the same role for libraries; `Expect_test_helpers_core.require_no_allocation` counts words allocated at run time (cited by the `zero_alloc` page as the dynamic complement).

## AI and agent workflow

The compiler repository has an `AGENTS.md` ("This file provides guidance to AI agents when working with code in this repository", with build/test commands such as `make -s boot-compiler`, `make -s ci`), and `CLAUDE.md` containing `@AGENTS.md`; the LLVM backend's tests have their own `CLAUDE.md`. No AI-facing language documentation (llms.txt) was found on oxcaml.org.

## Codebase store

None: files, git, opam packages. Content identity appears only in `.cmi` CRCs, and in `Marshal`'s code digest.

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| Per-extension maturity levels and "universes" chosen per library | Users opt into risk explicitly; CI can forbid Alpha | Many flags; library ecosystems split by universe |
| Erasable extensions + a stripped publication | One codebase serves two compilers | Only for extensions that don't change runtime behaviour |
| Fork-and-patch every tool reading the AST | Full editor support from day one | Maintenance of many forks |
| Expect tests of compiler output as the test format | Error messages are reviewed artefacts | Large churn on message changes |

## Sources

- [oxcaml.org](https://oxcaml.org/), [get-oxcaml](https://oxcaml.org/get-oxcaml/) (fetched 2026-12-20).
- `oxcaml/opam-repository` shallow clone (HEAD 2026-12-08): package list, `ocaml-variants.5.4.0+ox/opam`.
- OxCaml repository at `87bed6c`: `README.md` (platforms, OCaml 5.4 base), `AGENTS.md`, `CLAUDE.md`, `parsing/language_extension.ml`.
- Madhavapeddy, ["OxCaml 5.4.0+ox9"](https://anil.recoil.org/notes/oxcaml-ox9-improvements) (install, tooling lag).
- [Neocaml 0.11](https://batsov.com/articles/2026/11/05/neocaml-0-11-oxcaml-indentation-styles-and-odoc/) (search summary).
