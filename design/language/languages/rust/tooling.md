# Rust: tooling

Rust's tooling is one of its main reasons for adoption: a single build tool and package manager (Cargo) with a central registry (crates.io), a toolchain installer (rustup), an official language server (rust-analyzer), an official linter (Clippy, 800+ lints), an official formatter (rustfmt), documentation with compiled examples (rustdoc), and compiler errors designed as a teaching interface. Stability is managed by a six-week release train, feature gates that confine unstable features to nightly, a regression test over the whole ecosystem (Crater) before releases, and **editions** that allow opt-in breaking changes per crate. The two persistent costs are build times (the top complaint in the 2025 compiler survey) and supply-chain exposure, since `build.rs` scripts and procedural macros run arbitrary code at build time. There is no codebase store or content addressing: the unit of code is a versioned crate tarball. Back to [overview](overview.md). Compile-time metaprogramming is on [metaprogramming](metaprogramming.md); verifier tooling on [verification](verification.md). Snippets are marked **(real)** (copied or lightly abridged from the cited source) or **(sketch)** (written for this page, not compiled).

---

## 1. Cargo and crates.io

**Cargo** builds, tests, documents, benchmarks and publishes packages (crates). A package is described by `Cargo.toml` and its resolved dependency graph pinned by `Cargo.lock`.

```toml
# (sketch)
[package]
name = "infra-core"
version = "0.3.1"
edition = "2024"
rust-version = "1.85"           # minimum supported Rust version (MSRV)

[dependencies]
serde = { version = "1.0", features = ["derive"] }
tokio = { version = "1", features = ["rt-multi-thread", "macros"], optional = true }

[features]
default = []
runtime = ["dep:tokio"]

[profile.release]
lto = "thin"
panic = "abort"
```

| Concept | Rule |
| --- | --- |
| Version requirements | SemVer; `"1.0"` means `^1.0` (any compatible 1.x); multiple major versions of one crate can coexist in a graph |
| **Features** | Named, additive compile-time flags; Cargo unifies the features requested by every dependent, so features must not be mutually exclusive |
| Resolver | Resolver 3 (default in the 2024 edition) prefers dependency versions compatible with `rust-version` |
| `Cargo.lock` | Exact versions and checksums for reproducible builds |
| Profiles | `dev`, `release`, `test`, `bench` and custom; per-package overrides (`[profile.dev.package.sqlx-macros] opt-level = 3`) |
| Subcommands | Any `cargo-xyz` binary on `PATH` becomes `cargo xyz` (`cargo-semver-checks`, `cargo-vet`, `cargo-kani`, `cargo-creusot`) |

**crates.io** is the central registry. Published versions are immutable; a version can be **yanked** (excluded from new resolutions, still downloadable for existing lockfiles), and since 2025 crates.io supports trusted publishing from CI via OIDC. The registry index is served over sparse HTTP. "cargo script" (a single `.rs` file with an embedded manifest) is a 2026 stabilization goal.

---

## 2. Editions and the stability guarantee

### Release trains and feature gates

The Rust Book calls the policy "stability without stagnation": "you should never have to fear upgrading to a new version of stable Rust". Every night a nightly build ships; every six weeks nightly branches to beta, and beta becomes stable. New language and library features land on nightly behind a **feature gate** (`#![feature(contracts)]`), usable only on the nightly channel, until a team approves stabilization (an FCP, "final comment period"). Stable code cannot opt into unstable features, so the stability promise covers exactly what stable accepts.

```rust
// (sketch) nightly-only code: rejected by a stable compiler
#![feature(type_info)]
```

The 2025 State of Rust survey (7,156 responses) reports that people use stable "trusting our stability and compatibility guarantees", that nightly is used "out of 'necessity'", and that nightly use fell, possibly because let chains and async closures were stabilized.

### Crater

**Crater** (real, README): "a tool to run experiments across parts of the Rust ecosystem. Its primary purpose is to detect regressions in the Rust compiler, and it does this by building a large number of crates, running their test suites and comparing the results between two versions of the Rust compiler." It runs before releases and for risky changes (new lints at deny level, inference changes, edition migrations), isolated in Docker without network access. The Tree Borrows evaluation (30,000 crates under Miri, see [verification](verification.md)) and the Polonius evaluation (top 10,000 crates) are the same idea applied to semantics. Rust's "no breakage" claim is in practice "no breakage Crater can observe in public code"; changes that break a small number of crates still ship as future-compatibility warnings first.

### Editions

(Real, Edition Guide): "When there are backwards-incompatible changes, they are pushed into the next edition. Since editions are opt-in, existing crates won't use the changes unless they explicitly migrate into the new edition." And the rule that makes it work: "crates in one edition **must** seamlessly interoperate with those compiled with other editions… changes found in new Rust editions tend to be 'skin deep'. All Rust code - regardless of edition - will ultimately compile down to the same internal representation within the compiler."

Editions so far: 2015, 2018, 2021, 2024 (stable in 1.85, February 2025). The 2024 edition included `unsafe extern` blocks and unsafe attributes, `unsafe_op_in_unsafe_fn` warning by default, `if let` temporary-scope changes, RPIT lifetime capture rules, `gen` reserved as a keyword, and combined doctests. `cargo fix --edition` migrates code automatically, using machine-applicable compiler suggestions; the guide notes "Cargo's automatic migrations aren't perfect".

**Status 2026-12-20:** no 2027 edition has been announced. Edition-team minutes from September and October 2026 discuss branching a 2027 edition from the compiler's "Edition-Next", March 2027 as a possible feature-complete date, and an RFC for "(at least) yearly editions".

Macro fragment specifiers show the edition mechanism at small scale: `expr` gained `_` and `const {}` in 2024, so `expr_2021` exists to keep the old meaning ([metaprogramming](metaprogramming.md#1-declarative-macros-macro_rules)).

---

## 3. rustup and toolchains

**rustup** installs and switches toolchains (`stable`, `beta`, `nightly`, `1.85.0`, `nightly-2026-12-01`), targets (`rustup target add wasm32-unknown-unknown`) and components (`clippy`, `rustfmt`, `rust-src`, `miri`, `rust-analyzer`, preview backends). A `rust-toolchain.toml` in a repository pins the toolchain for everyone who builds it:

```toml
# (sketch)
[toolchain]
channel = "1.100.1"
components = ["clippy", "rustfmt"]
targets = ["wasm32-unknown-unknown"]
```

Verification tools pin nightlies because they link against rustc internals: Verus's vstd specifications are "intended for the version of Rust pinned by the Verus toolchain"; Kani "will synchronize with a recent nightly release of Rust" every month; Miri ships as a nightly component.

---

## 4. rust-analyzer

**rust-analyzer** is the official language server (LSP): completion, go-to-definition, inlay type hints, refactors, inline diagnostics. It has its own incremental front end (salsa-based) and runs `cargo check` (or Clippy) for full diagnostics. It expands macros, including procedural macros, which means opening a project runs code from its dependencies ([§9](#9-supply-chain)).

Two measured costs from the 2025 compiler survey: about 87% of respondents rely on inline editor annotations, "and around 33% of them consider waiting for these annotations to be a big blocker"; "More than 35% users" call the IDE and Cargo blocking each other (on the shared build directory lock) a big problem. The survey's workaround is a separate target directory for rust-analyzer.

Tools that extend the language fork it: Verus ships verus-analyzer and its guide says to disable rust-analyzer, which would report spurious errors on Verus syntax. Declarative attribute/derive macros (nightly) were not yet supported (issue #21043).

---

## 5. Build times and incremental compilation

### Evidence

The Rust compiler performance survey 2025 ("over 3 700 responses"):

| Finding | Quote or figure |
| --- | --- |
| Satisfaction | "The average rating was 6, with most people rating their experience with 7 out of 10" |
| Rebuild time | "55% of respondents have to wait more than ten seconds for a rebuild" |
| Top complaint | Incremental rebuilds, "by far the most common complaint in the open answers" |
| Named bottlenecks | "Changes in workspaces trigger unnecessary rebuilds", "The linking phase is too slow", "Incremental rebuild of a single crate is too slow" |
| Macros | "expansion of derive proc macros is not currently cached" |
| Clean builds | "Around 20% of participants responded that clean builds are a significant blocker" |
| Leaving Rust | "Around 45% respondents who answered that they are no longer using Rust" cited compile times |
| Awareness | "almost 42% of respondents have not tried to use any mechanism for improving build performance" |

The 2025 State of Rust survey also lists "slow compile times and storage usage" among the top concerns.

### How incremental compilation works

rustc's query system ([runtime](runtime.md#1-the-compiler-pipeline)) caches query results on disk and recomputes only queries whose inputs changed, but the unit of rebuilding above that is the **crate**: when a crate changes, every crate depending on it is recompiled, and linking always starts from scratch. Debug builds split each crate into **codegen units** compiled in parallel by LLVM. Cargo disables incremental compilation when it detects CI (1.99), where caches rarely survive.

### Mitigations and their status

| Mitigation | Status 2026-12-20 |
| --- | --- |
| LLD as the default linker on `x86_64-unknown-linux-gnu` | Stable since 1.90 |
| Reduced debuginfo (`line-tables-only`) | Stable; survey: "a possible improvement of 2-30% in cycle counts" |
| Parallel front end (`-Zthreads`) | Nightly; 2026 goal to stabilize, with a new test suite and Cargo integration |
| Cranelift backend | Nightly preview; 5–12% faster than LLVM on Zed incremental (2026 goal page) |
| Relink, don't rebuild (recompile dependents only when a crate's public API hash changes) | Implementation awaiting review; 2026 goal |
| Polymorphic codegen (share instances of generic code) | Experimental; 2026 goal |
| TPDE fast debug codegen | Experimental; 2026 goal |
| "Incremental systems rethought" | Research; 2026 goal |
| Splitting crates, trimming features and dependencies | The survey's "most popular and effective" user-side mitigation |
| `sccache`, `cargo-chef`, CI caching | Third party |

**For a designer.** Rust's compile time comes from choices the language made deliberately (monomorphization, LLVM, macros as compiled plugins, crate-level rebuild granularity), not from a slow implementation. The 2026 goals attack each separately.

---

## 6. Workspaces

A **workspace** groups crates that share one `Cargo.lock`, one `target/` directory and inherited settings:

```toml
# (sketch) root Cargo.toml
[workspace]
members = ["crates/*"]
resolver = "3"

[workspace.package]
edition = "2024"
license = "MIT OR Apache-2.0"

[workspace.dependencies]
serde = { version = "1.0", features = ["derive"] }

# crates/api/Cargo.toml
# [dependencies]
# serde = { workspace = true }
```

Large Rust projects are workspaces of tens to hundreds of crates, because the crate is the unit of parallel and incremental compilation. That design pressure (split into crates for build speed) is what the "relink, don't rebuild" goal tries to remove. Since 1.99, edition-2024 members can override an inherited dependency's `default-features`.

---

## 7. Clippy and rustfmt

**Clippy** (real, README): "A collection of lints to catch common mistakes and improve your Rust code… There are over 800 lints included in this crate!" Lints are grouped by category with defaults:

| Category | Default |
| --- | --- |
| `clippy::correctness` ("code that is outright wrong or useless") | deny |
| `clippy::suspicious`, `style`, `complexity`, `perf` | warn |
| `clippy::pedantic`, `restriction`, `nursery`, `cargo` | allow |

`restriction` lints such as `unwrap_used`, `todo`, `float_arithmetic` let a project ban features locally (`#[forbid(clippy::float_arithmetic)]` on a module). Lints with machine-applicable fixes are applied by `cargo clippy --fix`. Lints graduate into rustc (for example `double_negations` in 1.86, `invalid_null_arguments` in 1.88). A 2026 goal establishes a place for safety-critical lints in Clippy, and `missing_safety_doc` was extended to unsafe fields in 2026.

**rustfmt** formats code with one default style and few options; `cargo fmt --check` in CI makes formatting non-negotiable. Since the 2024 edition rustfmt has **style editions**, so formatting changes ship as opt-in like language changes. rustfmt cannot format inside most macro invocations (token trees have no fixed grammar).

Lints are configured in `Cargo.toml` (`[lints.rust]`, `[lints.clippy]`, workspace-inheritable). `#[expect(lint)]` (1.81) warns when a suppressed lint no longer fires.

---

## 8. rustdoc, doctests and API checking

**rustdoc** renders `///` doc comments (Markdown) to HTML, with cross-links resolved by path (`[`Vec::push`]`). Code blocks in docs are **doctests**: compiled and run by `cargo test`, so examples cannot rot.

```rust
/// Adds one.
///
/// ```
/// assert_eq!(mycrate::add_one(1), 2);
/// ```
///
/// ```compile_fail
/// mycrate::add_one("1"); // must not compile
/// ```
pub fn add_one(x: i32) -> i32 { x + 1 }
```

`compile_fail`, `should_panic`, `no_run`, `ignore` annotate blocks; `compile_fail,E0080` asserts the error code (the standard library's reflection docs use exactly this to test that out-of-bounds field indexes are compile errors, see [metaprogramming](metaprogramming.md#8-compile-time-reflection-the-2026-work)). In the 2024 edition doctests are combined into one binary per crate instead of one per example. docs.rs builds and hosts documentation for every published crate.

**rustdoc JSON** (unstable output format) exposes a crate's public API as data. **cargo-semver-checks** uses it to lint releases for SemVer violations; its README: "Each failing check references specific items in the Cargo SemVer reference". The 2026 goal page says it "currently ships with 245 lints", that "accidental SemVer violations are relatively common (lower-bound: in 3% of releases)", and that the Cargo team intends to run it by default in `cargo publish`, with a flag to override. Its main blockers are type-aware lints (planned via "witness" programs: generated code that `cargo check` compiles to decide whether a change breaks callers, so rustc itself is the arbiter) and cross-crate re-exports.

---

## 9. Supply chain

### Build-time code execution

Two kinds of dependency run code on the developer's machine and in CI during the build:

| Mechanism | Runs | Can do |
| --- | --- | --- |
| `build.rs` | Before compiling the crate, as a host executable | Anything the user can: file, network, process access; "Scripts should not modify any files outside of that directory" (`OUT_DIR`) is a convention, not enforced |
| Procedural macros | Inside rustc (and inside rust-analyzer) during expansion | (Real, Rust Reference) "the same resources that the compiler has… procedural macros have the same security concerns that Cargo's build scripts have" |

There is no sandbox for either in Cargo or rustc. `watt` (proc macros as interpreted Wasm) and build-in-container setups are third-party mitigations ([metaprogramming](metaprogramming.md#running-arbitrary-code-at-build-time)).

### Incidents and registry hardening

The 2026 goal "crates.io supply chain hardening" describes the current threat: "a stolen token published malware across an account of ~250 crates with hundreds of automated versions", and an attack through `arrayref` in August 2026 that "was the worst attack we know of to date, and it was live for about 90 minutes". The plan adds a **quarantined/withheld** state between yank and delete (RFC 4016), automatic quarantine by detection systems, and Cargo-side `min-publish-age` cooldowns. Related 2026 goals: verifiable mirroring of crates.io, stabilizing `cargo sbom`, and public/private dependencies.

### Audit tools

| Tool | What it checks |
| --- | --- |
| `cargo-audit` | `Cargo.lock` against the RustSec advisory database |
| `cargo-deny` | Advisories, licenses, banned crates, allowed sources, duplicate versions |
| `cargo-vet` | Every dependency version audited by a trusted party against named criteria (`safe-to-run`, `safe-to-deploy`); audits shared between organizations ([verification](verification.md#14-supply-chain-as-evidence)) |
| `cargo-geiger` | Counts `unsafe` in the dependency graph |
| `cargo-crev` | Web of trust of code reviews |

---

## 10. Error messages as a tooling asset

rustc's diagnostics have a fixed anatomy: an error code, a primary span with a label, secondary spans that explain the cause, notes, and `help:` suggestions with an **applicability** level (machine-applicable suggestions can be applied by `cargo fix`). The current format dates from a 2016 redesign ("Shape of errors to come", which credited Elm). The canonical example (real, The Rust Programming Language, ch. 4.1):

```console
error[E0382]: borrow of moved value: `s1`
 --> src/main.rs:5:16
  |
2 |     let s1 = String::from("hello");
  |         -- move occurs because `s1` has type `String`, which does not implement the `Copy` trait
3 |     let s2 = s1;
  |              -- value moved here
4 |
5 |     println!("{s1}, world!");
  |                ^^ value borrowed here after move
  |
help: consider cloning the value if the performance cost is acceptable
  |
3 |     let s2 = s1.clone();
  |                ++++++++

For more information about this error, try `rustc --explain E0382`.
```

The message tells the story of the bug in source order (where the value came from, where it moved, where it was used), names the rule (`Copy`), and offers a patch as a diff. `rustc --explain E0382` prints a long-form explanation with examples. `--message-format=json` emits the same structure as data, which is what rust-analyzer, Clippy's `--fix`, `cargo fix` and coding agents consume.

Libraries can shape errors about their own traits: `#[diagnostic::on_unimplemented(message = "...", label = "...", note = "...")]` (stable 1.78) customizes "trait not implemented" errors, and `#[diagnostic::do_not_recommend]` (1.85) hides an impl from suggestions. Type-level libraries still produce poor errors (typenum's README recommends a filter tool; Leptos added `--cfg erase_components` partly for clearer errors).

---

## 11. AI and agent workflows

Rust's compiler feedback is structured, precise and often comes with a fix, which is the interface an agent loop needs. The evidence on how well models use it is mixed:

| Study | Finding |
| --- | --- |
| RustAssistant (Microsoft Research, ICSE 2025, arXiv 2308.05177) | A compile → LLM fix → recompile loop fixed real compilation errors with "peak accuracy of roughly 74%" (73.63% on 182 commits from top crates) using GPT-4; on Clippy lints, 75% on the top-10 crates, about 2.4× Clippy's own auto-fix |
| SafeTrans (arXiv 2505.10708, C-to-Rust) | Compilation failure dominated failures; type and trait errors (`E0277`, `E0308`) were the most frequent, borrow errors (`E0502`, `E0499`) ranked 7th and 8th; guided repair fixed 74.2% of borrow violations and 58.7% of trait failures on average |
| Rust-SWE-bench (ICSE 2026, arXiv 2602.22764) | 500 repository-level Rust issues; best agent resolved 28.6%; ReAct-style "thought-act-observe" loops worked best |
| RepoLaunch / SWE-bench-Live MultiLang (arXiv 2603.05026) | Agents "struggled most with Rust and least with Java"; the authors attribute per-language success to training-data volume |
| Verus guide, LLM chapter | Agents with access to the verifier binary and `vstd` source succeed on "most proof lemmas in existing Verus-verified system projects"; without verifier output "the model will rely on luck"; a "cheat checker" is required because models add `assume` or weaken specs |
| SymCrypt (arXiv 2609.15648) | Agents wrote proofs for 16.7 KLOC of Rust through Aeneas, checked by the Lean kernel |

Reading these together: a compiler that rejects more programs produces more feedback rounds, which agents handle well when errors are local (borrow errors, missing clones) and worse when they are global (trait resolution, type inference across generic layers, repository-scale changes). The 2025 State of Rust survey noted "Editors with agentic support are also on the rise" and a drop in community-resource use that "hints at some people moving their questions to LLM tooling", without numbers. I found no study that isolates the effect of compiler feedback by comparing Rust with and without it.

---

## 12. What Rust does not have

| Absent | Consequence |
| --- | --- |
| A codebase store or content-addressed code | Identity is `name@version` from a registry; renames and moves are text edits; no structural diff or query over a codebase beyond rust-analyzer's in-memory model |
| A stable ABI | Every crate in a binary is built by one compiler version from source |
| A REPL in the standard toolchain | Third-party `evcxr`; examples run as doctests or `cargo run` |
| Sandboxed build-time code | See [§9](#9-supply-chain) |
| A stable machine-readable API format | rustdoc JSON is unstable; tools like cargo-semver-checks track nightly formats |

---

## Options worth taking

| Idea | Why it is relevant |
| --- | --- |
| Editions: opt-in breaking changes per package, all editions compiled to one IR and interoperating | A path for evolving surface syntax without splitting the ecosystem ([open question 5](../../design.md#open-question-5-surface-syntax)) |
| Feature gates + nightly + Crater before every release | Stability claims tested against the whole public ecosystem |
| Doctests and `compile_fail` blocks | Examples and negative examples (what must not type-check) as tests |
| Diagnostics as structured data with machine-applicable suggestions | One format for humans, IDEs, `fix` tools and agents |
| `#[diagnostic::on_unimplemented]` | Libraries own the error messages for their abstractions |
| SemVer checking by compiling witness programs | Breakage decided by the real type checker, not a reimplementation ([§13.3](../../design.md#133-gates)) |
| cargo-vet's shared audit records with named criteria | Trust in dependencies as recorded, shareable evidence |

## Trade-offs observed

| Rust's choice | Cost |
| --- | --- |
| Crate as the unit of compilation and rebuild | Projects split into many crates for build speed; dependents recompile on any change until "relink, don't rebuild" lands |
| Arbitrary code in `build.rs` and proc macros | Supply-chain risk on every developer machine, CI runner and IDE |
| Verification and extension tools fork rust-analyzer and pin nightlies | Tooling for extended languages lags and conflicts with the main toolchain |
| Additive, unified features | Mutually exclusive configurations cannot be expressed safely |
| Registry identity by name and version | No content addressing; yank and quarantine are policy, not structure |

## Questions raised

1. **Editions or content hashes?** Rust evolves syntax with per-crate editions. A content-addressed codebase could instead store code in a canonical form and render it in any edition ([§13.1](../../design.md#131-identity)).
2. **Build-time effects.** Should compile-time and deploy-time code declare the I/O they perform, so builds can be sandboxed and cached by what they read ([§8.1](../../design.md#81-three-stages))?
3. **Feedback for agents.** Rust's diagnostics are the best-studied agent interface among typed languages. What should a verifier's failure output look like for the same loop: counterexamples, unproved obligations with spans, suggested lemmas ([§9](../../design.md#9-proofs-and-verdicts))?

---

## Sources

All accessed 2026-12-20.

- The Rust Programming Language, ch. 4.1 (E0382 output) and appendix G ("Stability Without Stagnation", release trains): https://doc.rust-lang.org/book/
- Edition Guide, "What are editions?": https://doc.rust-lang.org/edition-guide/editions/index.html ; Rust 2024 edition notes: https://doc.rust-lang.org/edition-guide/rust-2024/index.html
- Edition team triage minutes, 2026-09-15, 2026-09-29, 2026-10-27 (via search summaries): https://hackmd.io/@rust-edition-team/Bk753kPtze, https://hackmd.io/@rust-edition-team/HJGhgwKcfe, https://hackmd.io/@rust-edition-team/B1Y-9S02Gl
- Crater README: https://github.com/rust-lang/crater
- Rust compiler performance survey 2025 results: https://blog.rust-lang.org/2025/09/10/rust-compiler-performance-survey-2025-results/
- 2025 State of Rust Survey results (2026-03-02): https://blog.rust-lang.org/2026/03/02/2025-State-Of-Rust-Survey-results/
- Rust RELEASES.md (1.78 diagnostic attributes, 1.81 `#[expect]`, 1.85 2024 edition, 1.90 LLD, 1.99 Cargo CI incremental and workspace default-features): https://github.com/rust-lang/rust/blob/master/RELEASES.md
- Rust project goals 2026 (parallel front end, Cranelift, relink-don't-rebuild, polymorphization, TPDE, incremental, cargo-semver-checks, crates.io supply-chain hardening, verifiable mirroring, cargo script, safety-critical Clippy lints): https://goals.rust-lang.org/2026/goals.html
- Clippy README: https://github.com/rust-lang/rust-clippy
- cargo-semver-checks README: https://github.com/obi1kenobi/cargo-semver-checks
- Cargo book, build scripts: https://doc.rust-lang.org/cargo/reference/build-scripts.html ; Rust Reference, procedural macros: https://doc.rust-lang.org/reference/procedural-macros.html
- cargo-vet: https://mozilla.github.io/cargo-vet/ ; RustSec: https://rustsec.org
- Verus guide, "Using LLMs to Help Write Verus Proofs" and IDE chapter: https://verus-lang.github.io/verus/guide/print.html
- Deligiannis et al., "RustAssistant / Fixing Rust Compilation Errors using LLMs", arXiv 2308.05177, ICSE 2025: https://arxiv.org/abs/2308.05177
- SafeTrans, arXiv 2505.10708: https://arxiv.org/abs/2505.10708
- "Evaluating and Improving Automated Repository-Level Rust Issue Resolution with LLM-based Agents" (Rust-SWE-bench), arXiv 2602.22764: https://arxiv.org/abs/2602.22764
- RepoLaunch, arXiv 2603.05026: https://arxiv.org/abs/2603.05026
- Ho et al., SymCrypt with Aeneas and Lean, arXiv 2609.15648: https://arxiv.org/abs/2609.15648
- "Shape of errors to come" (Rust blog, 2016-08-10): https://blog.rust-lang.org/2016/08/10/Shape-of-errors-to-come.html (cited from memory)
- In this repo: [design.md](../../design.md)

Not verified: the exact date crates.io trusted publishing launched (2025, from memory); rustfmt style-edition details; whether `min-publish-age` has shipped in Cargo (the goal describes it as being built).
