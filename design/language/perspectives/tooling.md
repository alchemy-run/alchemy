# Perspective: tooling

Reduce step over every `languages/*/tooling.md` plus the tooling-relevant parts of other pages. **Nothing is designed yet.** This page compares and lists options; it does not decide. The open design questions it feeds are [design.md §13](../design.md#13-codebase-store-identity-gates) (store, identity, gates), [§9.3](../design.md#93-caching-and-early-cutoff) (proof caching) and [open question 18](../design.md#open-question-18-where-code-lives) (where code lives):

```
A: files are the source of truth; the store is a derived cache
B: the store is the source of truth (Ship, Unison)
C: the store is the source of truth; a checkout projects editable files and re-ingests them (leaning)
```

Coverage: this page integrates all forty-two folders under `languages/`: the original thirteen, Batch A (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt), Batch B (Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell, Racket) and Batch C (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix). Thirty-eight of the forty-two have a `tooling.md` (TypeScript + effect, Lean 4, Rattle, Blood, Unison, Ship, Zig, Vine, Wing, and all of Batches A, B and C). Bend 2, Scala 3, Python and C# have none; their rows come from verification, runtime, overview and metaprogramming pages, and many cells are blank (`—`) because the inputs say nothing. Three markers trace the integration: "New with Batch X" opens a section or tension that batch introduced; "Changed with Batch X" records what a batch added to, or changed in, the reading of an existing section (later notes qualify earlier ones rather than replace them); "Added with Batch X" heads a batch's rows in the options catalogue and in [§1c](#1c-stability-and-project-health).

Changed with Batch A: none of the ten new languages has a codebase store or content-addressed code; every one keeps files as the source of truth. What they add is the other half of tooling: how a language changes without breaking its users (Rust editions, Swift language modes, OxCaml maturity levels, [§2.11](#211-stability-editions-and-language-evolution)), how diagnostics are designed as an interface ([§2.12](#212-diagnostics-as-an-interface)), how proofs are cached, replayed and reported (SPARK), how a publish is checked for compatibility (Move, `cargo-semver-checks`), and how small research projects fare ([§3](#a-company-backed-toolchain-vs-continuity)).

Changed with Batch B: again, none of the ten has a codebase store, and every one keeps files canonical; Rocq's and Dafny's pages name content addressing as the absent piece ("`.vo` digests detect inconsistency but do not give early cutoff by signature or a shared cache"; "a content-addressed proof cache (design §9.3) is the obvious alternative"). What the provers and specification languages add is the agent-facing half of tooling: machine protocols for hole-driven editing that agents can drive ([§2.14](#214-interactive-checker-protocols)), MCP servers, skills and published results on LLM proof generation (F*, Dafny, Rocq, Quint, P; [§2.9](#29-ai-agent-workflows-and-skills)), the measurement and replay of unstable SMT proofs ([§2.13](#213-proof-stability-solver-pinning-and-replay)), reverse-dependency CI as a stability contract (Rocq, [§2.11](#211-stability-editions-and-language-evolution)), search by type (Hoogle) and tools that follow bindings through macros (Racket) ([§2.15](#215-search-by-type-and-tools-that-follow-bindings)), languages packaged as libraries (`#lang`, [§2.16](#216-languages-as-libraries-lang)), and a release process gated on a formal model plus differential testing (Cedar, [§2.7](#27-testing-workflows)).

Changed with Batch C: still no language in the set keeps *definitions* in a content-addressed store besides Unison, Ship and Blood, and all nine new languages keep files canonical. But Batch C brings the one deployed content-addressed store of *build results*, the Nix store, with closures, binary caches, signatures, garbage collection from roots and atomic rollback ([§2.17](#217-artifact-stores-closures-roots-and-rollback)); it is also the input closest to Alchemy's own plan/apply, and its pages state exactly where it stops (mutable state, secrets, external resources with identity). Flix adds a supply-chain gate built from effect types: per-dependency security contexts plus a lock file of hashed effect signatures that fails the build when a dependency's permissions widen ([§2.18](#218-effect-signatures-as-a-supply-chain-gate)). Elixir and Julia add tooling for systems that are changed while they run (remote shells, hot code loading, Revise, world age, invalidation; [§2.19](#219-live-systems-hot-reload-remote-shells-notebooks)). CUE and Julia add per-module language versions and editions ([§2.11](#211-stability-editions-and-language-evolution)); PureScript a versioned core IR consumed by other backends and search by type over its registry ([§3](#one-compiler-vs-many-tools), [§2.15](#215-search-by-type-and-tools-that-follow-bindings)); Ur/Web, Links, Terra and PureScript add project-health data points for small and research-paced projects ([§3](#a-company-backed-toolchain-vs-continuity)).

---

## 1. Matrix

### 1a. Storage, identity, incrementality

| Language | Source of truth | Identity of a definition | Hash scheme | Incremental unit / early cutoff |
| --- | --- | --- | --- | --- |
| TS + effect | Files + git | Path + export name | — | Project (`tsrs -b` build mode); no per-definition cutoff stated |
| Lean 4 | Files (Lake package) | Module + declaration name | Content-hashed Lake traces | Per module/file; `theorem` is irreducible and checked in parallel |
| Rattle | Files (`src/ specs/ proofs/`) in a Bazel monorepo | `ItemId` = FNV hash of the **path** | FNV for ids; SHA-256 for AnTT groups | Salsa-style queries per batch and item; spans relative to item; goals list what they use; AnTT groups validated by a trace of interface hashes + bodies only of what was unfolded |
| Bend 2 | Files (`LAWS.bend`, `PROOF.bend`, …) | Path, or `0x<hash>` for hub packages | Content hash for published packages | `tools/bend-cache`: per-def proof cache keyed by hashes of what each check read |
| Vine | Files (`.vi`) | — | — | — |
| Blood | Files on disk are the editing surface; a "K2" store (write-ahead log + pack files, no SQLite) is synced from them by every verb (`--frozen` skips) and holds checked definitions, branches and caches; it can be rebuilt from source | Content hash plus a **lineage** that survives renames and moves; printed names carry 48 bits of hash (`module.fn#<12 hex>`) | Per-definition hash (function Unknown; BLAKE3 likely, Inferred medium); derived rows keyed by target and trait hashes; packages pinned `blake3:` | Per definition, explained by `check --why-rechecked`; structural, signature or callee changes widen the recheck; test verdicts invalidated per definition. Site demo: rename → nothing, body → itself, signature → callers ("32 ms", Claimed) |
| Unison | Store (SQLite codebase); scratch `.u` files are transient | Hash; names are pointers | SHA3-512 over name-free AST, deps by hash, cycles hashed as one unit | Per hash: typechecked once per hash, forever; `update` propagates to dependents |
| Ship | Store (`.ship/`, one exclusive SQLite file owned by `ship-serve`) | Stable `@id` + `ship:` URI | Three-stratum hash ladder (`content_hash`, `def_sig_hash`, `check_key`, `closure_hash`, …) | Per definition; `def_sig_hash` is "the early-cutoff barrier" |
| Zig | Files; `build.zig` is Zig code | Path | Content-addressed build cache; packages pinned by hash in `build.zig.zon` | Build-graph step; configure step cached in its own process |
| Scala 3 | Files; TASTy as typed-tree output | — | — | — |
| Python | Files; bytecode not stable across versions | — | — | Dynamo caches compiled graphs behind **guards** |
| C# | Files (Roslyn) | — | — | Incremental source generators re-run a step only when its input changed **by value** |
| Wing | Files + npm; deploy state in Terraform/CloudFormation | Path for code; a resource's construct-tree path becomes its Terraform identifier | — | Whole compile + synthesis per run; none stated |
| Rust | Files; Cargo packages (crates) | Crate `name@version` + item path | `Cargo.lock` checksums for dependencies; none for code | rustc caches queries on disk, but the rebuild unit is the **crate**: every dependent recompiles, linking starts over; "relink, don't rebuild" on a public-API hash is a 2026 goal awaiting review |
| Swift | Files; SwiftPM packages (`Package.swift`) | Module + name (module selectors `M::x`) | — | Per module/target; compilation caching SE-0547 (6.5), mechanism not described on the page |
| Hylo | Files; one module per directory, archived as `.hylomodule` | Module + name; compiler-internal ids are deterministic offsets, not hashes | **Module interface hash** (`--emit-module-interface-hash-to`) | Per module: a dependant recompiles only if the dependency's interface hash changed (early cutoff at module granularity) |
| Vale | Files (`valec build mod=path`) | Module + namespace | — | None stated |
| Koka | Files; module path = directory path | Module path + locally qualified name (`int/show`) | — | Per module: `.kki` interface files cache types and inlinable Core; concurrent builds (`-j`, default 16) |
| OxCaml | Files + opam packages (dune) | Module path | `.cmi` CRCs; `Marshal`'s code digest | Per module (dune); not described further |
| ATS | Files (`.sats`/`.dats`/`.hats`/`.cats`) + Makefiles | Path; one `assume` per abstract type per program | Third-party bats: patsopt output keyed by toolchain content + every file reached by `staload` | bats caches **only passing runs** |
| Move | Files + `Move.toml`; once published, bytecode on chain | `(address, module name)`; named addresses bound at build or publish; Sui packages are immutable objects with ids | None for identity; `verify-package` compares rebuilt bytecode with what is on chain | — |
| SPARK | Files; GNAT project files (`.gpr`) | Ada path + profile string (proof-manifest rules) | Proof cache keyed by verification condition (VC) and limits | Per subprogram (`--limit-subp`) and per VC; session files and TOML manifests replay runs |
| Effekt | Files + git | Module path = file path | — | None: whole-program compiler (monomorphization), no separate compilation |
| Idris 2 | Files; `.ipkg` packages; module name = file path | Module + name | TTC binary format versioned separately from the compiler | Per module (`build/ttc`); issue #3927: private-definition changes that affect dependents not detected |
| Agda | Files; `.agda-lib` libraries | Module + name | — | Per module: `.agdai` interface files per Agda version under `_build/VERSION/`; rebuild by staleness; `-j` parallel at module granularity (2.9); no content-addressed or remote cache |
| Rocq | Files; opam packages; dune `rocq.theory` or `rocq makefile` | Logical path (`-Q`/`-package`) + name | `.vo` files record digests of their dependencies and refuse mismatches | Per file; `-vos` (interfaces only, skip opaque proofs) then `-vok`; async parallel proof checking; no shared remote cache |
| F* | Files; Make rules generated by `fstar.exe --dep full` | Module + name; per-target files (`A-ocaml.fst`) | `.checked` keyed on source digest + cache version (not the compiler binary) | Per module: `.checked` holds checked declarations and their SMT encoding; IDE incremental by file prefix |
| Dafny | Files; `dfyconfig.toml`; `.doo` library archives | Module + name; `{:id "..."}` keeps a declaration's cache identity | Language server: parse/resolve caches keyed by content hash | IDE: per symbol, in memory (Boogie `VerificationResultCache`); CLI: none (`EmptyVerificationResultCache`), every `verify` re-verifies all |
| Cedar | Policies wherever the application stores them (files, Amazon Verified Permissions) | Policy id; entity UIDs | — | None stated |
| TLA+ / Quint | Files (`.tla`, `.qnt`); modules imported by path | Module + name | — | None: no build; each run is a check |
| P | Files + `.pproj` | Machine/event names in one flattened program | — | None: whole program; "does not support … separate compilation and dependency analysis"; dependencies copied in |
| Haskell | Files; Cabal packages from Hackage | Package `name-version` + module + name | cabal-install's content-hashed store for built packages ("Nix-style local builds") | Per module (GHC `.hi`/`.o`); `-jsem` jobserver shares cores across GHC processes; Template Haskell forces object code and serialises the graph |
| Racket | Files; packages from a catalog | Module path + binding (resolved by scopes) | `.dep` checksums (SHA-1, unverified on the page) | Per module: `compiled/*.zo` rebuilt when source or a dependency's compiled form changes |
| Ur/Web | Files; `.urp` project files | Module path + name (database names derived from module paths) | — | Whole program every build; a `urweb daemon` caches type-inference results per file; `-tc` stops after type checking |
| Links | Files | Module path + name | — | None stated: interpreted, or compiled to JavaScript per run |
| PureScript | Files; Spago 1.x workspaces (`spago.yaml`) | Module + name; registry packages by name + version | `output/cache-db.json`: SHA-512 per input file; registry tarballs SHA-256 (SRI) | Per module by content hash; **no early cutoff**: a module rebuilds if any dependency was rebuilt after it ("smarter incremental rebuilds" promised in 0.14, not shipped) |
| Elixir | Files; Mix projects | Module + function/arity; a shipped closure names its module by an MD5 of the module's code | `mix.lock` checksums; closure `Uniq` = MD5 of the `.beam` | Per file, over a graph of **compile / export / runtime** edges; macros make compile-time edges, so edits cascade; `mix xref explain` says why a file recompiles |
| Julia | Files; Pkg environments (`Project.toml` + `Manifest.toml`) | Package **UUID** + module + name | `git-tree-sha1` per dependency source tree; artifacts by tree hash | Per package: precompile caches with native code; compiled code is **invalidated** when a new method changes what a cached call would dispatch to |
| Terra | Files; Lua `require` paths | Lua table path (modules are Lua values) | — | None: Terra functions compiled when Lua defines and first uses them |
| Nix | Files + git for source; the **store** (`/nix/store`) for build results and whole source trees | Attribute path in a repo; a store path `/nix/store/<hash>-<name>` for each output | SHA-256 of a fingerprint, truncated to 160 bits, Nix32; **input-addressed** (by recipe) by default, **content-addressed** for fetchers (experimental in general) | Per derivation (a build step), never per definition; no incremental re-evaluation below the flake; an evaluation cache keyed by the locked flake's hash |
| CUE | Files; modules (`cue.mod/module.cue`) | Module path with major-version suffix + package + field path | OCI blob digests only (module zips) | None stated; evaluation is per run |
| Flix | Files; `flix.toml` project | Module path + name; packages by GitHub repository + version, reached through a consumer-chosen **mount** | `packages.lock`: SHA-256 of every manifest and package file; `effects.lock`: SHA-256 of each dependency function's **type-and-effect signature** | Whole-program compilation from source; the REPL keeps the project in memory and recompiles incrementally |

### 1b. Workflow

| Language | Merge model | Review / gates | Test caching | Editor / LSP | AI-agent support | Distribution |
| --- | --- | --- | --- | --- | --- | --- |
| TS + effect | git, per line | CI + 111 oxlint `effecttsgo` rules (102 errors) | — | `@effect/tsgo` plugin: `yield*` hover, Layer graphs, refactors; VS Code debugger panels | Diagnostics readable in the build | npm |
| Lean 4 | git | `#print axioms`, `lake comparator`, `lake check` | Lake artifact cache, remote caches (S3, Reservoir) | IR interpreter in editor; info trees map syntax → types/goals | `lake comparator` replays untrusted proof files through independent kernels | Lake `[[require]]`, Elan toolchains |
| Rattle | git (Bazel) | Human reads `src/` + `specs/` only; `bazel build` prints axioms | AnTT SHA-256 cache ("its weakest part") | — | Two shipped Agent Skills, `AGENTS.md`, habits-to-drop + symptom→fix tables | None: "no package manager or registry" |
| Bend 2 | git | `bend PROOF.bend` → `ALL PROOFS CHECK`; `--verdict` Lean kernel recheck | per-def proof cache (`bend-cache`) | — | LAWS (human) / PROOF (AI) split | `bend --publish` → permanent content hash |
| Vine | git | — | — | `vine lsp`, `vine fmt`, VS Code, Helix (tree-sitter) | — | `cargo install --git` |
| Blood | git plus `blood merge-driver` (a merge driver over definitions, `setup-git`); branches in the store, unsaved edits merged 3-way | `lint --ratchet`, `profile --prove`, `test --publish-gate` (consecutive passes); package `caps` checked | Verdicts cached and invalidated per definition ("no pass is trusted until that run passes too"); Claimed "any test only ever runs once" | No LSP or formatter (Verified absence); `show --expanded`, `map`, `find` structural search and replace | "Agent-first": diagnostics state the rule then the fix, grouped by root cause, `--fix`, `--json`; `find --rules` codemods keep identities; `blood guide` | `package.blood` manifests with per-dependency capability grants; locked names with provenance receipts; signed bundles (`forge push/pull`, ed25519) |
| Unison | Per definition; formatting/import order cannot conflict; `UCM_MERGETOOL` | Share renders PRs as definition-level diffs | Pure `test>` results cached by hash; survive renames | UCM, LSP, UCM Desktop; `find` by type | `ucm mcp`: 4 transcript tools tiered by privilege + `learn` | Share; `lib.install @owner/lib/releases/x` |
| Ship | `Squash.Plan` replayed by `VerifiedSquash.verify`, fails closed | Topic gates (`Reject/Warn/Allow`) over structural diff queries in `workspace.sexp` | Tests are CAD definitions; `closure_hash` decides re-run | `ship-lsp`, `ship-studio`, `ship-tui` | Edits as S-expression batches with `--why`; "agent skills" **unverified** | Releases ship `Std` as a source snapshot |
| Zig | git | — | Content-addressed step cache; `--cache-poison` | Build Server Protocol exposes config | — | `build.zig.zon`, hash-pinned |
| Scala 3 | git | — | — | TASTy is the IDE's input | `language.experimental.safe` aimed at agent code; spec strings keep the prompt | TASTy is the distribution format |
| Python | git | Four checkers (mypy, pyright, Pyrefly, ty) | — | — | — | Bytecode tools version-pinned |
| C# | git | AOT analyzers at publish (`IsAotCompatible`) | — | Roslyn | — | — |
| Wing | git | Platform `validate(config)` hooks over synthesized JSON fail compilation; cloud snapshots asserted in CI | None; `-s assert` compares the stored `main.tf.json` instead of redeploying | `wing lsp` (the same `wingc.wasm`), VS Code extension, JS debugger via source maps; Wing Console over the simulator | — | npm tarballs from `wing pack`; trusted `@winglibs` scope |
| Rust | git | Clippy (800+ lints, `correctness` deny by default), `cargo fmt --check`, `#[expect(lint)]` warns when a suppression stops firing; `cargo-semver-checks` (245 lints; planned default in `cargo publish`); `cargo-vet` audit records; Crater before releases | Doctests compiled and run by `cargo test`; no result cache | rust-analyzer (salsa front end, runs `cargo check`; expands proc macros, so opening a project runs dependency code) | Diagnostics as JSON with machine-applicable suggestions; studies in [§2.9](#29-ai-agent-workflows-and-skills) | crates.io: immutable versions, yank, trusted publishing via OIDC, quarantine planned (RFC 4016) |
| Swift | git | Warning groups controlled per declaration (`@diagnose`), file or target; `swift format lint` | — | SourceKit-LSP in the toolchain; "Expand Macro" refactoring; VS Code extension on Open VSX | Nothing language-specific; stable diagnostic group ids (`[#DeprecatedDeclaration]`), `swift package describe --type json` | SwiftPM: git URLs + semver, `Package.resolved`; registry (SE-0378/0391/0536); SBOM (6.4) |
| Hylo | git | Tour snippets marked `expect="ok"`/`expect="error"` checked in CI | — | `hylo-language-server` (VS Code/Open VSX, Neovim, JetBrains, Emacs); Wasm playground | Playground's `compile({ files, emit })` request/response | None (Planned, "probably using GitHub as a package registry") |
| Vale | git | — | — | Community VSCode highlighting/autocompletion plugin; no LSP | None ("0% of this article was written by AI") | None ("cloning it from github"); Valen: `Valen.toml` with `[rust-dependencies]` via Cargo |
| Koka | git | — | — | Language server built into the compiler; inlay hints show resolved overloads and implicit arguments; code actions derive `show`/`(==)`; Wasm playground (deployment not verified) | Regular structured errors (`context`, `term`, `inferred type`, `hint`) | None ("Package management of Koka modules" unchecked on the README task list) |
| OxCaml | git | `-extension-universe` caps what a library may use; expect tests record compiler output | — | Patched merlin and ocaml-lsp-server, vendored into the compiler repo | `AGENTS.md` + `CLAUDE.md` in the compiler repo (for compiler developers) | Its own opam repository (~600 package dirs) of patched tools; libraries published twice (stripped for OCaml, full for OxCaml) |
| ATS | git | bats `fixtures`: `accept/` must pass, `reject/` must fail with the exact patsopt error | bats: shared cache of **passing** patsopt runs only | No official LSP; syntax highlighting (community) | No project support; bats appears agent-written against patsopt as oracle (inferred) | None in ATS2; bats (third party) adds lockfile + package repository |
| Move | git; on-chain upgrade | Publish runs the bytecode verifier, linker and **upgrade compatibility check** on chain; `aptos move lint`, Sui `[lints]` | — | Aptos and Mysten language servers (VS Code); prover runnable from the editor (Aptos) | Move Prover MCP service + Claude plugin (Aptos); Sui Prover Claude Code plugin; `move-prover/CLAUDE.md` | Publish = transaction; git/local/on-chain deps; Sui Move Registry (`mvr`); no semver resolution |
| SPARK | git; session files or manifests committed | `gnatprove` as a build step; `--warnings=error` fails on stale justifications; per-unit level by convention ([levels](../languages/spark/levels.md)) | **Proof cache** (memcached or file) of conclusive results; replay from session files or TOML manifests | GNAT Studio (prove line/region, counterexample paths), VS Code "Ada & SPARK" (SARIF report) | Repo `AGENTS.md` + three skills (for tool developers); located messages, validated counterexamples | Alire crates (incl. `gnatprove`); GNAT Pro / SPARK Pro yearly releases |
| Effekt | git | Community build of 22 downstream projects gates every compiler PR | — | VS Code extension installs the compiler; LSP with inlay hints for **capture sets**; holes panel | Holes (including natural-language `<" … ">` holes) published as structured data via a custom LSP notification | npm (`@effekt-lang/effekt`), Nix; no package manager |
| Idris 2 | git | Golden tests of compiler output (990 `expected` files); `failing` blocks must fail | — | **IDE protocol** (S-expressions over stdin or a socket): case split, add clause, make lemma, proof search, generate definition, `:metavariables`; community `idris2-lsp` exposes them as code actions | Nothing official; the page calls the IDE protocol "the obvious substrate for an AI agent driving the type checker" | pack (community): compiler-pinned **collections**; no official package manager |
| Agda | git | `--safe` per module/library; `false` label tracks soundness bugs | — | **Interaction protocol** (`--interaction`, `--interaction-json`); Emacs mode in the binary; VS Code via the Agda Language Server; holes, case split, refine, Mimer `auto`, Search About | Nothing official; protocol "agent-shaped"; `agda2train` generates ML training data | `.agda-lib` paths in a per-user file; no registry, lock file or fetching |
| Rocq | git | ~80 external projects built on every prover PR (`Makefile.ci`), overlays for breakage; coqbot minimizer | — | RocqIDE (XML protocol), VsRocq, rocq-lsp (LSP + **Pétanque** low-latency protocol), Proof General, Coqtail, jsRocq | Pétanque + several **MCP servers** (`rocq-mcp`, Boulodrome, `mcp-coq-lsp`), JetBrains RocqStar, "Rocq Skills"; AI credited with 18 kernel bug finds | opam `rocq-released`; Rocq Platform (curated, months behind) |
| F* | git; large projects freeze a version or track `master` | `--report_assumes error`; `[@@expect_failure [codes]]`; hierarchical CI advancing pinned hashes (Everest) | `.checked` files | `--ide` JSON protocol (push/pop declarations) for Emacs and VS Code; `fstar-mcp` wraps it for agents | **proof-copilot** plugin (agent + nine skills), `agent-guide.txt` on the website, a book part on rubrics/templates/audits | Weekly dated releases with bundled Z3; opam, Nix, Docker; no package registry |
| Dafny | git | `dafny audit --compare-report` fails CI on new assumptions; brittleness gates (resource-count variance); `dafny format --check` | IDE only; CI rebuilt per project (IronFleet, AWS) | `dafny server` LSP: as-you-type verification, per-batch resource units, counterexamples, code actions that insert proof scaffolding | Nothing official; structured `--log-format json`; strong benchmark results (DafnyBench, vericoding) | `.doo` archives (record verifier version and options); no registry |
| Cedar | git; RFCs | Release gated on Lean model, proofs and differential tests being current; `cedar-benchmarking` thresholds | — | `cedar-language-server` (not read); playground | None; IAM Policy Autopilot (an MCP server for IAM, not Cedar) | crates.io, Wasm package, Go/Java implementations; Amazon Verified Permissions as hosted store |
| TLA+ / Quint | git | Non-zero exit + JSON traces from TLC/Apalache; Examples `manifest.json` as a conformance corpus | — | TLA+ VS Code extension (Toolbox unmaintained); Quint LSP with types and effects on hover; ITF trace viewer | **Quint skills** (`gh skill install`, Claude Code plugin), Quint Studio (MCP), Veil skills; Apalache `AI_POLICY.md` | None: files by path, CommunityModules jar |
| P | git | Tutorials compiled and checked in CI; regression corpus | — | Peasy (VS Code: highlighting, trace and state-machine views); no LSP (issue #942) | **PeasyAI** MCP server (27 tools, 14 resources); JSON traces queried by agent tools | NuGet `dotnet tool`; Docker image; `<IncludeProject>` copies files |
| Haskell | git | HLint, Ormolu/Fourmolu; numeric error codes with a public index | doctests via `doctest`/`cabal-docspec`; no result cache | HLS (ghcide + plugins, case split, hole fits); GHCi typed holes | Nothing official; Hoogle JSON API, typed holes, error index | Hackage (mutable bound revisions), Stackage snapshots, Stack, Nix, GHCup |
| Racket | git | Release notes name every change that "could cause existing code to fail" | `raco test` over `test` submodules | DrRacket **Check Syntax** (binding arrows through macro expansion), macro stepper; racket-langserver reuses DrRacket's APIs | Nothing official; Rhombus FAQ: agents "pretty good at writing idiomatic Rhombus code" | Package catalog with a build server testing every package against the release |
| Ur/Web | git | Whole-program checks after type checking (sidedness, "too higher order" code, side-effecting `GET`) fail the build | — | Emacs mode, Flycheck; `urweb -startLspServer` ("basic implementations for autocompletion, hover and compiler errors", needs `.urs` for every module, no prebuilt editor plugins) | None in the project; Nectry puts an LLM front end on typed Ur/Web components | None: libraries as git repositories, symlinked into the compiler's path; removed from Debian since 2019 |
| Links | git | Test runner over stdout/stderr regexes; repository rules (registered tests, whitespace) | — | Emacs mode, Vim plugin (2019); TryLinks web IDE (2024); no LSP or formatter | Nothing; REPL prints types, `@withtype` searches by type (analysis on the page) | opam for the compiler (`links.0.9.1`–`0.9.8`); no package manager for Links code |
| PureScript | git | `purs-tidy check`; compiler lint warnings; registry tests each package against other compiler versions | — | `purs ide server` inside the compiler (JSON protocol): completion with auto-import, typed holes, case split; PureScript language server on top | Nothing; `purs ide` JSON, type search when Pursuit is reachable (behind bot protection in late 2026) | Registry: immutable SHA-256 (SRI) tarballs, daily **package sets**; Spago solver or set; `spago.lock` |
| Elixir | git | `--warnings-as-errors` turns the type checker's warnings into a gate; `mix xref` | ExUnit `async: true` runs test modules concurrently in isolated processes; doctests | Expert (official, **alpha**); compiler lock + listeners (1.18) so editor, IEx and Phoenix share one build; structured `typing_traces` | Nothing first-party; Tidewave (Dashbit) connects agents to a running Phoenix app over MCP (product description, not read); stable textual AST round-trips edits | Hex + `mix.lock`; Git and path deps; Gleam deps (1.22) |
| Julia | git | `Aqua.jl`, `JET.jl`; `Test` stdlib with `@inferred`, `detect_ambiguities`, `detect_closure_boxes` | — | LanguageServer.jl (symbol-level); **JETLS** (compiler inference, "Not production-ready"); REPL + Revise | Repo `AGENTS.md` + skills requiring an `Assisted-by: <tool> (<model>)` commit trailer (for contributors) | General registry (git repo of metadata, bot registration); manifests pin tree hashes; artifacts per platform; SAT resolver (1.14) |
| Terra | git | — | — | None maintained by the project; Lua tooling partly works | Nothing; maintainer had an AI assistant audit a branch for documentation/implementation gaps (2026-08) | Binary releases; no package manager (Lua `require`) |
| Nix | git; flakes pin inputs in `flake.lock` | `nix flake check`; Hydra: channel updates wait for required jobs (including NixOS VM tests); `allowedReferences = []` asserts what an output may reference | The store itself: an output already built or substitutable is not rebuilt | `nix repl`, `--debugger`, eval profiler, official formatter (RFC 166); nil and nixd (not read) | 2026 policy: a responsible human, disclosure of "non-trivial use of automation", human-written PR text | Store closures; **binary caches** of signed `.narinfo` + NAR; Nixpkgs (one repository) |
| CUE | git | `cue vet` (silent on success); **Unity** corpus of third-party projects run against language and evaluator changes | — | `cue lsp` ("still under active development"); hover shows the value "with all conjuncts unified" | Nothing; order-independent files and every-position errors suit agents (page's analysis) | **OCI registries** (Central Registry); MVS, no lock file |
| Flix | git | `eff-check` exits 1 when a dependency's locked effect signatures change; **security context** per dependency | — | One JAR is also the LSP: hover shows "the type and effect", inlay hints for missing effects, type-directed hole completion | Book page "For LLMs" listing changed syntax; repo LLM contribution policy | GitHub releases (`package.fpkg`), no central registry; MVS; `packages.lock` + `effects.lock` |

### 1c. Stability and project health

Added with Batch A, extended with Batches B and C. How each language promises (or does not promise) that code keeps compiling, and who is behind it. Cells for the original thirteen are filled only from what this document already states.

| Language | Stability mechanism | Status on 2026-12-20 (as the pages state it) |
| --- | --- | --- |
| TS + effect | — | — |
| Lean 4 | Elan toolchain pins | — |
| Rattle | — | — |
| Bend 2 | — | — |
| Vine | — | — |
| Blood | — | 0.0.4 compiler; store tied to the compiler that wrote it ("store vintage") |
| Unison | — | — |
| Ship | — | — |
| Zig | — | — |
| Scala 3 | TASTy "readable by later minors" | — |
| Python | — | Bytecode not stable across versions |
| C# | — | — |
| Wing | None ("This is a pre-release") | Sponsoring company closed 2025-04; community fix sprints 2026 |
| Rust | Six-week trains; nightly-only **feature gates**; **Crater** over public crates before releases; opt-in per-crate **editions** compiled to one IR; future-compatibility warnings; rustfmt style editions | Stable 1.100.1; edition 2024; no 2027 edition announced |
| Swift | Public evolution proposals; **language modes** (5, 6) per module/target, interoperating; one-at-a-time **upcoming-feature flags** with `:migrate` fix-its; experimental flags for years | 6.4.4; 574 proposals; book lags proposals |
| Hylo | None | v0.0.11; rewrite of the front end; small team (one principal author); "not ready to be used yet" |
| Vale | None ("still in alpha") | Archived by its author; last release 0.2 (May 2022); successor Valen pre-0.1 |
| Koka | None; breaking changes in minor versions | v3.2.9; research language; book and repo disagree on latest version |
| OxCaml | Per-extension **maturity** (Stable/Beta/Alpha) and `-extension-universe` per library; **erasable** extensions stripped for upstream; "no promises of stability … for its extensions", but every OCaml program stays valid | `5.4.0-ox9`; Jane Street's production compiler |
| ATS | None; breaking renames in minor releases; ATS3 does not compile ATS2 | ATS2 frozen (last release 2020); ATS3 pre-release; one maintainer |
| Move | Aptos numbered language versions + on-chain feature flags; Sui per-package editions with `sui move migrate`; on-chain **upgrade policies** for published code | Two forks evolving apart; releases every few weeks (Aptos) to weekly (Sui) |
| SPARK | Yearly releases with an "Incompatible Changes" section; proofs not guaranteed stable across prover versions (steps and manifests reproduce a run) | SPARK Pro 26 current, 27 documented; AdaCore |
| Effekt | None ("everything is subject to change"); "Language Evolution" page for researchers | v0.89.0; weekly 0.x releases; community build as regression net |
| Idris 2 | Implicit: 0.x, deprecations in the changelog, `langversion` in `.ipkg`; pack collections as the practical consistency unit | v0.8.0 (2025-10-31); main active; 106 contributors; 659 open issues, 12 "proof of false"; Yaffle core not merged |
| Agda | Haskell PVP since 2.7; every major release breaks code; interaction protocol unversioned ("**breaking** for frontends") | 2.9.0 (2026-11-13); academic community; 10 open `false` issues |
| Rocq | Twice-yearly time-based releases; "**Changed**" entries after deprecation warnings; **reverse-dependency CI** of ~80 projects with overlays and a 7-day contract; OCaml plugin API unstable | 9.3.1 (2026-12-15); Governance v1.0 (2026-06); Platform ships 9.1 |
| F* | None beyond migration notes; "We don't maintain old releases"; Z3 version pinned per release | Weekly dated releases (`v2026.12.20`); MSR + Inria; HACL* frozen on an old F* |
| Dafny | Breaking changes in release notes; migration flags (`--function-syntax`, `-mimicVerificationOf`); `.doo` refuses other versions; Z3 pinned per release | 4.11.0 (2025-08); no 2026 release; commits near zero most of 2026, 90 in December |
| Cedar | **Language version** (4.7) separate from SDK version (4.16.0); language-breaking changes starred; RFC stages Pending → Unstable (Cargo feature) → Stable, stabilization requiring model + DRT updates | AWS; CNCF Sandbox; AVP forced Cedar 2 stores to migrate (2026-04) |
| TLA+ / Quint | TLA+ language stable since TLA+2; TLC one rolling 1.8.0; Quint 0.x, "breaking changes are to be expected" | TLA+ Foundation (Linux Foundation); Quint v0.35.0; Toolbox unmaintained |
| P | No written policy; churn in backends and tooling, core language stable since ModP | 3.1.0 (2026-06); AWS-maintained |
| Haskell | GHC proposals; **GR1** stability principle; `base` / `ghc-experimental` / `ghc-internal` tiers; language editions (`GHC2024`); first **LTS** series (9.14) | 9.14.2; 10.0.1-rc1 (2026-12-15); Haskell Foundation |
| Racket | Backwards compatibility as culture; breaking changes named in release notes; large changes tested on the package set (43 of 7,501 modules broke for the set-of-scopes switch) | 9.3 (2026-08); quarterly releases; signing keys rotated after a 2026 build-machine compromise |
| Ur/Web | None: dated snapshots, occasional breaking changes in the CHANGELOG; library users track `master` | Last release 20200209; last commit 2024-03-08; ~20 outside PRs (2024–2026) unmerged; mailing list silent since 2021; substrate of the author's company (Nectry) |
| Links | None stated; breaking changes in point releases (`Option` → `Maybe`, handler syntax); semantics partly set by flags (`--enable-handlers`, `--track-control-flow-linearity`) | Last release 0.9.8 (2023-11); `master` 2025-06; `eio` branch active (2026-12-13), unmerged; Edinburgh research group |
| PureScript | Semver; **CoreFn** (the core IR) is part of the versioned surface; the compiler as a Haskell library is "unstable" | 0.15.17 (2026-11-13); 13 months between 0.15.15 and 0.15.16; promised 0.16 not released; volunteer core team |
| Elixir | v1 forever ("no plans for a major v2"); backwards-compatible minor every 6 months; the type system ships as **warnings**; long soft-then-hard deprecations | 1.20.5 stable, 1.21.0-rc.0; type signatures not yet available; Expert LSP alpha |
| Julia | Semver for documented/`public` API in 1.x; internals change every minor; **editions** per package since 1.14 (parser changes only so far; no migration tool) | 1.13.5 stable, 1.10.14 LTS, 1.14.0-rc1; JuliaHub plus community |
| Terra | `STABILITY.md`: patches never break; a minor may break only **loudly** (a compile error or similar); "no current plans to ever release a version 2.0.0"; diagnostics output excluded | 1.2.2 (2026-08); one active maintainer (also Regent's lead); RAII PR awaiting rework |
| Nix | Named **experimental features** gated by a setting; flakes and the `nix` CLI experimental for six years (RFC 136: stabilise in layers) | 2.36.1; three implementations (Nix, Lix, Determinate Nix) plus a rewrite (Snix), disagreeing on flakes' status |
| CUE | Per-module **`language.version`**: the evaluator interprets each module as its own version and refuses newer ones; per-file **experiments** with recorded preview/stable/withdrawn versions; `cue fix`, `cue mod upgrade` | v0.18.1; v0.18 first LTS line (period not yet stated); CUE Labs (company) distribution |
| Flix | "One Language": no feature flags, plugins or dialects; but 0.x minors "may change the language"; no edition or migration tool; a "For LLMs" page lists changed syntax | 0.82.2 (2026-12-19); module system, packages, effects all changed in Q4 2026; Aarhus-led, funded |

---

## 2. Axis by axis

### 2.1 Source of truth: files vs store

Side by side, how an edit enters the system:

```bash
# Files (TypeScript today): edit, save, build
$EDITOR packages/alchemy/src/Binding.ts
pnpm exec tsrs -b
```

```
# Unison: scratch file → store
tour/main> edit mySquare              -- prepends source to scratch.u
  ⍟ These names already exist. You can `update` them to your new definition:
tour/main> update
```

```bash
# Ship: no file to save; an S-expression batch to the daemon, with a reason
ship edit def add apps/demo@live --into App \
  '(fn scale (doc "…") ((value Int) (?factor Int (= 2))) (returns Int) (* value factor))' \
  --why "Functions and pipes"
```

```text
# Blood (Real, `blood guide`): files stay the surface; every verb syncs the store from disk
Workflow (auto-syncs disk; --frozen skips):
  blood load .                  bind and check the whole checkout
  blood check [PATH|SYM...]     types+ownership (--fix, --verbose)
```

| Option | Who does it | What the inputs say it costs / buys |
| --- | --- | --- |
| A. Files canonical, store as cache | TS, Lean, Zig, Rattle, Bend, Vine, Scala, C#, Python, Wing; all of Batch A (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt), Batch B (Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell, Racket) and Batch C (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix) | Editors, grep, GitHub, agents work as-is; incremental caches "drift" (Unison's comparison); Rust's own list of absences starts with "a codebase store or content-addressed code" ([Rust tooling §12](../languages/rust/tooling.md#12-what-rust-does-not-have)); Rocq: "Content addressing is absent" ([Rocq tooling](../languages/rocq/tooling.md#options-and-questions)); Nix: "Content-address definitions, not just build outputs" is an option its own page lists ([Nix tooling](../languages/nix/tooling.md#options-this-suggests)) |
| A, with a content-addressed store for build **results** and whole source trees | Nix (`/nix/store`, closures, binary caches, GC, profiles); in a smaller form Julia (package sources under directories derived from UUID + git tree hash) and PureScript (immutable SHA-256 registry tarballs) | Deploys and rollbacks become pointer swaps, builds are shared by hash ([§2.17](#217-artifact-stores-closures-roots-and-rollback)); but "the store never holds definitions as units", so "Incremental re-evaluation: None below the flake level" ([Nix tooling §1](../languages/nix/tooling.md#1-where-code-lives)) |
| A, with interactive edits applied by the checker | Idris 2 and Agda: the editor sends a command (case split, make lemma) and the checker returns new source text | Files stay canonical but much of the text is written by the checker; the Idris page asks which of these commands "become operations on the store rather than on text" ([Idris 2 tooling](../languages/idris2/tooling.md#questions-it-raises)) |
| A, with policies stored as data in a hosted service | Cedar (Amazon Verified Permissions) | The record of what runs is the policy store; migrations happen in the service ("handle this upgrade for their customers invisibly") ([Cedar tooling §5](../languages/cedar/tooling.md#5-policy-stores-and-migration)) |
| A, with published code living in the deploy target | Move: source in files, but a publish puts verified bytecode on chain, where it is identified by address and checked for compatibility on upgrade | The deployed artefact, not the repository, is the record of what runs; `verify-package` links them back by rebuilding ([Move tooling](../languages/move/tooling.md#publishing-as-a-type-checked-deploy)) |
| A with a rich store: files canonical for edits, a definition store synced from them that also owns branches, lineages, caches and signed bundles | Blood 0.0.4 | Renames keep identity ("rename refused: projection would lose the identity of …"), git keeps working through a merge driver; the store must be kept in step ("the store is behind the working tree … run blood load . first") and is tied to the compiler that wrote it |
| B. Store canonical, edits through tool | Unison, Ship | Renames free, per-definition merge, never-broken codebase; comments lost (Unison), needs UCM/LSP/MCP; Unison built Share, LSP, MCP, Desktop, merge-tool glue |
| C. Store canonical, checkout projects files, re-ingest on save | design.md lean | Unknown in practice; Ship's export to `.sexp` files (`Export.Auto/Manual`) is the closest visible hint, unconfirmed; Blood's store keeps source text and `blood edit` reprints definitions, but files remain the source |
| Hybrid modes per project | Blood (Claimed: "file-first, git mirror, and full blood store mode") | 0.0.4 shows file-first only; no store-only mode is visible |

Physical store details that exist (Nix's store holds build results, not definitions; it is in the table because it is the only other deployed content-addressed store in the set):

| | Unison | Ship | Blood | Nix (build results) |
| --- | --- | --- | --- | --- |
| Engine | SQLite (since 2021, ~100× smaller than git-style files) | SQLite, `unix-excl` VFS, `locking_mode=EXCLUSIVE` | Own "K2" format: write-ahead log (`k2.wal.*`) + pack files (`std.pack`, `memo.pack`, …); no SQLite (Verified) | A directory of immutable store objects (`/nix/store/<hash>-<name>`), each a file-system object plus its set of references to other store paths |
| Access | UCM process | `ship-serve` daemon over a Unix socket (`$XDG_RUNTIME_DIR/ship` or `.ship/serve.sock`) | The `blood` CLI; a per-branch lock ("this K2 store belongs to another branch") | A root-owned **daemon** on multi-user machines; builds run as dedicated build users; "trusted users" may add unsigned paths |
| History | Append-only; `reflog`, `reset`, `undo/redo` | `ChangeId`, `BlobHash` in the permanent stratum | Branches with heads; pushed manifests with roll-back protection | **Profiles**: a symlink to a generation, which is a symlink to a store path; rollback is one atomic symlink swap; old generations are GC roots |
| Portability | "`.unison` can simply be zipped" | Workspace-local `.ship/`; `ship paths --json` | `--db DIR` / `BLOOD_DB`; a store is tied to the compiler that wrote it ("store vintage") | A closure copies to any machine with the **same store directory**; relocation needs a rebuild because paths are baked into binaries |
| Integrity | — | `Std.Codebase.Read.fsck` | Signed std sysroot manifest; rebuild from source with `blood load .` | Invariants: immutability and the closure property; substitutes accepted on a trusted key's signature; GC deletes what no root reaches |

### 2.2 Identity and hashing

Three identity schemes for definitions appear among the store and hash-based inputs (Batches A and B add only name-based schemes, in the option table below; Batch C adds Nix's two schemes for build *results*, listed after them):

```
path id        Rattle   ItemId = FNV(path); "never take two things for one because their hashes are equal"
hash only      Unison   foo → #1krif5 ; edit → #amrl61, name moves, old hash kept forever
stable id+hash Ship     @id + content_hash / def_sig_hash / closure_hash
               Blood    content hash + a lineage (`b2.store.lineage.v2`) that a rename or move keeps;
                        derivers read a field's `born` name, so derived output survives renames
input hash     Nix      output named by the hash of the recipe that made it (stable, the default)
content hash   Nix      output named by its bytes (fixed-output fetchers: stable; in general: experimental)
```

What goes into the hash:

| | Unison | Ship | Blood | Nix (store paths) |
| --- | --- | --- | --- | --- |
| Algorithm | SHA3-512, base32hex | 32-byte hashes (`hash32`) | Unknown; std has BLAKE3 and package pins are `blake3:`, so BLAKE3 is likely (Inferred, medium) | SHA-256 of a fingerprint string, compressed to 160 bits, printed in Nix32 (`blake3-hashes` is an experimental feature) |
| Names | Removed; binders positional | `content_hash` excludes "path spelling" | Kept apart as the lineage; whether the content hash excludes names is Unknown | The readable name is part of the path and of the fingerprint |
| Docs / comments | Docs are separate terms; comments not stored | `content_hash` excludes doc comments | Source text with doc comments stored beside the checked form (Verified in the std store) | Source trees are hashed as bytes (NAR), so any change renames them |
| Dependencies | Replaced by their hashes (pins transitive implementation) | `closure_hash` covers checked types, `#observe` mode, `Std.Name` reads, comptime file reads | Derived rows keyed by target and trait hashes ("target or trait hash differs from seal") | Input addressing hashes the "fully masked derivation": each input derivation replaced by its own hash, fixed-output inputs by their content hash ("masking"), so a mirror-URL change upstream rebuilds nothing |
| Recursion | Cycle hashed as one unit, members sorted by hash | — | Unknown | References may not form cycles; a self-reference is replaced by a sentinel before hashing (a collision bug here was fixed only in 2.35) |
| Stable identity escape | `unique` type GUIDs, Cloud `ServiceName`, `OrderedTable.named db "users-v2"` | `@id`, `(pin-id …)` on merge | The lineage itself, from the start | None in the store: an edited thing is a new path; identity across versions lives outside (attribute paths, profiles) |

Ship's ladder, reified as values:

| Stratum | Contents | Role |
| --- | --- | --- |
| 1 Permanent history | `@id`, `ChangeId`, `BlobHash` | Never rebuilt |
| 2 Canonical semantic state | `content_hash`, `def_sig_hash`, `type_hash`, `state_root`, `SnapshotDigest` | What the program *is* |
| 3 Rebuildable caches | `check_key`, `closure_hash`, `evaluation_key`, `pin_hash`, native archives | Can be dropped |

```ship
#expect tax_delta.content_changed,
#expect Std.Bool.not(tax_delta.def_sig_changed),
#expect Std.Bool.not(caller_delta.check_key_changed),
#expect caller_delta.closure_changed,
```

design.md §13.1 currently mirrors this with `@id`, `content_hash`, `sig_hash`, `closure_hash`.

Hashes as values (references into the store from code):

```unison
Code.validateLinks : [(Link.Term, Code)] ->{Exception} Either [Link.Term] [Link.Term]
hash Blake2b_512 [Left "including functions!", Right do 1 Nat.+ 1]
```

```text
// Blood: the old site highlighter's hash-literal rule; no public source uses one (Verified)
[/#[0-9a-f]{6,64}\b/y, "n"]
// the 0.0.4 compiler prints definitions with a short hash: blood.own.check_body_rules_in#00071f580194
```

```python
# Bend: import a published package by content hash
import 0x<hash>/main.bend as P
import bend-tensors@0.0.0.1/bend_tensors.bend as T   # name resolved once to a hash
```

| Option | Example | Note from inputs |
| --- | --- | --- |
| Path ids | Rattle | Moving an item is cheap because `Text(ItemId)` keeps the old batch while text is unchanged |
| Tree-path ids for deployed resources | Wing (construct path → Terraform id) | "When refactoring code and resources are moved around, their Terraform identifier could change … hazardous" for stateful resources; explicit relocation promised (#901), not documented ([Wing runtime §4](../languages/wing/runtime.md#4-deployment-and-state-are-delegated)) |
| Hash-only | Unison terms | "The same thing, edited" not expressible; durable data typed by hash can't be read after a type change |
| Stable id + hash ladder | Ship, design §13.1 | Matches Alchemy's Logical ID ≈ `@id` |
| Content hash + lineage, both from the start | Blood | Renames keep identity without a ladder; how many hashes sit behind the lineage is Unknown |
| Hash literals in source | Unison `#x`, Bend `0x<hash>` imports; Blood's highlighter rule, unused in public code (whether source can name a definition by hash is Unknown) | References become first-class values |
| Registry name + version | Rust crates (`name@version`), Swift packages (git URL + semver) | Immutable versions; withdrawal is policy (yank, planned quarantine), not structure ([Rust tooling §12](../languages/rust/tooling.md#12-what-rust-does-not-have)) |
| Address + module name, late-bound addresses | Move (`(address, module)`; `[addresses]` with `"_"` filled at publish) | One source builds for several deployments; upgrades keep the address (Aptos) or publish a new one with old versions still callable (Sui) ([Move storage](../languages/move/storage.md#upgrades-and-compatibility)) |
| Path + profile string for proof settings | SPARK proof-manifest rules (`path = "Hashtbl.M.Model"`, `profile = "…"`) | "Renaming a subprogram orphans its rule"; the VC-keyed cache is what survives refactors ([SPARK tooling §4](../languages/spark/tooling.md#4-results-caching-and-replay)) |
| Display names that disambiguate by type | Koka locally qualified names (`int/show`) | Proposed by the Koka page as a possible display form for hashed definitions ([Koka tooling](../languages/koka/tooling.md#questions-it-raises)) |
| Explicit cache identity attribute on a declaration | Dafny `{:id "..."}` | Lets a declaration keep its verification-cache entry across edits; a name-based patch for what a lineage gives structurally ([Dafny tooling §5](../languages/dafny/tooling.md#5-verification-caching-and-ci)) |
| Identity by binding, not by name | Racket: documentation links (`@racket[map]`) and IDE arrows resolve through `for-label` imports and scopes | Docs and tools cannot point at the wrong `map`; requires every macro to keep binding provenance ([Racket tooling §3, §5](../languages/racket/tooling.md#5-scribble-documentation-as-programs)) |
| Name + version with mutable metadata | Haskell Hackage (maintainers revise version bounds after release) | The Haskell page lists it under "leave": "a content-addressed store makes 'which code' unambiguous instead" ([Haskell tooling](../languages/haskell/tooling.md#what-to-leave-options)) |
| Input-addressed paths for build outputs, content-addressed for fetched inputs | Nix store paths | The path is known before building, so a cache can be asked for it; but an input-addressed path says only what was *supposed* to be built, so trust needs a signature ([§2.17](#217-artifact-stores-closures-roots-and-rollback)) |
| Package UUID + source tree hash | Julia manifests (`uuid`, `git-tree-sha1`); the on-disk directory is a slug of both | Two unrelated packages with one name coexist in a graph; identical trees are shared on disk ([Julia tooling §2](../languages/julia/tooling.md#2-packages-environments-and-manifests)) |
| A dependency named by the consumer (a **mount**) | Flix (`mount = "giftshop"` → `use giftshop::Giftshop`; "A package is named by the repository it is published from, and by nothing else") | Only declared dependencies are in scope; transitive ones are built but unreachable ([Flix tooling](../languages/flix/tooling.md#declaring-dependencies)) |
| Module path with a major-version suffix | CUE (`glacial-tech.example/frostyapp@v0`), after Go | A major version is a different module |
| Closure identity = hash of the whole defining module | Elixir/BEAM: a fun on the wire is `{module, index, MD5 of the .beam, captured values}` | "Editing any function in a module invalidates every closure created by that module's old version" ([Elixir runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is)); the Elixir page asks whether a per-definition hash (Unison-style) would avoid that |

### 2.3 Incremental checking and early cutoff

The same three-row table recurs across implementations:

| Edit | Blood (site demo; the compiler confirms the categories) | Ship | Unison | Rattle |
| --- | --- | --- | --- | --- |
| Rename / doc | Nothing (id stable) | Nothing changes | `move`: no hashes change | Moving items "changes nothing" |
| Body only | The definition; "only its tests rerun" | Callee `content_hash` changes; caller `check_key` kept; caller `closure_hash` changes (tests re-run) | Dependents re-pointed; their tests re-run | "Editing a body re-proves that body only" |
| Signature | Definition + transitive callers; `--why-rechecked` names the cause ("a structural, signature, callee, template or pinned change") | `def_sig_hash` changes → callers re-check | Non-type-preserving: temp branch with every dependent | Callers see only `ensures`, never a body |

Rattle's query keys show granularity:

```rattle
pub enum Key {
    Batch(ItemId), Generators, Imported,
    /// The engine keeps an old batch here while its items' text is the same, so moving them changes nothing.
    Text(ItemId),
    Mir(ItemId), Mentions(ItemId), Code(ItemId), Owners, MadeUp,
    // These are of one item, so that code depends on no more than it names.
    Layout(ItemId), Header(ItemId),
}
```

Module-level cutoff, which is what the file-based Batch A, B and C languages have at best (Rust and PureScript only planned it; P, Effekt, TLA+, Ur/Web, Links, Terra, CUE and Flix have no incremental unit below the program or run):

```bash
# Hylo (real, build systems page; Implemented): the interface hash is the rebuild key
hc --module-name Foo --emit object -o Foo.o \
   --emit-module-to build/Foo.hylomodule \
   --emit-module-interface-hash-to build/Foo.hash Sources/Foo
# "The dependant module `App` only needs to be recompiled if the interface hash of `Foo` is changed"
```

| Language | Unit | Cutoff key | State |
| --- | --- | --- | --- |
| Hylo | Module | Interface hash; bodies of public functions are outside it unless `@exposed` | Implemented ([Hylo tooling](../languages/hylo/tooling.md#compiler-and-build)) |
| Rust | Crate | Today none: every dependent recompiles; "relink, don't rebuild" recompiles dependents only when a crate's public API hash changes | 2026 goal, implementation awaiting review ([Rust tooling §5](../languages/rust/tooling.md#5-build-times-and-incremental-compilation)) |
| Koka | Module | `.kki` interface files with types and inlinable Core | Implemented; cutoff rule not described |
| Effekt | Whole program | None: monomorphization across modules means no separate compilation | — |
| Rocq | File | `.vo` dependency digests (detect inconsistency); `-vos` builds interfaces skipping opaque proofs so dependents can start, `-vok` checks the proofs later | Implemented; "do not give early cutoff by signature or a shared cache" ([Rocq tooling](../languages/rocq/tooling.md#building-rocq-compile-rocq-makefile-dune)) |
| F* | Module (`.checked`); in the IDE, file prefix | Source digest + cache version; the IDE re-checks everything after the edited line | Implemented; stale artifacts used to segfault the compiler; "no per-definition caching inside a file" ([F* tooling §2–3](../languages/fstar/tooling.md#2-checking-caching-and-building)) |
| Dafny | Symbol (IDE only) | Content-hashed parse/resolve caches + Boogie's result cache in the language server; none in the CLI | Implemented in the IDE; CI rebuilt by each large project ([Dafny tooling §5](../languages/dafny/tooling.md#5-verification-caching-and-ci)) |
| Agda, Idris 2, Racket, Haskell | Module | Interface-file staleness (`.agdai`, `.ttc`, `.zo`, `.hi`) | Implemented; Agda `-j` 2.9 "~3x" at "roughly double memory"; Idris issue #3927 (missed private changes) |
| P, TLA+/Quint | Whole program / none | — | P recompiles all copied files; specs have no build |
| PureScript | Module | SHA-512 of input files; a module is reused only if no dependency was rebuilt after it | Implemented without cutoff; 0.14 called re-exports in externs "the first step towards smarter incremental rebuilds" (#3724), never followed up ([PureScript tooling §1.1](../languages/purescript/tooling.md#11-incremental-builds)) |
| Elixir | File | Edge kind: a **runtime** dependency's change marks the dependent stale without recompiling; an **export** dependency recompiles only when the API changes; a **compile-time** dependency always recompiles, transitively | Implemented; macros create compile-time edges, so DSLs cascade; Phoenix verifies routes in `@after_verify` to keep them runtime edges ([Elixir metaprogramming §12](../languages/elixir/metaprogramming.md#12-compile-time-tracers-and-dependency-tracking)) |
| Julia | Package (precompile cache with native code) | Cached code records the world-age range it is valid in; loading a package whose new methods change a cached dispatch **invalidates** that code, which recompiles on first use | Implemented; `@time_imports` shows "100% recompilation" lines ([Julia runtime §4](../languages/julia/runtime.md#4-invalidation-and-world-age-in-the-compiler)) |
| Ur/Web, Flix | Whole program | None (Ur/Web caches type inference per file in a daemon; Flix's REPL recompiles incrementally in memory) | Ur/Web: "our Visit application takes about 30 seconds to compile for production use" |
| Nix | Derivation (build step) | Input hash: any changed input renames every output downstream; masking stops this at fixed-output (fetched) inputs; evaluation itself is cached only per locked flake | Implemented; no per-definition re-evaluation ([Nix tooling §1](../languages/nix/tooling.md#1-where-code-lives)) |

Changed with Batch C: Julia's invalidation is the one case in the set where the *cache itself* can be made wrong by unrelated code: with open multiple dispatch, loading package B can change what a call compiled into package A means. The Julia page's reading is that a content-addressed codebase with closed definitions avoids that class of invalidation by construction (analysis on that page). Elixir's three edge kinds are the finest file-level graph in the set, and they show why macros are expensive for incremental builds: every macro use is a compile-time edge.

Rust is the best-measured warning about what coarse units cost. From its 2025 compiler survey (3,700+ responses): "55% of respondents have to wait more than ten seconds for a rebuild", incremental rebuilds are "by far the most common complaint", "expansion of derive proc macros is not currently cached", and about 45% of those who stopped using Rust cited compile times. Large projects split into tens to hundreds of crates purely for build speed ([Rust tooling §5–6](../languages/rust/tooling.md#5-build-times-and-incremental-compilation)). The Rust page's own reading: the cost comes from deliberate choices (monomorphization, LLVM, macros as compiled plugins, crate-level rebuild granularity), "not from a slow implementation".

Proof-level cutoff:

```
Rattle/AnTT  definitions abstract unless `unfolding`; cache key = SHA-256(group, source, options),
             validated by interface hashes of what it mentions + body hashes of what it unfolded
Bend         tools/bend-cache: per-def proof cache keyed by hashes of what each check read
Lean         `theorem` irreducible + parallel; reducibility levels abbrev < def < @[irreducible]
SPARK        cache of conclusive prover results keyed by VC and limits (memcached or file);
             "Only conclusive results are cached"; raising --timeout/--memlimit invalidates them;
             --limit-subp / --limit-line re-prove one subprogram or line
ATS (bats)   patsopt output keyed by toolchain content + every file reached by staload;
             caches "only passing runs … so a hit never lets through what a cold build rejects"
F*           `.checked` per module stores the SMT encoding; hints (recorded unsat cores) were the
             replay mechanism until removed in 2026 for "repository churn"; now per-goal queries + context pruning
Dafny        IDE caches per symbol in memory; CLI re-verifies everything; `.doo` records the verifier version
             and options a library was verified with and refuses other versions
Rocq         `-vos` checks interfaces without opaque (`Qed`) proofs; `-vok` checks those proofs later, in parallel
design §9.3  callers' proofs depend only on the callee's signature hash
```

The Dafny page states the consequence of having no persistent cache directly: "Every project at scale rebuilt one; a content-addressed proof cache (design §9.3) is the obvious alternative" ([Dafny tooling](../languages/dafny/tooling.md#what-to-leave-options)). IronFleet farmed each file's verification to cloud VMs (6 h serial, 6–8 min in practice); the AWS authorization team centralised cloud verification and gated merges on brittleness reports. Rocq's `-vos`/`-vok` split is the file-based form of design §9.3's rule: dependents need only what is not opaque.

SPARK keeps three reuse mechanisms side by side, and its User's Guide states the trade-off of each **(real, UG "Sharing Proof Results")**:

| Mechanism | What is stored | Trade-off stated |
| --- | --- | --- |
| Session files (`why3session.xml`) | Per-VC prover results and attempts | "more precise, resulting in faster proof replay, but … noisy in version control" |
| Proof manifests (`.toml`, SPARK 27) | Per-subprogram prover settings that reproduce a successful run | "more readable, compact, and less likely to produce version control noise, but are less precise" |
| Cache (`--memcached-server=file:<dir>` or `host:port`) | Conclusive results keyed by VC and limits | Shared between runs and machines |

```toml
# SPARK proof manifest rule (real, UG "Manifest File Format"); most specific rule wins, never merged
[[rule]]
path = "Hashtbl.M.Model"
kind = "function"
profile = "(_ : Hashtbl.Cell_Arr) return Hashtbl.M.FS.Set"
provers = ["z3", "alt-ergo"]
steps = 500
timeout = 10
```

Budgets are given in **steps**, which are machine-independent, so a manifest reproduces a run on another machine; timeouts are not ([SPARK tooling §3–4](../languages/spark/tooling.md#3-gnatprove-modes-levels-scopes)). The SPARK page asks whether proof budgets should be part of a definition's hashed identity, as manifests make them part of a subprogram's replay recipe.

Compile-time code and caching:

```csharp
// C#: an incremental generator re-runs a step only when its input changed by value
var pairs = files.Select((t, ct) => (name: …, content: t.GetText(ct)!.ToString()));
ctx.RegisterSourceOutput(pairs, (spc, p) => spc.AddSource(…));
```

```
Zig        build.zig (IO allowed) → cached configure output → pure comptime
           --cache-poison=pure|poisoned|disallowed   detects untracked side effects
Blood      derive output stored as rows keyed by target and trait hashes; derives expand to a fixed point,
           at most 8 rounds; derivers compiled to IR and run under a step budget (Verified strings;
           the cache key including the deriver's hash is Inferred, medium)
Python     Dynamo: graph cached behind guards ("an assumption … made in order to specialize a frame")
```

| Option | Source | Unit of reuse |
| --- | --- | --- |
| Query engine (Salsa red-green) over files | Rattle | Item |
| Store keyed by definition hash | Unison, Ship, Blood | Definition |
| Signature hash as cutoff barrier | Ship `def_sig_hash`, Blood (demo + `--why-rechecked`), design §9.3 | Callers |
| Opacity by default to protect caches | AnTT | Proof group |
| Trace of what was read (not imports) | Bend `bend-cache`, AnTT trace | Check |
| Value-equality on generator inputs | C# incremental generators | Pipeline step |
| Two-stage build: impure configure, pure compile | Zig | Build step |
| Interface hash as rebuild key | Hylo (implemented), Rust "relink, don't rebuild" (goal) | Module / crate |
| Cache of conclusive results only, invalidated by raised limits; replay recipes with machine-independent step budgets | SPARK | Verification condition; subprogram |
| Cache of passing runs only, keyed by toolchain + reached files | ATS bats (third party) | File closure |
| Interfaces first, opaque proofs checked later and in parallel | Rocq `-vos`/`-vok` | File |
| Checked module artefact that carries its SMT encoding, keyed by source digest + cache version | F* `.checked` | Module |
| Verified-library archive stamped with the verifier version and options | Dafny `.doo` | Library |
| Per-symbol result cache in the language server only | Dafny | Symbol (editor session) |
| Dependency edges classified as compile / export / runtime, with a command that explains a recompile | Elixir Mix, `mix xref explain` | File |
| Compiled-code validity ranges (world age), invalidated by new methods | Julia package images | Method instance |
| A daemon that caches type inference while whole-program builds stay slow; a `-tc` stop-after-typing mode | Ur/Web | File (inference) |
| Recipe hash as the build key; content hash for fetched inputs so their provenance does not ripple ("masking") | Nix derivations | Build step |

### 2.4 Build systems and configuration

```zig
// Zig: the build is a program that builds a step graph
pub fn build(b: *std.Build) void {
    const exe = b.addExecutable(.{ .name = "app", .root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"), .target = target, .optimize = optimize }) });
    b.installArtifact(exe);
    const tests = b.addTest(.{ .root_module = exe.root_module });
    b.step("test", "Run tests").dependOn(&b.addRunArtifact(tests).step);
}
```

```toml
# Lean: lakefile.toml
name = "greeting"
[[lean_exe]]
name = "greeting"
root = "Main"
[[require]]
name = "mathlib"
scope = "leanprover-community"
```

```
# Rattle: BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_library")
rattle_library(name = "sift", deps = ["@rattle//library/std"])
```

```scala
// Scala: build config in the source file
//> using scala 3.7
//> using dep dev.zio::zio-schema::1.7.5
//> using test.dep org.scalameta::munit::1.0.2
```

```jsonc
// TS (this repo)
"typecheck": "pnpm ensure:built && tsrs -b && …",
"prepare:patch": "effect-tsgo patch --oxlint --tsrs --no-typescript --skip-missing",
```

```swift
// Swift (sketch, after the macros vision's manifest): the manifest is Swift; macros are host-built targets
// swift-tools-version: 6.2
let package = Package(
  name: "Infra",
  targets: [
    .macro(name: "InfraMacros", dependencies: [.product(name: "SwiftSyntaxMacros", package: "swift-syntax")]),
    .target(name: "Infra", dependencies: ["InfraMacros"],
            swiftSettings: [.enableUpcomingFeature("ExistentialAny"), .defaultIsolation(MainActor.self)]),
  ]
)
```

```toml
# Move (real, Aptos Move Book): named addresses, filled in at publish ("_") or for dev
[addresses]
address_to_be_filled_in = "_"
specified_address = "0xB0B"
[dev-addresses]
address_to_be_filled_in = "0x101010101"
# Aptos adds under [package]: upgrade_policy = "compatible" | "immutable"
```

```
; OxCaml (real, get-oxcaml): the maturity a library may use is a dune flag
(library
 (name your_lib)
 (flags (:standard -extension-universe beta)))
```

```cue
// CUE (real, modules reference, abridged): the manifest's schema is CUE, and the manifest is checked against it
module!: #Module
language?: version?: #Semver
deps?: [#Module]: #Dep
#Dep: {
	v!: #Semver
	default?: bool
}
#Module: =~#"^[^@]+(@v(0|[1-9]\d*))$"#
```

| Option | Example | Property |
| --- | --- | --- |
| Build is code in the language | Zig `build.zig`, Ship `workspace.sexp` (policy) | One language; can generate source |
| Manifest written in the language and validated by a schema in the language | CUE `cue.mod/module.cue` (above) | No separate manifest format; the tool needs the language to read its config |
| Minimal version selection with no lock file | CUE ("the build list is not saved in a 'lock' file. MVS is deterministic"); Flix uses MVS *with* a digest lock | No lock churn; upgrades are explicit; one version per package |
| Environment = project file + manifest pinning each source tree by hash; per-Julia-version manifests; package extensions loaded only with trigger packages; workspaces sharing one manifest | Julia Pkg (`Project.toml`, `Manifest.toml`, `[weakdeps]`/`[extensions]`) | Reproducible environments; 1.14's SAT resolver reports "each conflict with the chain of compat entries behind it, the project file and line to edit" ([Julia tooling §2](../languages/julia/tooling.md#2-packages-environments-and-manifests)) |
| A standard entry point with pinned inputs and a lock graph, evaluated purely | Nix flakes (`flake.nix` + `flake.lock`) | "The schema is convention"; experimental for six years ([§2.17](#217-artifact-stores-closures-roots-and-rollback), [§2.11](#211-stability-editions-and-language-evolution)) |
| Semantics chosen by a settings file and flags | Links (`--enable-handlers`, `--track-control-flow-linearity`, `relational_lenses=true`) | "The semantics of a Links program therefore depends on a configuration file" (analysis on [Links tooling §2](../languages/links/tooling.md#2-configuration)) |
| The meta-language's module system as the package system | Terra (Lua `require`, `TERRA_PATH`) | No tooling to build; no versions or resolution |
| Converters between the language and other schema languages in the CLI, in both directions | CUE `cue import`, `cue get go`, `cue get crd`, `cue def --out jsonschema\|openapi`, `cue exp gengotypes` (an over-approximation: "`string \| int` will translate into the Go type `any`") | Lossy only toward weaker formats ([CUE metaprogramming §6](../languages/cue/metaprogramming.md#6-code-generation-to-and-from-other-schema-languages)) |
| Manifest written in the language, evaluated in a sandbox; build tools and macros as sandboxed plugins | Swift `Package.swift`; build-tool and command plugins "sandboxed like macros" (SE-0303/0332) | Typed, refactorable config; evaluating it needs the compiler ([Swift tooling §1](../languages/swift/tooling.md#1-build-and-packages-swiftpm)) |
| Declarative manifest plus unsandboxed build scripts | Rust `Cargo.toml` + `build.rs` (runs as a host executable with full file, network and process access) | Convenient; "no sandbox for either [build.rs or proc macros] in Cargo or rustc" ([Rust tooling §9](../languages/rust/tooling.md#9-supply-chain)) |
| Additive, unified feature flags | Cargo features (unified across every dependent); Swift package traits (SE-0450) | Mutually exclusive configurations cannot be expressed safely (Rust's stated cost) |
| Compiler as build tool | Koka (`koka` follows imports, compiles, links, `-j`); Effekt (whole program); Hylo `hc` + `clang` link | One binary; no separate package layer |
| Manifest that binds deployment addresses and an upgrade policy | Move `Move.toml` (`[addresses]`, `[dev-addresses]`, `upgrade_policy`) | One source, several deployments; policy can only get stronger |
| Language maturity chosen per library in the build file | OxCaml `-extension-universe` in dune flags | CI can forbid Alpha per library ([§2.11](#211-stability-editions-and-language-evolution)) |
| Proof switches in the project file | SPARK `package Prove is … end Prove;` in a `.gpr` | Prover settings versioned with the build |
| Declarative manifest | Lake TOML, `build.zig.zon` | Pinned deps, toolchain manager (Elan) |
| External build system | Rattle (Bazel), TS (pnpm + tsrs) | Reuses existing infra; Rattle sets "no package manager" |
| In-file directives | scala-cli | Code and build in one file |
| Manifest as a value in the language, granting capabilities and FFI symbols per dependency | Blood `package.blood` (`deps: [Dep { name, caps, allow_ffi }]`, `ffi.symbols`); `blood build` takes a definition name, not a file | Authority checked per package as well as per function; transitive deps default to `caps: []`, no FFI |
| Compiler-pinned package **collections** instead of version solving | Idris 2 pack (`nightly-YYMMDD`, each tied to one compiler commit; 247 packages building, 0 failing); Haskell Stackage snapshots | "Avoids dependency hell by design"; several compilers coexist; Haskell runs three build tools and two curation models side by side, "a recurring cost" ([Idris 2 tooling §2](../languages/idris2/tooling.md#2-packages-pack), [Haskell tooling §1](../languages/haskell/tooling.md#stack-stackage-and-nix)) |
| Libraries as paths in a per-user file; no registry, lock file or fetching | Agda `.agda-lib` + `~/.config/agda/libraries` | "Zero infrastructure"; "Upgrading Agda generally means upgrading every library at once" ([Agda tooling §2–3](../languages/agda/tooling.md#2-libraries-and-package-management)) |
| Generated build rules for a general build tool | F* `--dep full` → GNU Make | Familiar and composes with C/OCaml; Everest: "at least one dedicated person maintaining the system for several years … overhauled completely at least 3 times" ([F* tooling §2](../languages/fstar/tooling.md#dependency-analysis-and-make)) |
| Project file with inheritance (`base = "…"`) and verifier options | Dafny `dfyconfig.toml` | Options versioned with the project; only listed files are verified, so CI must cover everything |
| Dependencies copied in, whole program compiled | P `.pproj` `<IncludeProject>` | No versions or separate compilation |
| Manifest printable as JSON for other tools | Idris 2 `--dump-ipkg-json` | Tools need not parse the manifest format |
| No build | Unison ("typechecked once per hash, forever") | Store replaces build |
| The infrastructure build is the program's own deploy stage | Wing (`wing compile -t <platform>` runs preflight, which synthesizes Terraform/CFN/sim output); deploy itself left to `terraform apply` | Loops and branches over infrastructure; preflight may do arbitrary Node I/O, so not reproducible |

Timings in the inputs (all as stated by their sources):

| Claim | Source |
| --- | --- |
| One-file edit rechecked in 32 ms | Blood (Claimed; not borne out or refuted by the 0.0.4 artifacts) |
| Small crate `.dev` check "takes seconds"; first logic+std check ~5 min / 12 cores | Rattle |
| Translated Mathlib (401,565 decls) checked in 6 min / 16 cores | AnTT |
| `defs_12800`: Bend 0.30 s vs Lean 36.2 s (synthetic) | Bend |
| `tsgo` ~10× `tsc` | TS |
| A simulator test file in 0.54 s; one `tf-aws` test with apply/destroy in 1m31 s (example output) | Wing |
| "55% of respondents have to wait more than ten seconds for a rebuild"; average satisfaction 6/10; ~33% of those relying on inline editor annotations call the wait "a big blocker" | Rust compiler performance survey 2025 |
| Cranelift 5–12% faster than LLVM on Zed incremental | Rust 2026 goal page |
| Goals, not measurements: 2–3 min from scratch for a medium project, under 8 s incremental, under 200 ms for common IDE operations | Hylo strategy page |
| Front-end rewrite "significantly better performance (over 10x speedup)" | Hylo infrastructure page |
| ATS3 interpreter tests "take long time (30 minutes?)"; weekly six-hour bootstrap tests | ATS3 READMEs |
| OxCaml Codespaces playground "takes 30+ minutes" to initialise | OxCaml ox9 notes |
| F* standard library (319 modules) "~1m35s wall at `-j16`"; Project Everest (~1.3M lines) "about 2 hours on a build server with 24 threads", parallel "around 40 minutes", CI "about 2.5 hours" | F* `simplified_effect_system.md`; Everest perspectives |
| IronFleet: 6 h serial, 6–8 min with per-file cloud verification; AWS authorization: 30 → under 10 min with centralised cloud verification | Dafny tooling page |
| Agda `-j` (2.9): "~3x" faster for large libraries at roughly double memory | Agda 2.9 notes |
| Cedar: all Lean proofs and models checked and compiled in 185 s (2024) | Cedar verification page |
| Ur/Web Visit app "takes about 30 seconds to compile for production use"; type inference "can take a significant amount of time" (hence the daemon) | Ur/Web ICFP'15 §6, manual |
| Julia 1.13 "takes roughly 30% less time to precompile packages than 1.12"; startup 69.1 ms → 56.7 ms; `Pkg.status()` first call ~125 ms → ~19 ms (1.14) | Julia 1.13 highlights, 1.14 release notes |
| Elixir 1.19 lazy module loading: "reports of more than two times faster compilation for large projects"; dependency partitions "up to 4x" | Elixir changelog (user reports) |
| Flix language server: loading the standard library "takes a few seconds" at startup | Flix tooling page |

### 2.5 Versioning, branching, merging

```
# Unison
helloProjects/main> branch myFeature
helloProjects/main> merge /topic                -- conflict only when both sides edited the same definition
tmp/merge-topic-into-main> update
tmp/merge-topic-into-main> merge.commit
helloProjects/main> reflog                      -- every change is a namespace hash
myProject/main> upgrade unison_base_7_20_0 unison_base_7_21_0
```

```bash
# Ship: topics instead of branches
ship merge --into=@live
# every merge: one Squash.Plan, replayed by VerifiedSquash.verify;
# mismatch "fails closed with :archive.invalid without mutating the target"
```

| Option | Source | Conflict unit |
| --- | --- | --- |
| git line merge | Files languages | Line |
| Per-definition merge, temp branch for conflicts, 3-way tool hook | Unison | Definition |
| Verified squash with identity reconciliation ("exact CAD IDs always win"), moves classified separately | Ship | Definition |
| git merge driver over definitions (`blood merge-driver`, `--style merge\|diff3\|zdiff3`); branches in the store, unsaved edits merged 3-way; signed bundles pushed and pulled between stores | Blood (Real usage; that this is the claimed "semantic merging" is Inferred, medium) | Definition |
| Coexisting dependency versions by hash | Unison (`lib`), Bend (hash imports) | — |
| Coexisting major versions by name | Rust (several major versions of one crate in one graph) | — |
| Type-changing edits open a temp branch + `todo` frontier; codebase never broken | Unison | Dependents |
| Upgrade in place under a compatibility policy checked by the deploy target | Aptos Move (`compatible`: no struct field changes, no public signature changes, enums grow only at the end, abilities only added) | Published package |
| Every upgrade a new package; old versions stay callable; state carries its own version | Sui Move (`UpgradeCap` → `UpgradeTicket` → `UpgradeReceipt`, both hot potatoes) | Published package |
| Any number of versions side by side in one store; a system switch is an atomic pointer swap to another closure; old generations kept until deleted | Nix (profiles, generations) | Store path |
| Exactly one version per package; two majors in one graph is an error naming each requirer | Flix (MVS) | Package |
| Two versions of a module loaded at once ("current" and "old"); processes move on a fully qualified call; `code_change/3` migrates state | Erlang/OTP under Elixir (Mix releases do not support hot upgrades) | Module, at run time ([§2.19](#219-live-systems-hot-reload-remote-shells-notebooks)) |

Move is the one input where the versioning question is also a deploy question, which is the shape Alchemy has. On Sui an upgrade cannot be left half-done, because the ticket and the receipt cannot be stored or dropped **(real, Sui Move Book, quoted on [Move storage](../languages/move/storage.md#sui-every-upgrade-is-a-new-package))**:

> "`authorize_upgrade` takes the `UpgradeCap` and returns an `UpgradeTicket`; the `Upgrade` transaction command consumes the ticket … and returns an `UpgradeReceipt`; finally, `commit_upgrade` applies the receipt back to the `UpgradeCap`. Both the ticket and the receipt are hot potatoes - they cannot be stored or dropped, so an authorized upgrade cannot be left half-finished."

The cost the page records: because old code stays callable, "nothing forces every function to perform [the version] check", and Certora relates that gap to the Nemo (2025-09-07) and Scallop incidents.

Changed with Batch C: Nix and the BEAM are the other inputs where versioning is a deploy question, and both state the same limit from the other side. A Nix rollback restores code, not data: "if an upgrade requires a database schema to be updated, then a subsequent rollback requires the schema change to be undone. This is clearly a difficult problem" (NixOS paper, quoted on [Nix store §9](../languages/nix/store.md#mutable-state)). Elixir's Mix documentation declines hot upgrades because a process "may have both old and new messages temporarily mixed", and recommends blue/green, canary or rolling deploys instead ([Elixir runtime §6](../languages/elixir/runtime.md#6-hot-code-loading)). Move remains the only input whose deploy target checks the data half of an upgrade (stored struct layouts cannot change); OTP's `code_change/3` is a migration hook, but nothing checks it.

### 2.6 Review and gates

```ship
// Ship workspace.sexp: docs topics may only change docs
Std.Workspace.gate(
  topic = Std.Workspace.Topic.Under(Std.Workspace.TopicName("docs")),
  gates = [ Std.Workspace.Gate.Reject(
    Std.Workspace.QueryRef.Inline(Std.NonEmptyString("(!only (doc _*))"))) ]
);
```

```bash
ship query apps/tasks '(!only (doc _*))' -t @docs/guide --diff=@live   # preview a gate
```

```python
# Bend: the gate is a command
bend PROOF.bend             # ALL PROOFS CHECK | SOME PROOFS FAIL
bend PROOF.bend --verdict   # + Lean kernel recheck
```

```json
// Lean: lake comparator challenge
{ "challenge_module": "Challenge", "solution_module": "Solution",
  "theorem_names": ["add_assoc"],
  "permitted_axioms": ["propext", "Quot.sound", "Classical.choice"] }
```

```js
// Wing (real): a platform's validate hook fails compilation over the synthesized Terraform JSON
exports.Platform = class MyPlatform {
  validate(config) {
    for (const bucketEntry of Object.keys(config.resource.aws_s3_bucket)) {
      const bucket = config.resource.aws_s3_bucket[bucketEntry];
      if (!bucket.versioning.enabled) {
        throw new Error(`Bucket ${bucketEntry} does not have versioning enabled`);
      }
    }
  }
}
```

```
# design.md §13.3 (floated)
gate @live reject (!removed (resource _ :stateful))
gate @live reject (!widened (iam _))
gate @live reject (!changed (law _) _)
```

```rust
// Rust (real, rustdoc): examples are tests, and a negative example must fail to compile
/// ```
/// assert_eq!(mycrate::add_one(1), 2);
/// ```
///
/// ```compile_fail
/// mycrate::add_one("1"); // must not compile
/// ```
pub fn add_one(x: i32) -> i32 { x + 1 }
```

```text
# SPARK (real, UG): a justification carries a category and a reason into the report;
# one that justifies nothing warns, and fails the run under --warnings=error
pragma Annotate (GNATprove, False_Positive, "divide by zero", "reviewed by John Smith");
```

```text
# SPARK (real, UG "The Analysis Results Summary File", abridged): the report says which technique closed each check
SPARK Analysis results        Total          Flow                         Provers   Justified   Unproved
Data Dependencies               281           281                               .           .          .
Run-time Checks                 474             .      458 (CVC5 95%, Trivial 5%)          16          .
Functional Contracts            304             .     302 (CVC5 82%, Trivial 18%)           2          .
Total                          2025    1201 (59%)                       805 (40%)     19 (1%)          .
```

Cedar's analysis CLI is the one input whose gate output is already a permission diff, the shape design §13.3's floated `!widened (iam _)` gate needs. After a refactoring that split one policy badly, it reports per request type **(real, Cedar Analysis announcement, 2025)**:

```
Principal Type  Action UID  Resource Type  Status
User            view        Photo          Less Permissive
User            comment     Photo          Less Permissive
```

`analyze compare` classifies two policy sets per request type as equivalent, less permissive, more permissive or incomparable, by a sound and complete SMT encoding; `analyze policies` reports vacuous, shadowed and overridden policies ([Cedar tooling §2](../languages/cedar/tooling.md#2-cedar-analysis-cli-cedar-lean-cli)). The Cedar page's own option: "'Compare' as a deploy gate output … A plan shows the permission diff, not just the text diff."

Changed with Batch C: Flix's `eff-check` is the other gate in the set whose input is a permission record, here derived from types rather than written as policy. It compares hashed type-and-effect signatures of every dependency function against a committed `effects.lock` and fails with the widened signature named (`def buyGift(): Unit \ IO`); it reports *that* a permission changed, not Cedar's less/more/incomparable classification ([§2.18](#218-effect-signatures-as-a-supply-chain-gate)). CUE's subsumption (`Value.Subsume`, a Go API with no CLI command) answers the same compatibility question for schemas: "a new version may not forbid what was allowed in the older version" ([CUE verification §2](../languages/cue/verification.md#2-subsumption-is-it-at-least-as-strict)).

```sh
# Dafny (sketch, assembled from User Guide §13.6.1): a CI gate on new assumptions
dafny audit --report-file audit.md A.dfy          # axioms, assumes, externs, decreases *
dafny audit --compare-report …                    # fail when the report grows
```

| Gate kind | Source | Input |
| --- | --- | --- |
| Permission diff per request type (equivalent / less / more / incomparable) with counterexamples; vacuous/shadowed/overridden findings as lints | Cedar Analysis (`cedar-lean-cli analyze compare`, `analyze policies`; `cedar symcc`) | Two policy sets + schema |
| Release blocked unless the formal model, its proofs and the differential tests are up to date; a feature stabilizes only with model + DRT changes | Cedar ("A new version of Cedar isn't released unless its model, proofs, and differential tests are up to date") | Lean model, DRT targets |
| Reverse-dependency CI: ~80 external developments built on every prover PR; breakage ships with an **overlay** (patch to that project), owners merge within 7 days or go to "allow failure" | Rocq `Makefile.ci`, coqbot (also runs a bug minimizer) | Public proof libraries |
| Audit report of every hole (`assume`, `{:axiom}`, `{:verify false}`, externs, `decreases *`) compared against a checked-in one | Dafny `dafny audit --compare-report` | Source |
| `assume`/`admit` as hard errors; expected failures with error codes | F* `--report_assumes error`, `[@@expect_failure [19]]` | Source |
| Safe-mode per module, infective across imports | Agda `--safe` (no postulates, no holes, no unsafe flags) | Library flags |
| Negative tests in source: a block that must not type-check | Idris 2 `failing` blocks ("Failing block did not fail") | Source |
| Compatibility checked by the deploy target at publish; a failing check aborts the transaction | Move (bytecode verifier, linker, upgrade compatibility) | Published bytecode vs on-chain predecessor |
| SemVer lints by comparing public API data; planned: decide breakage by compiling generated "witness" programs with `cargo check` | Rust `cargo-semver-checks` (245 lints; "accidental SemVer violations … in 3% of releases"; intended default in `cargo publish`) | rustdoc JSON (unstable format) |
| Whole-ecosystem regression run before a release | Rust Crater (build + test a large set of public crates under two compilers, Docker, no network); Effekt community build (22 projects in Nix, every PR); Racket package build server (every catalog package against the release); Idris pack-db status page; CUE Unity; PureScript daily package sets (a version enters only if the set still builds) | Public downstream code |
| Doctests and `compile_fail` blocks (with an asserted error code) | Rust rustdoc | Doc comments |
| Checker verdicts as golden fixtures: `reject/` must fail with the exact error | ATS bats `fixtures`; OxCaml `[%%expect]` compiler-output tests; Hylo tour `expect="error"`; Effekt negative tests; Idris 2 golden runner (990 `expected` files); P golden tests of generated code | Compiler output |
| Language maturity cap per library | OxCaml `-extension-universe` | Build flags |
| Assurance level held per unit by CI (bronze `--mode=flow`, silver/gold `--mode=all`); stale justifications fail | SPARK ([levels](../languages/spark/levels.md#how-the-ladder-is-operated)) | Proof report |
| Per-check report with technique and prover attribution, cache provenance (`--report=provers`), SARIF | SPARK `gnatprove.out` | Proof results |
| Dependency audits recorded against named criteria (`safe-to-run`, `safe-to-deploy`) and shared between organizations | Rust `cargo-vet`; `cargo-deny`, `cargo-audit` | Lockfile |
| Structural diff queries, additive `Reject/Warn/Allow`, O(#changed defs) | Ship | Definition-level diff |
| `#todo` stubs block merge to `@live` | Ship | Contract-first stubs |
| Proof gate: open law or `@unsafe`/foreign dependency fails, named | Bend | LAWS/PROOF |
| Axiom listing | Lean `#print axioms`, Rattle verdicts print every axiom | Verdict |
| Independent kernel replay | Lean `lake comparator`, Bend `--verdict`, AnTT `antt-core --show` | Exported terms |
| Reviewer reads only contracts/specs | Rattle directory split | Files |
| Definition-level PR diffs | Unison Share | Diff |
| Lint as second effect system | TS (oxlint, 298 disable mentions in `packages/`) | Source |
| Policy hooks over the synthesized deploy output (`validate`, `postSynth`) | Wing platforms | Untyped Terraform/CFN JSON |
| Synthesized-output snapshot asserted in CI after a passing cloud run | Wing `wing test -s assert` | `<test>.tf-aws.snap.md` |
| Publish gate requiring consecutive passes; lint ratchet | Blood `test --publish-gate`, `lint --ratchet` | Test runs, lint counts |
| Capability grants checked per package; `.Unsafe` never grantable | Blood `package.blood` (`caps`, `allow_ffi`, `ffi.symbols`) | Manifest |
| Per-dependency security context (`paranoid` / `plain` / `unrestricted`) plus a lock of hashed effect signatures; `eff-check` exits 1 on a change | Flix ([§2.18](#218-effect-signatures-as-a-supply-chain-gate)) | Dependency signatures |
| A refusal to build a dependency whose files changed since locking | Flix `packages.lock` ("refuses to compile a dependency that is no longer the same"), Nix `narHash` in `flake.lock` | Lock file |
| Assertion on what a build output may reference (`allowedReferences = []`) | Nix derivations | Reference scan of the output |
| Distribution updates wait for required jobs (package builds, NixOS VM tests) | Nix Hydra channels | Whole package set |
| Every registry package tested against other compiler versions after publishing; the result is recorded metadata | PureScript registry (compiler matrix) | Published package |
| Static checks shipped as warnings inside a compatibility promise; CI opts in with `--warnings-as-errors` | Elixir type system | Build flags |
| Compatibility as subsumption: a new schema must accept everything the old one did | CUE `Value.Subsume` (Go API; false negatives allowed) | Two schema versions |

### 2.7 Testing workflows

```unison
test> square.tests.ex1 = check (square 4 == 16)
```
```
tour/main> test
  Cached test results (`help testcache` to learn more)
  ◉ square.tests.ex1      : Passed
```

```ship
let observe_test = test("Responsive #observe and #observe.display",
  let rel = Release { … },
  #observe rel,
  #observe.display(summarize(rel)),
  #expect rel.verified);
```
```bash
ship test apps/demo@live --mode both    # interpreter and native
```

```text
# Blood (Real): tests are top-level blocks; provided layers make them hermetic; seeds, search, replay
test "SegStore seeded concurrent WAL/pack/crash schedule linearizes on every seed" (seed: u64) { … }
provide { std.r#test.FixedClock, std.r#test.NoSleep } { … }
blood test [TARGET...] [-k TEXT] [--seeds START:COUNT | --search N|Ns | --replay TOKEN] [--engine vm|native|release|guarded]
```

```wing
// Wing (real): a test is an inflight block, run against a fresh copy of the app
bring cloud;
let b = new cloud.Bucket();

test "put" {
  assert(b.list().length == 0);
  b.put("hello.txt", "world");
  assert(b.list().length == 1);
}
```
```sh
$ wing test test_bucket.test.w            # simulator (default); permissions enforced
$ wing test example.w -t tf-aws           # terraform init/apply, run, destroy
```

````markdown
<!-- Unison transcript: executable doc / bug report / test -->
```ucm
scratch/main> add myTerm
```
```ucm :error
scratch/main> add failureExpected
```
````

```move
// Move (real, Aptos Move Book, "Unit Tests"): a test names the failure it expects, down to the abort code and module
#[test]
#[expected_failure(abort_code = 0, location = Self)]
public fun test_will_error_and_fail() { 1/0; }   // arithmetic error, not abort code 0: the test fails
```

```shell
# P (real, getstarted/usingP.md, advanced/debuggingerror.md): every checker run writes a replayable schedule
p check -tc tcSingleClient -s 1000                 # 1,000 schedules
p check --replay <bug>.schedule -tc <test> -v      # replay the exact interleaving
```

```sh
# Quint (real, CLI manual): one spec, sampled, tested, then checked by another engine; seeds are printed
quint run spec.qnt --max-samples=10000 --max-steps=20 --seed=0x...
quint test spec.qnt --match Test
quint verify spec.qnt [--backend apalache|tlc|veil]
```

Cedar's development loop is the input closest to "verification-guided development with differential testing": an executable Lean model carries the proofs, the Rust production code is differentially tested against it, and property-based tests cover what the model omits ([Cedar verification §1, §5](../languages/cedar/verification.md#1-verification-guided-development)). Inputs are generated type-directed (schema → conforming entities → policies and requests), plus a second generator that keeps names valid but lets conditions be ill-typed; each of ~80 targets ran six hours a day in 2024, and minimised corpora become integration tests. The paper's count: 21 bugs from differential and property testing, four from proofs. DRT also missed one: a validator non-termination bug that only Lean's termination checker found, "the probability of generating inputs triggering this bug is extremely low".

```text
            ┌───────────────┐   proofs (Lean kernel)
            │  Lean model   │◀──────────────────────── properties
            └──────┬────────┘
   random input    │ same output?            ┌──────────────┐
   (schema → ──────┼────────────────────────▶│  Rust prod   │◀── PBT (round trips, parser)
    entities →     │                          └──────────────┘
    policies)      ▼
              bug or evidence
```
(real, Cedar verification page diagram)

```swift
// Swift (sketch): swift-testing macros capture sub-expression values; parameterized tests run in parallel
@Test("Policies are least privilege", arguments: [Role.reader, .writer])
func leastPrivilege(role: Role) throws {
  let policy = try #require(Policy.infer(for: role))
  #expect(policy.actions.count <= role.maxActions)   // on failure prints both sides' values
}
```

| Option | Source | Caching rule |
| --- | --- | --- |
| Expected failure named precisely (abort code, location, error class) | Move `#[expected_failure(...)]` | — |
| Test-only code excluded from publishable builds by construction ("Enabling any mode (including test) mean the build is not publishable") | Sui Move modes | — |
| Multi-transaction scenarios with different senders | Sui `test_scenario` | — |
| Assertion macros that capture operand values; parameterized tests; traits (tags, time limits, conditions) | Swift swift-testing | — |
| Counterexample from a failed proof turned into a unit test | SPARK (GNAT Studio, GNATtest) | — |
| Expect tests of compiler output as the compiler's test format; run-time allocation counting as the dynamic complement of `[@zero_alloc]` | OxCaml (`ocamltest`, `ppx_expect`, `require_no_allocation`) | — |
| Any `test…`/`example…` function runnable from an editor code lens, no framework | Koka | — |
| An interpreter of the final AST to separate front-end from back-end bugs; "over a thousand tests" | Vale `TestVM` | — |
| Golden `.check` outputs compared across backends | Effekt, Koka (`.kk.out`) | — |
| Tests as definitions cached by hash; IO tests never cached | Unison | Pure only |
| Tests as CAD definitions; `closure_hash` decides re-run; docs link by `ship:` URI | Ship | Closure |
| Test verdicts cached and invalidated per definition; "any test only ever runs once" | Blood (Real diagnostics; the slogan Claimed) | Definition |
| One choice tape (`std.Tape`) for property tests (`@derive(std.Draw)` generators, shrinking, replay tokens), seeded schedules and model checking | Blood (`--search`, `--seeds`, `pkg/verify`) | — |
| Concurrency tested by a seeded deterministic scheduler in a VM (`DeterministicTasks`, `--engine vm`) | Blood | — |
| Crash-cut sweeps: replay a power loss before and after every mutating step on a simulated disk | Blood `std.sim.sim_fs_cut_sweep` | — |
| Model checking as a library, five verdicts (`Proved`/`Bounded`/`Sampled`/`Violated`/`Unknown`) | Blood `pkg/verify` | — |
| Sandboxed test runtime (`validateSandboxed` over tracked builtins) | Unison | — |
| Interpreter vs native parity (`--mode both`, byte-identical `#observe`) | Ship | — |
| `#expect.type/.error/.expand/.allocates` | Ship | — |
| Pending test needs an existing task note | Ship | — |
| Transcripts (`.md` → `.output.md`), `transcript.fork` | Unison | — |
| Fault planting with controls that must "bite" | AnTT tools, Rattle "finish by planting bugs" | — |
| Deploy-real-resources runner | TS `alchemy-test` | — |
| Same test on a local simulator or a real cloud; a separate environment (`root/env0`, …) per test; `--retry` defaults to 3 on cloud | Wing | None (cloud snapshots instead) |
| Executable model in a prover + **differential random testing** of the production code against it, type-directed generators, minimised corpora kept as integration tests; release gated on it | Cedar (`cedar-drt`, ~80 targets) | — |
| JSON test cases with the expected decision, determining policies and error count | Cedar `cedar run-tests` | — |
| Checker runs as replayable artefacts: `.schedule` files, JSON traces, state graphs, coverage reports; seeds printed | P (`p check --replay`), Quint (`--seed`, ITF traces) | — |
| Model-based testing: spec traces with the action taken and nondeterministic picks replayed against the code by a typed driver | Quint `--mbt` + Quint Connect (`cargo test`) | — |
| The same spec monitors run over production logs | P PObserve (JUnit appender, CLI) | — |
| Verifier-generated tests: inputs reaching each block, `expect` checks of postconditions | Dafny `generate-tests` (experimental) | — |
| Literate specs, tutorials and manuals whose code and REPL sessions are checked in CI | Quint (`literate.md`), Rocq manual (`rocqtop` directives), Agda (six literate formats; the manual is literate), Racket Scribble (examples evaluated at doc build) | — |
| Property-based testing with integrated shrinking; doctests | Haskell QuickCheck, Hedgehog, `doctest` | — |
| Random tests for executable specifications before proving them | Rocq QuickChick | — |
| Test modules run concurrently, one isolated process each (`async: true`); shared resources checked out per test process; doctests from `iex>` examples | Elixir ExUnit | — |
| A test that asserts type stability (`@inferred`) and test helpers that detect ambiguities and boxed closures; `jldoctest` blocks in docs run as tests | Julia `Test`, Documenter | — |
| An executable language specification: code blocks in the spec carry claims (`// => error: …`) checked by `go test`; txtar tests with `@test(eq, …)` / `@test(err, code=…)` | CUE | — |
| An in-memory registry command for hermetic publish/resolve tests | CUE `cue mod registry` | — |
| Whole-system tests in virtual machines booted from the production configuration, as a release gate for a distribution | Nix (NixOS VM tests, required Hydra jobs; [Nix verification §2](../languages/nix/verification.md#2-nixos-vm-tests)) | "Each test is a derivation", so "a passing test is cached by the hash of every input, and changing any package in a test's closure re-runs it" |

### 2.8 Editor / LSP

| Source | What the editor shows / does |
| --- | --- |
| TS + effect | `@effect/tsgo`: `yield*` quick info, Layer graphs, `Context.Service` completions, "Layer Magic"; debugger panels for fiber `Context`, spans, running fibers, pause on defect |
| Lean | IR interpreter runs code in editor; info trees → types and goals |
| Unison | `view` pretty-prints from AST with precise `use`s; `find` by type; `dependents` exact |
| Ship | Surface and Tree views of one definition, "Uses / Used by" edges; `ship-lsp`, `ship-studio`, `ship-tui` |
| Scala | TASTy is the common input for compiler, macros, IDE, offline tools; spec-string names get rename/go-to-definition |
| Zig | Build Server Protocol exposes configuration |
| Vine | `vine lsp`, `vine fmt`, VS Code, Helix via tree-sitter |
| Blood | No language server or formatter (Verified absence); the CLI instead: `show` (source, `--sig`, `--callers`, `--expanded` derives), `map` (`--hotspots`, `--smells`), `find` structural search and replace, `edit` reprints definitions, `check --fix` applies the fixes diagnostics name |
| Wing | `wing lsp` runs the compiler's own `wingc.wasm` (completions, hover with phases in signatures, rename, code actions); Wing Console (`wing it`): construct tree, a map of resources and their lift connections, per-resource panels, logs, traces, tests, hot reload |
| Rust | rust-analyzer: its own salsa front end plus `cargo check`/Clippy for full diagnostics; inlay type hints; expands proc macros. Survey: "More than 35% users" call the IDE and Cargo blocking each other on the build-directory lock a big problem. Verus ships a fork (verus-analyzer) and says to disable rust-analyzer |
| Swift | SourceKit-LSP (compiler as a service + swift-syntax), build server protocol, inline macro expansion |
| Hylo | `hylo-language-server` on the new front end, four editors; browser playground runs the whole compiler as ~15 MB Wasm and shows diagnostics, Hylo IR, LLVM IR and assembly |
| Vale | Community highlighting plugins only; the planned query-based front end for an LSP was not started |
| Koka | Server inside the compiler binary; `ctrl+alt` inlay hints show inferred types, fully qualified names and **resolved implicit arguments** (what overload resolution chose); code actions generate `show`/`(==)`/`cmp`/`map`; the editor installs the compiler |
| OxCaml | Patched merlin/ocaml-lsp-server show types and **modes**; merlin vendored in the compiler repo so editor support moves with each compiler change; mode-polymorphic signatures print only behind a flag |
| ATS | None official; the book's author colours statics, dynamics and proofs differently in his documents, "a sign of how hard the syntax is to read" |
| Move | Aptos "Move on Aptos" extension: diagnostics, rename, inlay hints, `movefmt`, run tests, "Check modules and functions with Move Prover"; Mysten `move-analyzer`; the community IntelliJ plugin "does not support Move 2024 edition" |
| SPARK | GNAT Studio: prove file/subprogram/line/region, show generated `Global` contracts, counterexample paths inline, generate a test from a counterexample; VS Code opens the SARIF report; proof runs as a separate process, not in the language server |
| Effekt | Inlay hints for omitted return types and for **capture sets** (otherwise invisible); hover shows holes; holes panel lists each hole's expected type, inner type and every binding in scope; code actions infer return type and effects |
| Idris 2 | Editors are clients of the IDE protocol ([§2.14](#214-interactive-checker-protocols)); hole contexts show **quantities** (what is erased, what has been consumed); `idris2-lsp` (community, pinned to one compiler commit) maps the commands to code actions; no formatter; REPL without readline |
| Agda | Emacs mode built into the binary; goal and context per hole, TeX-like Unicode input; 2.9 highlighting and go-to-definition inside the goal buffer; VS Code through the Agda Language Server, which supports "at most 3 versions of Agda at a single time" |
| Rocq | Step-through model everywhere: after each tactic the editor shows the goal; front ends split between an XML protocol (RocqIDE) and LSP (VsRocq, rocq-lsp); jsRocq runs the prover in the browser for tutorials |
| F* | Prefix-incremental checking: lax checking on every edit, full checking on request; gutter markers for checked / lax-only / in-progress prefixes; "SMT proofs show no intermediate proof state", so users assert intermediate facts; Pulse prints the separation-logic context (`show_proof_state`) |
| Dafny | Verification as you type; gutter icons per symbol (verified / failing / stale / in progress); per-assertion-batch **resource units** on hover; counterexamples; code actions that insert failing assertions into a `by` block or a `calc`/`forall` skeleton; ghost-code highlighting; IronFleet: feedback "typically … in 1–10 seconds" |
| Cedar | Errors with source spans and suggestions; `--error-format` human, plain (screen readers) or JSON |
| TLA+ / Quint | TLA+ VS Code extension with a TLA+ debugger; Quint LSP with **types and effects (modes) on hover**; ITF trace viewer; REPL that steps actions by hand and prints state diffs |
| P | Peasy: highlighting, trace visualisation, state-machine visualisation; no language server ("symbolic renaming, jump to reference/definition" requested in issue #942) |
| Haskell | HLS runs GHC's checker through `ghcide` and plugins (refactorings, hole fits, case split for 9.14, Liquid Haskell diagnostics); links against GHC internals, so each GHC release waits on an HLS release; Template Haskell is the main source of slow responses |
| Racket | DrRacket **Check Syntax** draws an arrow from each use to its binding *through macro expansion*, for any `#lang` that preserves `'origin`/`'disappeared-use` properties; macro stepper; each language supplies its own colorer, indenter and buttons via `get-info` ([§2.15](#215-search-by-type-and-tools-that-follow-bindings), [§2.16](#216-languages-as-libraries-lang)) |
| Ur/Web | Emacs mode and Flycheck; a basic LSP that needs a hand-written `.urs` interface for every module; `-dumpTypes`, `-explainEmbed` (why a server value cannot go to the client), `-endpoints` (JSON list of HTTP endpoints) as command-line introspection |
| Links | Emacs and Vim modes; REPL prints every result with its type; `@withtype` finds functions by type; no LSP |
| PureScript | `purs ide server` in the compiler; completion with auto-import, typed holes (`?name`), case split, quick fixes for imports and signatures; `purs-tidy` built on a public CST library (`language-cst-parser`) |
| Elixir | Expert (official, alpha) after three community servers; the compiler lock and listener protocol (1.18) lets the editor reuse the user's build instead of compiling twice; docs stored in `.beam` drive hover, IEx `h` and doctests |
| Julia | JETLS: diagnostics from the compiler's own inference (shares JET's limits), default in Zed; older LanguageServer.jl is symbol-level; REPL introspection at every stage (`@code_typed`, `@code_llvm`), Cthulhu for descending typed IR |
| Terra | None; generated code inspected from Lua (`printpretty`, `disas`, `printstats`), Terra-aware stack traces; the stability policy excludes this output |
| Nix | Without types, editor help is "limited to syntax, scope, and whatever a server can evaluate"; option declarations of the module system feed completion in nixd and the generated options manual; `nix repl`, `--debugger`, flamegraph eval profiler |
| CUE | `cue lsp`: hover shows a field's value "with all conjuncts unified", goto-definition across `&` and `\|`, rename that tells fields from aliases; runs as a shared daemon |
| Flix | The compiler JAR is the server ("always a 1:1 correspondence between the Flix language and what is reported in the editor"); hover shows type and effect; inlay hints for missing effects; type-directed hole completion (`s?` suggests `String.length`) |

### 2.9 AI-agent workflows and skills

```md
<!-- Rattle skills/rattle/SKILL.md -->
3. The output names each open goal, the facts that it may use, and the text to paste. Never guess a name: copy it.
6. You are done when `bazel build` exits with 0.
Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`,
`unproved` or `axioms`, unless you were asked to.
```

```scala
// Effekt (real, Intelligence.scala; doc comments condensed to line comments): every hole, including a natural-language `<" … ">` hole,
// is published to the editor with its typed context
case class HoleInfo(
   id: String,
   span: Span,
   innerType: Option[String],    // type of the hole's contents, if a single expression
   expectedType: Option[String], // the expected type of the hole
   scope: ScopeInfo,             // the scope, including all bindings
   body: List[HoleItem]          // natural language and code
)
```

The Effekt page notes the releases do not say what natural-language holes are for; their shape (prose plus the typed context of the gap) is what a code-completing agent needs (analysis on that page).

Rust was the only Batch A input with published studies of agents working from compiler feedback ([Rust tooling §11](../languages/rust/tooling.md#11-ai-and-agent-workflows)); Batch B adds the provers' studies below:

| Study | Finding |
| --- | --- |
| RustAssistant (ICSE 2025) | Compile → LLM fix → recompile fixed real errors with "peak accuracy of roughly 74%" |
| SafeTrans (C-to-Rust) | Type and trait errors (`E0277`, `E0308`) most frequent; borrow errors 7th and 8th; guided repair fixed 74.2% of borrow violations, 58.7% of trait failures |
| Rust-SWE-bench (ICSE 2026) | Best agent resolved 28.6% of 500 repository-level issues |
| RepoLaunch | Agents "struggled most with Rust and least with Java"; attributed to training-data volume |
| Verus guide | Without verifier output "the model will rely on luck"; a "cheat checker" is needed because models add `assume` or weaken specs |

The Rust page's reading: agents do well when errors are local (borrows, missing clones) and worse when they are global (trait resolution, inference across generic layers, repository-scale changes); no study isolates the effect of compiler feedback itself. The provers say the same about cheating: the Move inference paper re-checks every agent claim with "a fresh checker process outside the agent's workspace", forbids weakening constructs (`pragma verify = false`, invented preconditions) and measures completeness with mutants the agent never sees ([Move tooling](../languages/move/tooling.md#ai-and-agent-workflow)). SPARK has a community "vericoding" track where a 30B model solved 25/26 translated specifications (forum post title only, not read in full).

Changed with Batch B: prover and specification languages now have the largest body of evidence on LLM-generated proofs and specs in the set. Numbers are as the language pages report them, mostly from abstracts; they are not comparable across rows (different tasks, models and success criteria).

| Language | Study or artefact | Result as reported |
| --- | --- | --- |
| Dafny | Vericoding benchmark (2025): code + proof from formal specs | Model union: **Dafny 82.2%, Verus 44.2%, Lean 26.8%** |
| Dafny | DafnyBench (2024) → DafnyPro (2026) → AxDafny (2026) | 67.8% (Claude 3 Opus) → 86% → 92.7%; AxDafny 56.4% vs 11.6% direct generation on competitive-programming problems |
| Dafny | DafnyComp (2025), compositional specs | Best model 7% at Pass@8 (search summary only) |
| F* | Neural synthesis dataset (ICSE 2025): 940K lines / 54K definitions | Best model ~35% of lemmas, 41% of dependently typed definitions |
| F* | Agent-written systems (2026): OCaml GC (~80,000 lines F*/Pulse → ~2,000 lines verified C), TLS 1.3 (~2 weeks, ~$3,000 in tokens, not production ready), 50+ CLRS algorithms | "At no stage did I provide any proof hints or write any code" (GC blog); "Auditing specifications is the main bottleneck" |
| Rocq | Rango (ICSE 2025) on CoqStoq | 32.0%; agentic provers (AutoRocq, Cobblestone, Quarry) 2025–26; Quarry reports a Verus-translated set that defeats CoqHammer, Proverbot9001 and Tactician entirely |
| TLA+ | TLA+-Bench (Dec 2026) | Best setting: "69% pass TLC, but only 41% also have the same behaviors as their gold specification" |
| TLA+ | TLAPS-Bench (Nov 2026) | Best agent proved 31 of 70 targets (44.3%) |
| Quint | Malachite case study | Spec change "about 2 days … plus ~1 week for code generation and testing" vs "a couple of months" estimated |

The Dafny page records why its authors think Dafny leads ("uniform mathematical types", training data) and two cautions: the programs are small, so the brittleness that dominated large Dafny projects does not show, and "Z3 accepted it and no banned construct appears" is the success criterion, so every benchmark had to write an auditor against `assume false`, `{:verify false}` and weakened `ensures` ([Dafny verification §13](../languages/dafny/verification.md#13-agents-writing-dafny-proofs)). The TLA+ page's reading of its studies: LLMs translate well (English → spec, spec diff → code) and are weak at a spec whose *behaviour* is right, which needs a reference such as a gold spec, conformance with the code, or human-chosen reachability witnesses ([TLA+ practice](../languages/tla/practice.md#llms-writing-specs)).

F* publishes the guide its agents follow, on its website **(real, https://fstar-lang.org/agent-guide.txt)**:

```
1. Review the intended specification and input preconditions.
2. Implement against that specification.
3. Run F* and use its actual diagnostics to repair failures.
4. Re-run verification after source changes, before extraction.
5. Extract, compile, and run the relevant backend tests.

Do not weaken the intended specification just to obtain a successful check.
Do not introduce admits, lax mode, or admitted SMT queries and describe the
result as verified. Report unresolved obligations and assumptions explicitly.
```

Its method for reviewing what agents write is **rubrics** (specifications as dependently typed interfaces, so checking an agent's work means reading one instance line), **templates** (verified code to copy from) and **audits**, including small proof-oriented tests that a specification is precise enough ([F* tooling §5](../languages/fstar/tooling.md#5-agents-as-users)). One rubric passes a comparison function only as an `erased` value with an instrumented twin, so parametricity forces every comparison to tick a counter and the complexity bound becomes part of the type. The cheat that types do not catch is named: "producing an implementation of insertion sort and claiming that it is quicksort … we offer nothing more than a plain old code review."

Quint states the division of labour in one line: "LLMs don't think, they translate. Quint's deterministic tools do the reasoning." P's PeasyAI makes the checker's JSON traces an agent interface (`peasy-ai-explore-trace`, `peasy-ai-query-trace`) beside generation and auto-fix tools **(real, `getstarted/peasyai.md`)**:

```bash
pip install https://github.com/p-org/P/releases/download/peasyai-v1.0.0/peasyai_mcp-1.0.0-py3-none-any.whl
peasyai-mcp init
claude mcp add peasyai -- peasyai-mcp
```

| Ucm MCP tool | Allows |
| --- | --- |
| `transcript-read-only` | find, view, docs, history, diffs, Share search |
| `transcript` | typecheck, update, merge, rename, branches, `lib.install` |
| `transcript-io` | `run`, `io.test` |
| `transcript-all` | push, delete |
| `learn` | lazily loaded help topics (tuned against 59 benchmark tasks) |

Ownership splits:

| Source | Human owns | Agent owns | Machine |
| --- | --- | --- | --- |
| Bend | `LAWS.bend`, `SPEC.bend` | `main.bend`, `PROOF.bend` | `bend PROOF.bend` |
| Rattle | `src/` contracts, `specs/`, `BUILD.bazel` axioms | code, `proofs/`, `Invariants.antt` | AnTT; threat model treats `proofs/` as adversarial |
| Lean | challenge file | solution file | `lake comparator` |
| Move (Aptos inference paper) | specifications the agent may not weaken | specs inferred with the agent, proofs | a fresh prover process outside the agent's workspace; hidden mutants |
| F* (rubrics) | rubric: a dependently typed interface, often a type class instance | implementation and proofs (thousands of lines nobody reads) | `fstar.exe` with `--report_assumes error`; algorithmic fidelity by "plain old code review" |
| Quint (Malachite) | validation: reachability witnesses, deliberately broken fault assumptions | spec edits from English; code from old spec + new spec + their diff | `quint parse`/`typecheck`, simulator, model checkers; MBT glue checks the code |
| Dafny benchmarks | the formal spec (edits like `ensures true` blocked) | code, invariants, lemmas | Z3 via Dafny plus an auditor for banned constructs |

Agent integrations shipped by the Batch A projects:

| Source | What ships | For whom |
| --- | --- | --- |
| Move (Aptos) | Move Prover MCP service and Claude plugin; MoveFlow hooks that "parse the file, check its specification expressions, reject deprecated Move 1 constructs, and format the source" after every edit | Users proving programs |
| Move (Sui) | Sui Prover Claude Code plugin (`/sui-prover` writes specs and debugs failures) | Users |
| SPARK | Repo `AGENTS.md` + skills `explain-code`, `test-creator`, `validate-explain-codes` | Developers of GNATprove |
| OxCaml | Repo `AGENTS.md`, `CLAUDE.md` | Compiler developers |
| Effekt | Holes with typed context over LSP; no agent protocol | Editors (agents by analysis) |
| Rust, Swift, Hylo, Vale, Koka, ATS | Nothing language-specific; ATS's third-party bats appears agent-written against patsopt as the oracle (inferred from its repository) | — |

And by the Batch B projects:

| Source | What ships | For whom |
| --- | --- | --- |
| F* | **proof-copilot** plugin for Copilot CLI and Claude Code (an `fstar-coder` agent, nine skills incl. `smtprofiling` with "10 proven stabilization techniques mined from real verification projects"); `fstar-mcp` (incremental checking sessions over the `--ide` protocol); `agent-guide.txt`; a book part on agentic proof engineering; "AI agents are proficient at using F* and Pulse" (README) | Users, maintained by the language team |
| Rocq | rocq-lsp's **Pétanque** protocol and Pytanque client; MCP servers (`LLM4Rocq/rocq-mcp`, Boulodrome, `mcp-coq-lsp`); JetBrains RocqStar; "Rocq Skills" and MathComp skills (community); 18 kernel critical-bug entries credit AI systems | Users and kernel reviewers; community and vendors |
| TLA+ / Quint | Quint skills (`quint-lang`, `quint-modeling`, `quint-verification`, installable with `gh skill install` or as a Claude Code plugin); Quint Studio (desktop, MCP to a coding agent); Veil skills; Apalache's `AI_POLICY.md` ("All AI usage … must be disclosed") and an annotation prompt; FuzzTLA built with coding agents | Users (Quint), contributors (Apalache) |
| P | **PeasyAI** MCP server (27 tools: generation, compilation, fixing, workflows, query, RAG, trace exploration; 14 resources); several 2026 compiler PRs written with Claude Code | Users; compiler developers |
| Dafny | Nothing official in the repo; `dafny-annotator` (blog, 2025); external DafnyPro, AxDafny; proof-scaffolding code actions an agent could call | — |
| Idris 2, Agda | Nothing official; the interactive protocols are agent-shaped ([§2.14](#214-interactive-checker-protocols)); `agda2train` emits ML training data | — |
| Haskell | Nothing official; Hoogle JSON API, numeric error codes, typed holes | — |
| Racket | Nothing official; Rhombus 1.0 FAQ: agents "pretty good at writing idiomatic Rhombus code. Maybe good documentation helps"; one shipped package (an HTML 5 parser) "AI-implemented" | — |
| Cedar | Nothing; the IAM-side IAM Policy Autopilot is an MCP server | — |

And by the Batch C projects. None ships a skill, plugin or MCP server for users; what they ship is policy for contributors and, in Flix's case, documentation aimed at models:

| Source | What ships | For whom |
| --- | --- | --- |
| Flix | Book page **"For LLMs"**: every syntax change since the papers as ❌/✅ pairs, and "always prefer the syntax described in this book over any syntax you may have seen in research papers, talks, or blog posts"; repo `LLM-POLICY.md` (discuss large PRs first, "add at least one sentence written by yourself") | Models generating Flix; contributors |
| Nix | `CONTRIBUTING.md` AI policy (2.36): a responsible human reviews every contribution, "non‐trivial use of automation" disclosed, "Human communication must remain human" | Contributors |
| Julia | `AGENTS.md` and skills under `doc/src/devdocs/agents/`: an `Assisted-by: <tool> (<model>)` commit trailer; agents may not open PRs without permission | Contributors |
| Elixir | Nothing first-party; Tidewave, the product sponsoring the type-system work, connects coding agents to a running Phoenix app over MCP (product description, not read) | Users (third party) |
| Ur/Web | Nothing upstream; Nectry puts an LLM chat front end on typed components and markets guarantees that hold "regardless of LLM output" (third-party write-up); an open PR is based on an LLM-assisted security audit | — |
| Terra | Nothing; the maintainer had an AI assistant audit a pull request for holes "where the documentation and implementation differ" | Maintainer |
| PureScript, Links, CUE | Nothing; the pages list generic properties (typed REPL output, JSON IDE protocol, order-independent files) | — |

Flix's page exists because a fast-changing language and models trained on old papers disagree; it is the cheapest mitigation in the set, and it must be maintained by hand ([Flix tooling](../languages/flix/tooling.md#ai-and-agent-workflow)).

| Option | Source |
| --- | --- |
| A published agent guide plus a plugin and skills maintained by the language team, with "do not weaken the spec / do not admit and call it verified" as rules | [F* tooling §5](../languages/fstar/tooling.md#5-agents-as-users) |
| Rubric review: specifications as small dependently typed interfaces an agent's code must instantiate, so review reads one line; erased + instrumented arguments put cost bounds in the type | [F* verification §6](../languages/fstar/verification.md#6-ai-assisted-proof) |
| An agent-facing proof-state protocol beside LSP (cheaper, stateless access to goals) | [Rocq tooling](../languages/rocq/tooling.md#agent-interfaces) |
| An MCP server over an incremental checking session, so the agent re-checks edits without reloading dependencies | `fstar-mcp` ([F* tooling §3](../languages/fstar/tooling.md#3-editors-and-the-ide-protocol)) |
| Checker traces (JSON) queried by agent tools; generation → compile → auto-fix → check as one workflow | [P tooling](../languages/p/tooling.md#ai-and-agent-workflow-peasyai) |
| Agent skills shipped in the language repository that choose a verification route per property (simulation, model checking, induction, Lean) | [TLA+ tooling](../languages/tla/tooling.md#ai-and-agent-workflow) |
| Behaviour checked against a reference, not only "the checker passed" (gold specs, conformance, reachability witnesses) | [TLA+ practice](../languages/tla/practice.md#llms-writing-specs) |
| An auditor that rejects banned constructs in "verified" output, or a language where such holes cannot appear in verified code | [Dafny verification §11, §13](../languages/dafny/verification.md#11-auditing-how-a-project-knows-what-is-proved) |
| Verifier exposed as an MCP tool, plus per-edit hooks that check spec syntax before any solver runs | [Move tooling](../languages/move/tooling.md#ai-and-agent-workflow) |
| Re-check agent claims in a fresh process, forbid weakening constructs, score with unseen mutants | Move inference paper |
| Typed holes (code or prose) published with their expected type and scope | [Effekt tooling](../languages/effekt/tooling.md#holes-for-editors-and-agents) |
| Diagnostics as JSON with machine-applicable suggestions, the format IDE, `cargo fix` and agents all consume | [Rust tooling §10](../languages/rust/tooling.md#10-error-messages-as-a-tooling-asset) |
| Checker verdicts as accept/reject fixtures an agent can iterate against | [ATS tooling](../languages/ats/tooling.md#third-party-bats-2026) |
| Skills shipped with the compiler (loop + habits-to-drop + symptom→fix table) | Rattle |
| MCP tools tiered by effect (read → reversible edit → run → external) | Unison |
| Every edit carries a reason (`--why`) | Ship |
| Diagnostics with paste-back text, 200-byte messages | Rattle/AnTT |
| Every diagnostic states the rule then the fix, grouped by root cause, applied by `--fix`; retired spellings reported as "a form Blood replaced" | Blood |
| Codemods as identity-preserving store operations (`find --rules`: `rename`, `rename_field`, `change_sig`, `retype`, `set_modifier`, `rewrite`) | Blood |
| Checked subset for agent code (`language.experimental.safe`) | Scala |
| Prompt kept beside code, names typechecked (spec strings) | Scala |
| Diagnostics in the build an agent already runs | TS `@effect/tsgo` |
| "A claim must not rely on an editable helper" | Bend |
| A maintained "for LLMs" page listing syntax that changed since published papers | [Flix tooling](../languages/flix/tooling.md#ai-and-agent-workflow) |
| A contribution policy for AI-assisted work (accountable human, disclosure, commit trailer) | [Nix tooling §8](../languages/nix/tooling.md#8-ai-and-agent-workflow), [Julia tooling §8](../languages/julia/tooling.md#8-ai-and-agent-workflow) |
| An agent attached to the running application rather than to the source (MCP into a live node) | Elixir/Tidewave (unread; [Elixir tooling §11](../languages/elixir/tooling.md#11-ai-and-agent-workflow)) |

### 2.10 Package distribution

| Option | Source | Address |
| --- | --- | --- |
| Hash-addressed publish, permanent | Bend `--publish` | `0x<hash>`; adding a `LICENSE` changes it |
| Hub of projects/releases over a store | Unison Share | `@owner/project/releases/x`; squashed history; README/ReleaseNotes as Doc terms |
| Hash-pinned manifest | Zig `build.zig.zon` | Hash |
| Registry + remote artifact caches | Lean Lake (S3, Reservoir) | Name + scope |
| Typed tree as the shipped format | Scala TASTy (versioned, readable by later minors) | — |
| Source snapshot without history | Ship `Std` | — |
| None (monorepo) | Rattle | Bazel labels |
| npm tarball of a library's `pub` declarations, trusted-library scope | Wing (`wing pack`, `@winglibs`, `bring "pkg" as x`) | npm name + version; `wing install` planned (#1037), not built |
| Code fetched on demand by hash at runtime | Unison `Code.validateLinks` + `cache_` receive loop | Hash |
| Locked external packages with provenance receipts; signed bundles between stores (ed25519 keys, trust files, roll-back protection) | Blood (`blood pkg lock`/`fetch`, `forge push`/`pull`) | `blake3:` + 64 hex |
| Central registry of immutable versions; yank; trusted publishing from CI via OIDC; quarantine state and `min-publish-age` cooldowns planned after a ~250-crate token theft and the August 2026 `arrayref` attack | Rust crates.io ([Rust tooling §9](../languages/rust/tooling.md#9-supply-chain)) | `name@version` + checksum in `Cargo.lock` |
| Git URLs + semver, registry protocol, SBOM generation (SPDX, CycloneDX) | SwiftPM | URL + version |
| Publish = an on-chain transaction that runs the verifier, linker and upgrade compatibility check; source and metadata optionally stored on chain; rebuilt bytecode compared with on-chain bytecode | Move (`aptos move publish`, `sui client publish`, `verify-package`) | Account or package address + module name |
| One library published twice: extensions erased for upstream OCaml, full for OxCaml; a separate opam repository with patched tools | OxCaml / Jane Street | opam package |
| Downstream projects pinned in a Nix flake and built by every compiler PR, in place of a registry | Effekt community build | Git flake inputs |
| Toolchain and prover as crates from a community package manager, built from "an intermediate commit" rather than a numbered release | SPARK on Alire | Crate version |
| Curated distribution of prover + libraries + plugins in levels (base, IDE, full, optional, extended), with installers | Rocq Platform (2026.07.0 ships Rocq 9.1 while the prover is at 9.3.1) | opam packages |
| Compiler-pinned collections, install paths keyed by compiler commit and package commit | Idris 2 pack | Collection name (`nightly-YYMMDD`) + git commit |
| Verified-library archive that records the verifier version and verification options and refuses other versions | Dafny `.doo` | File |
| Central archive with maintainer-editable version bounds; curated snapshots on top | Haskell Hackage + Stackage | `name-version` (+ revisions) |
| Catalog with a build server that compiles and tests every package against the current release | Racket (pkgs.racket-lang.org) | Name + git source + checksum |
| A hosted store for the language's artefacts (policies) with its own migration of old versions | Cedar → Amazon Verified Permissions | Policy store id |
| Shared specification corpus with expected results per spec, used as a conformance suite by every checker | TLA+ `tlaplus/Examples` (`manifest.json`; everystate "122 of 122") | Directory |
| Prebuilt results fetched by the hash the client computed before building (**substitution**); signed `.narinfo` + NAR per store path | Nix binary caches (`cache.nixos.org`: "most users never build") | Store path |
| Immutable registry of SHA-256 (SRI) tarballs, a compiler-compatibility matrix computed after publishing, and a curated **package set** released daily when it still builds | PureScript registry + Spago | Name + version; set version (semver over the set) |
| Federated git registry of metadata, UUID names, sources pinned by git tree hash, binary **artifacts** per platform built reproducibly | Julia General registry, Pkg, BinaryBuilder `_jll` packages | UUID + version + tree hash |
| Source archives on GitHub releases; consumers compile them under a security context; MVS; SHA-256 digest lock | Flix (`flix release`, `package.fpkg`) | Repository + version |
| **OCI registries** (the container-image infrastructure) holding module zips, with `module.cue` as a separate layer for fast dependency reads | CUE (Central Registry; `CUE_REGISTRY` per path prefix) | Module path@major + version; blob digest |
| Central package registry with a lock file of checksums | Elixir Hex (`mix.lock`) | Name + version |
| None | Hylo (Planned), Vale, Koka, ATS2 (bats third party), Effekt; Agda (paths in a file), F* (Low* moved to its own repo), P (copy by `<IncludeProject>`), TLA+/Quint (files by path; Choreo fetched with `curl -O`); Ur/Web (git clones, `sudo make install`), Links (opam for the compiler only), Terra (Lua `require` paths) | — |

The supply-chain record gained one incident: a Racket snapshot build machine with access to the Apple and Windows signing keys ran a crypto miner in 2026; "no changes were made to any Racket installers or package catalogs", but every key was regenerated and snapshot and release signing were separated ([Racket tooling §7](../languages/racket/tooling.md#the-2026-infrastructure-compromise)). Batch C adds one more: in 2026 Lix disclosed three daemon security issues, including "a store path being altered too early via an unprivileged repair request" (secondary report), and Determinate Nix patched "a local privilege escalation via the Nix daemon" ([Nix store §8](../languages/nix/store.md#8-the-daemon-and-multi-user-trust)).

(Analysis:) Batch C shows content addressing at three granularities below the definition: Julia and Nix address whole source trees, PureScript and CUE address package archives, and Nix also addresses every build output. None of them gives early cutoff or per-definition caching, which is the property Unison, Ship and Blood get from hashing definitions; Dhall, on [CUE's contrast page](../languages/cue/contrast.md#what-each-chose-differently), pins imports by the hash of an expression's *normal form*, so refactoring and comments do not change it ("content addressing by meaning").

### 2.11 Stability, editions and language evolution

New with Batch A: the original thirteen inputs say almost nothing about how a language changes without breaking its users ([§1c](#1c-stability-and-project-health)). Three of the new languages have worked mechanisms, and they differ in what unit opts in. Batch B adds reverse-dependency CI (Rocq), standard-library stability tiers and LTS (Haskell), and versioning tied to a formal model (Cedar); Batch C adds per-module language versions (CUE), per-package editions (Julia), a "loud breakage only" rule (Terra) and the long-lived experimental label (Nix); see the rows at the end of the table.

```toml
# Rust (sketch): the edition is per crate; crates of every edition link into one build
[package]
edition = "2024"
rust-version = "1.85"
```

```rust
// Rust (sketch): an unstable feature is a gate that only nightly accepts
#![feature(type_info)]
```

```swift
// Swift (sketch): a future-mode change enabled early, one at a time, and testable in source (SE-0362)
.enableUpcomingFeature("ExistentialAny")      // SwiftPM (from the manifest sketch above)
// -enable-upcoming-feature ExistentialAny:migrate   emits fix-its for code that would change meaning (SE-0486)
// #if hasFeature(ExistentialAny)
```

```
; OxCaml (real, get-oxcaml): each library caps the maturity it accepts
(flags (:standard -extension-universe beta))
```

| Mechanism | Source | Unit that opts in | What the input says it costs |
| --- | --- | --- | --- |
| Release trains (nightly → beta → stable every six weeks) with **feature gates** usable only on nightly | Rust | Crate (nightly toolchain) | "Features spend 5–10 years on nightly (never type: 10)"; verification tools pin nightlies because they link rustc internals |
| **Crater**: build and test a large set of public crates under the old and new compiler before releases and risky changes | Rust | Whole public ecosystem | "No breakage" in practice means no breakage Crater can observe in public code; small breakages ship first as future-compatibility warnings |
| **Editions**: opt-in breaking changes per crate; every edition compiles to one internal representation and interoperates; `cargo fix --edition` migrates via machine-applicable suggestions | Rust (2015, 2018, 2021, 2024) | Crate | Changes must be "skin deep"; two-to-three-year cadence; the guide notes "Cargo's automatic migrations aren't perfect"; yearly editions discussed in 2026 minutes, not announced |
| Style editions for the formatter | rustfmt | Crate | Formatting changes ship opt-in like language changes |
| **Language modes** (5, 6) per module/target, interoperating; **upcoming-feature flags** one change at a time, `hasFeature` in source, `:migrate` fix-its | Swift (SE-0362, 0435, 0441, 0486) | Module / target | "Many dialects in practice (flags, default isolation, Embedded)"; some source breaks still land inside a mode when they fix unsoundness |
| Public proposal per feature with review and recorded decisions; experimental flags before acceptance | Swift Evolution (574 proposals) | Feature | Slow for large designs (ownership 2023–2026 and continuing); the book lags shipped features |
| **Maturity per extension** (Stable/Beta/Alpha), a per-library universe cap, all Stable on by default | OxCaml | Library | "No promises of stability or backwards compatibility for its extensions"; library ecosystems split by universe |
| **Erasable** extensions: removable without changing behaviour, so a library can be published stripped for a compiler that lacks them | OxCaml (modes, uniqueness, layouts, laws erasable; comprehensions, SIMD, runtime metaprogramming not) | Library | Only for extensions that change no runtime behaviour; "some libraries will be available only for OxCaml" |
| Numbered language versions with features marked "_Since language version 2.n_", plus feature flags enforced by the deploy target | Aptos Move (`--language-version`) | Package; network | One 2.0 fix made previously accepted programs fail |
| Editions per package with a migration command | Sui Move (`2024`, `sui move migrate`) | Package | Third-party editor plugin "does not support Move 2024 edition" |
| Yearly releases with an "Incompatible Changes" section; proof reproducibility via step budgets and manifests rather than a promise | SPARK | Release | "Proofs are not guaranteed stable across prover versions" |
| No policy; breaking changes in ordinary releases | Koka, Effekt, Hylo, Vale, ATS; Agda (PVP, every major breaks), F* (weekly, "We don't maintain old releases"), P, Quint 0.x | — | Acceptable for research, a cost for users (Koka page); ATS3 does not compile ATS2 |
| **Reverse-dependency CI with overlays**: ~80 independent proof developments built on every prover PR; a breaking change ships with patches to them; owners merge within 7 days or drop to "allow failure" after a 30-day grace period | Rocq (`Makefile.ci`, `dev/ci/README-users.md`) | Downstream project | "Works at Rocq's scale (~80 projects) at a large CI cost and a social contract"; Lean reaches the same end with one monorepo (Mathlib) bumped by its maintainers |
| Breaking changes marked "**Changed**" after a deprecation warning that names the replacement; libraries support "the last two stable Rocq releases" | Rocq | Release | OCaml plugin API explicitly unstable |
| **Freeze or track**: a proof base pins one compiler version, then pays a migration | F* (HACL* "builds and verifies using a frozen F* version"; an earlier upgrade "took nearly a year") | Project | Large proof bases stop receiving language improvements while frozen |
| Language version separate from the SDK version; language-breaking changes starred; RFC stages with an experimental Cargo feature; stabilization requires model + differential-test updates | Cedar | Language / feature | "Discipline"; slower features |
| Stability tiers in the standard library (`base` / `ghc-experimental` / `ghc-internal`), a written upgrade principle (**GR1**: upgrading GHC should not break a stable package), language **editions** bundling extensions, and an **LTS** compiler series | Haskell | Package; module (edition) | Extensions stay "Experimental" for years; tools linked to GHC internals (HLS, Liquid Haskell) need a release per GHC |
| Breaking changes named in every release note ("could cause existing code to fail"); large changes measured on the package set first; opt-in arguments to keep old behaviour | Racket (set-of-scopes switch: 43 of 7,501 modules broke and were fixed before release; parallel threads opt-in) | Package set | Discipline; BC implementation still maintained |
| Interaction protocol between checker and editors with no stability guarantee | Agda (`Cmd_constraints` change "**breaking** for frontends"); ALS supports at most three Agda versions | Editor | Clients chase each release |
| Solver version pinned per release; a changed default "may need additional hints" | F* (Z3 4.8.5 for years, 4.13.3 in 2025, 5.3.0 in 2026), Dafny (bundled Z3) | Release | See [§2.13](#213-proof-stability-solver-pinning-and-replay) |
| **Language version per module**: an old module is evaluated with the semantics of its declared version, a newer one is refused; per-file **experiments** with recorded preview / stable / withdrawn versions; `cue fix` and `cue mod upgrade` rewrite code ("An unconvertible file stops the upgrade before anything is written") | CUE | Module; file (experiments) | "The evaluator carries every historical semantics; migrations must be mechanical"; many dialects at once |
| **Editions per package** (1.14): a package declares the syntax version it is written in, and each Julia supports every edition from 1.13 up | Julia (`julia.edition = "1.14"`) | Package | Parser changes only so far; no migration tool; "macros must handle code from several editions" |
| One major version forever; new checks shipped as warnings; deprecations soft, then hard, "maintained for long periods" | Elixir ("There are currently no plans for a major v2 release") | Release | Warnings can be ignored; CI must opt into `--warnings-as-errors` |
| Breakage allowed only if **loud** (a compile error or similar fatal diagnostic); a 2.0 never planned; diagnostic output and generated names excluded | Terra `STABILITY.md` | Release | Limits redesign: RAII must be opt-in or wait |
| Named **experimental features** behind a setting, with breaking changes allowed until stable | Nix (`flakes`, `nix-command`, `ca-derivations`, …) | Feature | Flakes experimental six years after RFC 49 closed, a de facto default that "could not be changed or stabilised without breaking its users"; three implementations now disagree on them |
| No flags, plugins or dialects by principle ("One Language"), yet breaking minor releases at 0.x | Flix | Release | Old code stops compiling; a "For LLMs" page and no migration tool |
| The core IR in the semantic-versioning surface; the compiler's library API outside it | PureScript (CoreFn: "a breaking change to that format is reflected in the project version") | Release | Backends get stability; tools that link the compiler do not |
| No policy; breaking changes in point releases or dated snapshots | Ur/Web, Links | — | Library users track `master` (Ur/Web's UPO) |

Two properties recur in the working mechanisms (analysis): every unit can be on a different version while still linking with the others (Rust editions, Swift modes, OxCaml universes; with Batch C, CUE language versions and Julia editions), and migration is driven by the compiler's own fix suggestions (`cargo fix --edition`, Swift `:migrate`, CUE `cue fix`). The Rust page asks whether a content-addressed codebase could replace editions by storing code in a canonical form and rendering it in any edition ([Rust tooling, questions](../languages/rust/tooling.md#questions-raised)); no input does this.

Changed with Batch B: provers add a third property. For proofs, "keeps compiling" is the whole contract, and Rocq makes the prover's own CI responsible for it: the people who change the kernel or tactics write the patches to downstream developments, rather than downstream discovering breakage after a release (Crater observes; Rocq's overlays repair). The contract, as Rocq states it to project owners **(real, `dev/ci/README-users.md`)**:

> "Any time that a proposed change is breaking your project, Rocq developers and contributors will send you patches to adapt it (systematically only for plugins) or will explain how to adapt it and work with you to ensure that you manage to do it. On the condition that: … You react in a timely manner … (in a 7 days timeframe …)."

F* is the opposite pole, where a large proof base freezes a compiler version. Cedar ties a language change to its formal model and differential tests, so evolution cannot outrun the specification. (Analysis:) with a content-addressed store, Rocq's contract would have a natural unit, the set of stored definitions that depend on a changed one, which Unison already computes for `update`.

Changed with Batch C: CUE comes closest to the Rust page's question of storing code once and interpreting it under the semantics it was written for. Its rule, stated as an algorithm **(real, "CUE language versions")**:

> Given an evaluator version **E** and a module version **V**: if **V** is after **E**, the evaluator will fail with an error (module is too new); if **V** is before **E**, the evaluator will interpret the module as if it were evaluator version **V**.

```go
// CUE (real, internal/cueexperiment/file.go): each experiment records its lifecycle as data
ExplicitOpen bool `experiment:"preview:v0.15.0,stable:v0.18.0"`
ShortCircuit bool `experiment:"preview:v0.17.0,stable:v0.19.0"`
Functions    bool `experiment:"preview:v0.18.0"`
```

```toml
# Julia (real, manual "Editions"): a package's syntax version, in Project.toml
julia.edition = "1.14"
```

The unit is the module (CUE) or package (Julia), not the definition, and both interpreters must keep every past semantics. CUE's own question is whether a content-addressed store would let "each definition record the semantics it was elaborated under" instead ([CUE tooling](../languages/cue/tooling.md#questions-raised)); no input does this yet. Nix is the cautionary case for the other half of the mechanism: an "experimental" label that lasted years on the main user experience, and a governance split that followed ([Nix tooling §3, §7](../languages/nix/tooling.md#3-flakes)).

### 2.12 Diagnostics as an interface

New with Batch A. The inputs range from the most-studied diagnostics in this set (Rust) to messages that print the checker's internal syntax trees (ATS), and two of them (ATS3, Effekt) are restructuring compilers around the difference. The same failure class, a use after a move, in three languages:

```console
# Rust (real, The Rust Programming Language ch. 4.1; blank gutter lines dropped)
error[E0382]: borrow of moved value: `s1`
 --> src/main.rs:5:16
  |
2 |     let s1 = String::from("hello");
  |         -- move occurs because `s1` has type `String`, which does not implement the `Copy` trait
3 |     let s2 = s1;
  |              -- value moved here
5 |     println!("{s1}, world!");
  |                ^^ value borrowed here after move
help: consider cloning the value if the performance cost is acceptable
  |
3 |     let s2 = s1.clone();
  |                ++++++++
For more information about this error, try `rustc --explain E0382`.
```

```text
# SPARK (real, ug__ownership_transfer/test.out)
 error: dereference from "X" is not readable
--> ownership_transfer.adb:13:15
   13 |       X.all := X.all + 1;  --  illegal
      |                ~~^~~
      + object was moved at line 11 [E0010]
   11 |       Y := X;
      |            ^
      + launch "gnatprove --explain=E0010" for more information
```

```text
# ATS2 (real, patsopt output quoted in bats-lang PRs; file position prefix and exit line dropped): an index constraint failure
error(3): unsolved constraint: C3NSTRprop(C3TKmain(); S2Eeqeq(S2Eintinf(3); S2Eintinf(4)))
typechecking has failed: there are some unsolved constraints: please inspect the above reported error message(s) for information.
```

| Design element | Source | Note from the input |
| --- | --- | --- |
| Error code + primary span + secondary spans telling the story in source order + `help:` patch as a diff | Rust (2016 redesign crediting Elm) | Names the rule (`Copy`) and the fix |
| Suggestions carry an **applicability** level; machine-applicable ones are applied by `cargo fix` / `clippy --fix` | Rust | The basis of edition migration ([§2.11](#211-stability-editions-and-language-evolution)) |
| Long explanation per code, from the tool | Rust `rustc --explain E0382`; SPARK `gnatprove --explain=E0010` (48 Markdown explanations, each with an illegal example, the rule with an RM link, and fixes, validated by a repo skill) | Explanations as data in the repository |
| The same structure as JSON | Rust `--message-format=json`; SPARK `gnatprove.sarif` | One format for humans, IDEs, fix tools and agents |
| Libraries own the errors for their abstractions | Rust `#[diagnostic::on_unimplemented]`, `#[diagnostic::do_not_recommend]` | Type-level libraries still produce poor errors (typenum recommends a filter tool) |
| Diagnostic groups with stable ids, controlled per declaration, file or target | Swift `@diagnose(Group, as: error\|warning\|ignored)`, `[#DeprecatedDeclaration]` | Precise suppression and escalation; another configuration surface |
| A suppression that warns when it stops being needed | Rust `#[expect(lint)]`; SPARK unused `Annotate` (fails under `--warnings=error`) | Stale suppressions cannot accumulate |
| Counterexamples validated before display; unproved messages say whether a time, step or memory limit was hit | SPARK (`+ e.g. when R = 42`) | The closest existing design to an agent-oriented verification diagnostic (SPARK page) |
| Labelled fields (`context`, `term`, `inferred type`, `expected type`, `hint`) | Koka effect-row errors | Regular enough to parse |
| One message per mode axis ("This value escapes its region", "… is nonportable, so cannot be used inside a function that is portable") | OxCaml ([modes](../languages/oxcaml/modes.md#error-messages-real)) | Expect tests make messages reviewed artefacts, at the cost of churn |
| "Did you mean?", overload candidates drawn in the error, "explain missing resume", phase of origin per diagnostic | Effekt (v0.84–0.86) | Much of 2025–2026 release effort went here |
| Internal constraint trees as the message | ATS2 | The ATS3 README blames immediate error reporting for "so steep a learning curve"; ATS3 pairs each pass with a "proofread" pass that stores errors in the tree and reports them later |
| Terse messages; a "principled diagnostic reporting & fixing system" is open research | Hylo | — |
| Every error in one pass, one per line, restyled to "clang/rustc-style conventions: lowercase first letter, no trailing period, single-quoted user identifiers, no internal jargon" | P 3.1.0 (`--strict-errors` restores abort-on-first) | Internal errors still leak .NET stack traces (issue #971) |
| Stable numeric codes with a public online index | Haskell (`[GHC-12345]` since 9.6, the Haskell Error Index); Agda named errors in GNU format since 2.8 (`[ErrorName]`), the last `GenericError`s replaced in 2.9 | Tools and agents key on codes, not wording |
| Message wording as an interface that tools parse | Dafny: "might not hold" → "could not be proved"; the release note warns "External tools that parse Dafny output may need to update their error message patterns" | The cost of having no codes |
| Error messages generated from the grammar: report the failure that made the most progress | Racket `syntax-parse` (`mylet: expected binding pair`) | Macro and DSL authors get located errors without writing them |
| Human, plain (for screen readers) or JSON output from one flag | Cedar `--error-format` | — |
| The goal and context of a hole as the "message", with quantities; for SMT, no intermediate state at all | Idris 2, Agda (goal buffers); F* ("SMT proofs show no intermediate proof state", so users assert intermediate facts) | See [§2.14](#214-interactive-checker-protocols) |
| Proof failures that say which limit was hit and how stable the query is | F* `--query_stats`, `--quake`; Dafny resource units per assertion batch | See [§2.13](#213-proof-stability-solver-pinning-and-replay) |
| Written message principles: summary / message / explanation, "Straight to the Point", no blame ("Unexpected foo" over "Illegal foo"), split generic errors, relate to other languages; coded headers (`-- Type Error [E6217] ---`) | Flix (principles 26–31) | Principles drift; the published list already lags the language |
| Configuration errors that name the option path, every file that defined it, the values, a near-miss suggestion and the fix (`lib.mkForce`) | Nix module system (runtime checks) | The weak spot is a bare `infinite recursion encountered` when a module is not lazy enough |
| Every source position that contributed to a conflict | CUE (`./policy.cue:9:32`, `./policy.cue:9:14`) | Conflicts are meets of many files, so one location would be wrong |
| A resolver error that names the chain of constraints and the file and line to edit | Julia Pkg 1.14 SAT resolver | — |
| An ambiguity error that prints the definition that would resolve it ("Possible fix, define `g(::Float64, ::Float64)`") | Julia method dispatch | — |
| Errors that print the type-level encoding (context rows, `map colMeta`, compiler-generated hidden constraints, unification variables) | Ur/Web | The cautionary case: "Errors expose the encodings" is one of the page's reasons the language stayed niche |
| Errors raised after type checking by whole-program analyses (which tier code runs on, whether it can be compiled without closures) | Ur/Web (`Server-side code uses client-side-only identifier`, `Anonymous function remains at code generation`) | "The most mentioned pain point" in the POPL'15 user survey |
| Structured typing traces attached to diagnostics for editors | Elixir (`details.typing_traces`) | — |

```
$ p compile
[Error:] [bad.p:6:4] got type: bool, expected: int

[Error:] [bad.p:8:13] could not find name 'undeclaredVar'

[Error:] [bad.p:9:16] operator '+' requires both operands to be int or both float; got int and string
```
(real, P `README.md`, after the 3.1.0 restyle)

Rust's overview asks the question this table raises for the new language: what would it take for a dependently typed checker's errors to be as specific as rustc's ([Rust overview, questions](../languages/rust/assessment.md#questions-it-raises)). ATS is the cautionary answer from the dependently typed side, and its own bats project shows the raw format is still machine-usable as a test oracle. Changed with Batch B: the dependently typed provers in this batch mostly answer the question by not relying on messages at all: the interface is the hole's goal and context, read and acted on through a protocol ([§2.14](#214-interactive-checker-protocols)).

Changed with Batch C: Ur/Web is the second cautionary answer, from the type-level-records side rather than the dependent one, and its own page ranks error messages and late, non-local failures above the type theory among the reasons it stayed small ([Ur/Web tooling §8](../languages/urweb/tooling.md#8-why-it-stayed-niche-a-cautionary-account)). The configuration languages show the opposite design pressure: when a value is built from many files, a good message lists every contributor. Nix's template for it **(real, `lib/modules.nix` / `lib/options.nix`; `${…}` filled at run time)**:

```
The option `${showOption loc}' has conflicting definition values:${showDefs [ first def ]}
Use `lib.mkForce value` or `lib.mkDefault value` to change the priority on any of these definitions.
```

### 2.13 Proof stability, solver pinning and replay

New with Batch B. Batch A's SPARK showed caching and replay of SMT results ([§2.3](#23-incremental-checking-and-early-cutoff)); F* and Dafny add the tooling that exists because SMT proofs are unstable. Dafny's User Guide gives the cause: Z3 "attempts to efficiently search for proofs, but does so using both incomplete heuristics and a degree of randomness". Mariposa measured 2.6% of queries unstable overall (up to 5.0% per project) on the newest Z3, with Dafny projects getting *less* stable on newer versions; the AWS authorization team reported that "most code or environment changes broke at least one proof, causing delays in deployment by up to 14 days" ([Dafny verification §9](../languages/dafny/verification.md#9-proof-brittleness)).

```sh
# Dafny (real, Verification Optimization guide): verify each batch under N seeds, gate on variance
dafny measure-complexity ProveSomeArithmetic.dfy --log-format csv --mutations 10
dafny-reportgenerator summarize-csv-results --max-resource-cv-pct 20 --max-resource-count 200000 some-file.csv
```

| Tool | Source | What it does |
| --- | --- | --- |
| Deterministic **resource counts** instead of wall-clock time, shown per assertion batch, with limits that fail a proof (`{:rlimit}`, `--resource-limit`) | Dafny; F* `rlimit` | A budget that reproduces across machines (as SPARK's steps do) |
| Re-run each goal under N seeds; report the coefficient of variation; list batches that pass under some seeds only | Dafny `measure-complexity --mutations`; F* `--quake N/k` ("succeeded 4/5 times") | Instability made measurable; AWS gated merges on it (CV "under 20%, perhaps even as low as 5%") |
| Per-goal statistics (fuel, rlimit used, quantifier instantiations); solver logs replayable offline with the per-goal rlimit embedded; quantifier profiles | F* `--query_stats`, `--log_queries`, Z3 `smt.qi.profile` | The book profiles a matching loop from 57,046 instantiations to a few hundred |
| Hide facts from the solver | Dafny `opaque`/`reveal`/`hide`, opaque blocks, fuel; F* `--using_facts_from`, context pruning | The AWS string module's proof text grew from 300 to 1,100 lines to become stable |
| Recorded unsat cores ("hints") replayed on later runs | F* until 2026 | Removed: repository churn; replaced by per-goal queries and context pruning |
| Solver version pinned per release; legacy encodings replayable during migrations | F* (Z3 4.8.5 → 4.13.3 → 5.3.0), Dafny (bundled Z3, `-mimicVerificationOf:3.3`) | Upgrading the solver is a migration |
| Separate type inference from proof (`--admit_smt_queries true`, `--lax`) | F* | Tells "won't elaborate" from "won't prove" |
| Opt-in vacuity and redundancy warnings from unsat cores | Dafny `--warn-contradictory-assumptions`, `--warn-redundant-assumptions` | The closest either tool comes to detecting a trivially satisfiable spec |

(Analysis:) for a hashed proof cache ([§2.3](#23-incremental-checking-and-early-cutoff), design §9.3), this evidence says a cache hit is only as reproducible as its key: F* and Dafny pin the solver version, and SPARK and Dafny budget in deterministic steps or resource units rather than time. Which of solver version, seed and budget belong in the key is open; the SPARK page already asks whether budgets belong in a definition's hashed identity.

### 2.14 Interactive checker protocols

New with Batch B. Idris 2 and Agda are programmed largely by dialogue: the programmer leaves a hole, asks the checker for its goal, and asks the checker to split, refine or search. Both expose these commands as a machine protocol that editors are thin clients of, which makes the same protocol an agent interface. Idris 2's protocol is length-prefixed S-expressions with request ids **(real, docs "The IDE Protocol")**:

```
00002a((:load-file "/home/hannes/empty.idr") 1)
000039(:write-string "Type checking /home/hannes/empty.idr" 1)
000025(:set-prompt "/home/hannes/empty" 1)
000032(:return (:ok "Loaded /home/hannes/empty.idr") 1)
```

Its proof search fills holes when the type is precise enough **(real, docs "Interactive Editing")**:

```idris
vzipWith : (a -> b -> c) -> Vect n a -> Vect n b -> Vect n c
vzipWith f [] [] = ?vzipWith_rhs_1
vzipWith f (x :: xs) (y :: ys) = ?vzipWith_rhs_2
-- :ps 96 vzipWith_rhs_1   ==>  []
-- :ps 97 vzipWith_rhs_2   ==>  f x y :: vzipWith f xs ys
```

and hole contexts show quantities, so the agent sees what is erased and what has been consumed **(real, Brady 2021 §5)**:

```
cmd : Command
1 chan : Channel (ServerK (case cmd of ...) ...)
------------------------------
utilServer_rhs : L ()
```

| Protocol | Commands | Clients | Stability |
| --- | --- | --- | --- |
| Idris 2 `--ide-mode` / `--ide-mode-socket` (S-expressions) | load, type-of, case-split, add-clause, add-missing, make-with/case/lemma, proof-search, refine, generate-def, metavariables (all holes with types), who-calls/calls-who, apropos, normalise | Emacs and Vim modes; `idris2-lsp` as code actions | LSP pinned to one compiler commit and "tested only against" it ([Idris 2 tooling §4](../languages/idris2/tooling.md#4-editors-the-ide-protocol-and-lsp)) |
| Agda `--interaction` / `--interaction-json` | load, goal type and context, give, refine, intro, make case, auto (Mimer, re-checked, 1 s timeout), solve all, helper function type, compute, Search About, why-in-scope | Emacs mode (in the binary), VS Code via ALS, Neovim (Cornelis) | No stability guarantee; 2.9 change "**breaking** for frontends" ([Agda tooling §1](../languages/agda/tooling.md#1-the-interaction-protocol-and-editors)) |
| F* `--ide` (JSON; push/pop declarations, lookup, compute, search, format, cancel) | Prefix-incremental checking; per-declaration errors | Emacs, VS Code; **`fstar-mcp`** wraps it as an HTTP session API "without restarting F* or reloading dependencies" | Versioned protocol (`"version":2`, feature list) ([F* tooling §3](../languages/fstar/tooling.md#3-editors-and-the-ide-protocol)) |
| Rocq: XML protocol (RocqIDE), LSP (VsRocq, rocq-lsp), **Pétanque** ("a low-latency protocol for programmatic and AI use") | Step through sentences, read goals | Editors; Pytanque; several MCP servers | Rocq page: "agents need cheaper, stateless access to proof states than editors do" ([Rocq tooling](../languages/rocq/tooling.md#agent-interfaces)) |
| Dafny `dafny server` (LSP) | As-you-type verification; code actions that insert failing assertions into `by`, `calc` and `forall` skeletons | VS Code, Helix | Error wording changes break parsers |
| Lean 4 (for comparison) | Info trees map syntax to goals | Built-in LSP | — |
| PureScript `purs ide server` (JSON, inside the compiler) | Completion with auto-import, typed holes (`?name`), case split, quick fixes, rebuild without touching the file system (0.15.7) | PureScript language server, editor plugins | Ships with each compiler ([PureScript tooling §5](../languages/purescript/tooling.md#5-editor-support)) |
| Flix (LSP from the compiler JAR) | Typed holes completed by type (`s?` → `String.length(s: String): Int32`); hover with type *and effect* | VS Code (downloads the compiler), Neovim, Emacs | "Always a 1:1 correspondence between the Flix language and what is reported in the editor" |

| | Hole-driven (Idris 2, Agda) | Tactic state (Rocq, Lean) | SMT-first (F*, Dafny) |
| --- | --- | --- | --- |
| What the agent reads | Goal + context per numbered hole | Goal after each tactic | Pass/fail per obligation; no intermediate state |
| What the agent edits | Source text the checker returns (split, refine, lemma) | Tactic scripts | Assertions, lemma calls, hiding |
| Search the checker offers | Idris `:ps`/`:gd` (brute force, "remarkably effective"), Agda Mimer (small problems, re-checked) | Hammers, learned provers | The solver itself |

The Agda page compares the representations: in Lean a partial proof is `sorry` (an axiom, tracked); in Agda it is a hole, an unsolved metavariable, so the file is incomplete and cannot be `--safe` ([Agda verification §2](../languages/agda/verification.md#2-holes-and-interactive-development)). (Analysis:) Effekt's typed-hole notification ([§2.9](#29-ai-agent-workflows-and-skills)) publishes the same data as `:metavariables`; Idris and Agda also let the client act on the hole. The Idris page asks which of these commands become operations on a content-addressed store rather than on text.

### 2.15 Search by type and tools that follow bindings

New with Batch B. Two inputs build tools on resolved semantic data rather than on text. Hoogle indexes the type signatures of all of Hackage from compiled interface data and answers queries by type, tolerating renamed variables, argument order and missing constraints **(real, hoogle.haskell.org JSON API, 2026-12-20)**:

```
query: k -> Map k v -> Maybe v                 (no Ord constraint, v instead of a)
  containers Data.Map.Lazy lookup :: Ord k => k -> Map k a -> Maybe a
  containers Data.Map.Strict lookup :: Ord k => k -> Map k a -> Maybe a
  rio RIO.Map lookup :: Ord k => k -> Map k a -> Maybe a
query: [a] -> Int -> Maybe a
  base Data.List (!?) :: [a] -> Int -> Maybe a
  safe Safe atMay :: [a] -> Int -> Maybe a
```

The Haskell page's reading: it works because signatures are informative (parametricity, effects in `IO`) and the index is built from compiled data; "a content-addressed codebase that stores elaborated types alongside hashes could offer the same query natively", with Unison's `find` by type as the precedent ([Haskell tooling §3](../languages/haskell/tooling.md#hoogle-search-by-type)).

Changed with Batch C: PureScript's Pursuit does the same over every registry package ("if you search for “a -> b -> a”, then `const` will appear"; "the names you give to the type variables do not matter"), built by the registry after each publish. Its 2026 state adds a cost the Haskell page did not meet: Pursuit sits behind bot protection, so an agent's fetch got a challenge page, and the PureScript page's option is to make type search "available offline and to agents" ([PureScript tooling §4](../languages/purescript/tooling.md#4-pursuit)). Links' REPL `@withtype` and Flix's type-directed hole completion are the local forms. (Analysis:) where types carry effect sets (Flix, Koka, Unison), a type search could also filter by what a function may do; none of the pages describes such a filter.

Racket's DrRacket expands a module and uses binding information, plus the `'origin`, `'disappeared-use` and `'disappeared-binding` properties macros leave behind, to draw an arrow from each use to its binding, rename consistently and jump to definitions, "even complex ones and those used to make new languages". racket-langserver reuses DrRacket's APIs to offer the same over LSP; Scribble documentation links identifiers by binding (`for-label` imports), not by name ([Racket tooling §3–5](../languages/racket/tooling.md#3-drracket-check-syntax-and-the-macro-stepper)).

| Query | Source | Built from |
| --- | --- | --- |
| Find definitions by type, fuzzily | Hoogle (Hackage-wide, JSON API); Unison `find`; Agda Search About (`C-c C-z`: types that mention given names); Idris `:apropos`; PureScript Pursuit (registry-wide); Links `@withtype` (REPL) | Compiled interfaces / store |
| Callers and callees | Idris `:who-calls`, `:calls-who`; Unison `dependents` | Checked core |
| Use → binding through macro expansion, for any DSL | DrRacket Check Syntax, racket-langserver | Expanded syntax with binding provenance |
| Docs whose references are bindings and whose examples run | Racket Scribble; Agda `--html` hyperlinked source | Elaborated modules |
| Typed holes listing valid fits | GHC typed holes, HLS hole fits; PureScript `purs ide`; Flix hole completion | Type checker |
| Docs stored in the compiled artefact and reused by REPL, editor hover, doctests and the docs site | Elixir (EEP 48 docs chunk in `.beam`) | Compiled modules |

The cost Racket names: "Macro authors must cooperate; the language must define these properties" ([Racket tooling, options](../languages/racket/tooling.md#options-this-suggests)).

### 2.16 Languages as libraries (`#lang`)

New with Batch B. In Racket a module's first line selects its parser and initial bindings, so a language is a library that other modules import, and tools ask the language how to treat it. A language answers `get-info` queries for its colorer, indenter and toolbar buttons, so DrRacket supports Scribble, Rhombus and the teaching languages without hard-coding them; racket-langserver works with reduced support for Rhombus and Scribble; Racket 9.1 specialized documentation navigation per language family ([Racket tooling §3](../languages/racket/tooling.md#3-drracket-check-syntax-and-the-macro-stepper), [metaprogramming §7](../languages/racket/metaprogramming.md#7-languages-lang-readers-and-interposition-points)).

```racket
#lang scribble/base
@(define (get-name) "Self-Describing Document")
@title[(get-name)]
The title of this document is ``@(get-name).''
```
(real, Racket Guide §17.3.5: documentation is a `#lang` whose body builds a document value)

| Packaging of a language or DSL | Source | Tool support |
| --- | --- | --- |
| `#lang` line: reader + initial bindings; tools query the language (`get-info`) | Racket (Typed Racket, Rosette, Rhombus, Scribble, teaching languages) | One IDE analysis for every language that preserves binding provenance |
| Literate source formats checked by the compiler | Agda (`.lagda.md/.tex/.rst/.org/.typ/.tree`), Idris 2 (`.lidr`, Markdown, Org, Typst, Djot) | Docs and papers whose code type-checks |
| DSL checker plugged into the core by typed splices | F* (Pulse) | Shares F*'s IDE protocol; `show_proof_state` |
| A second language forking the first's tools | OxCaml, Verus ([§3](#one-compiler-vs-many-tools)) | Patched merlin, forked rust-analyzer |
| Embedded languages in sigils, formatted by formatter **plugins** | Elixir (HEEx's formatter is a plugin; `.formatter.exs` imports `locals_without_parens` from dependencies so DSL macros format without parentheses) | Formatter and DSLs evolve together |
| A second language generated by a dynamic meta-language that shares its scope | Terra (Lua stages Terra) | Lua tooling partly works; "nothing understands Terra types" |

The Racket page lists the cost of the protocol: "A tool protocol to version." (Analysis:) this is the tooling side of [open question 15](../design.md#open-question-15-native-constructs-or-libraries) (native constructs or libraries): `#lang` is the one input in which a library-defined language gets editor, documentation and binding tools without forking them.

### 2.17 Artifact stores: closures, roots and rollback

New with Batch C. The codebase stores in [§2.1](#21-source-of-truth-files-vs-store) hold *definitions*; the Nix store holds *results*: immutable build outputs and source trees, each named by a hash, each carrying its references to other store paths ([Nix store](../languages/nix/store.md)). Two invariants carry the design **(real, Nix manual)**: "Once created, they do not change nor can any store object they reference be changed", and "A store can only contain a store object if it also contains all the store objects it refers to." A **closure** (an object plus everything it transitively references) copied to another machine is a complete deployment of that program.

A build step is a **derivation**: an executable, arguments, environment and inputs, written as data before anything runs **(real, Nix manual, "Import From Derivation")**:

```nix
derivation {
  name = "hello";
  builder = "/bin/sh";
  args = [ "-c" "echo -n hello > $out" ];
  system = builtins.currentSystem;
}
```

```
evaluate  ──instantiate──▶  /nix/store/348q…-hello.drv   (a store object, text)
                                   │ realise (build in sandbox)
                                   ▼
                            /nix/store/<hash>-hello      (the output, contents "hello")
```

Because an input-addressed path is known before building, a client asks a **binary cache** whether it has it and downloads instead of building. Each entry is a signed `.narinfo` **(real, narinfo example, abridged)**:

```
StorePath: /nix/store/n5wkd9frr45pa74if5gpz9j7mifg27fh-foo
NarHash: sha256:09ymwqf5i9q7d4dm7x4pjjcqqj0qrcp5lnznbh42gfsci5hcbqqm
References: g1w7hy3qg1w7hy3qg1w7hy3qg1w7hy3q-bar n5wkd9frr45pa74if5gpz9j7mifg27fh-foo
Deriver: g1w7hy3qg1w7hy3qg1w7hy3qg1w7hy3q-bar.drv
Sig: asdf:AAAA…==
```

The manual is direct about what the signature means **(real, `store/build-trace.md`)**: "there is no way to audit a build trace entry except for by performing the build again from scratch … the decision of whether to trust a counterparty's build trace is a fundamentally subject policy choice." Content addressing lets anyone check that bytes match a name; it does not check that a recipe produced them.

References are not declared: after a build, Nix **scans the output bytes for the hashes of its inputs**, a conservative scan like a C garbage collector's. Garbage collection is reachability from roots (`gcroots/`, profiles, `result` links), and a profile switch or rollback is one symlink swap **(real, Nix manual, "Profiles")**:

```console
$ ls -l /nix/var/nix/profiles/
lrwxrwxrwx  1 eelco ... default-42-link -> /nix/store/0c1p5z4kda11...-user-env
lrwxrwxrwx  1 eelco ... default-43-link -> /nix/store/3aw2pdyx2jfc...-user-env
lrwxrwxrwx  1 eelco ... default -> default-43-link
$ nix-env --rollback
```

Reproducibility is measured, not enforced:

| Measurement | Result (as reported on [Nix store §5](../languages/nix/store.md#reproducibility-evidence)) |
| --- | --- |
| Two builds of 485 derivations (2010) | 3.4% of regular files differed, almost all timestamps; "only 42 (or 0.03%) had different file sizes" |
| 709,816 rebuilds of 17 Nixpkgs snapshots, 2017–2023 (MSR 2025) | Bitwise reproducibility "between 69 and 91% with an upward trend"; rebuildability "over 99%" |
| Journal extension, 2015–2024 | Peak 93% bitwise (secondary report; not read) |
| Minimal ISO closure, 2026-09-24 | 781 paths: 776 / 1 / 4 (columns unlabelled on the source page) |

How the Nix store compares with the codebase stores and with Alchemy's engine:

| | Nix store | Unison / Ship / Blood stores | Alchemy engine ([AGENTS.md](../../../AGENTS.md)) |
| --- | --- | --- | --- |
| Unit | Store object: an immutable build output or source tree + its references | One definition | Resource: identity + props + attributes |
| Identity | Hash of the recipe (input-addressed) or of the bytes (content-addressed) | Hash of the definition (Unison), stable id + hash ladder (Ship), hash + lineage (Blood) | Logical ID + instance ID; physical name |
| Dependencies | Found by scanning output bytes | Hashes inside the definition | Outputs passed as inputs; bindings |
| Change | A new object; the old one stays until GC | A new hash; names move | Update in place or replace |
| Incrementality | Per build step; any changed input renames everything downstream | Per definition, with signature-level cutoff (Ship, Blood) | Per resource diff |
| Deletion | GC from roots | Kept (Unison append-only) | Explicit, idempotent delete |
| Drift | Impossible by construction | Not applicable (code) | Expected; `read` observes it |
| Rollback | Switch a symlink to an older generation | `reflog`, `reset`, `undo` (Unison) | Re-apply old props; data may not come back |
| Trust | Signatures from trusted keys; a large root daemon | Whatever checked the definition (a compiler, a kernel) | Cloud APIs |

The table's last column is from the Nix page's [placement against Alchemy](../languages/nix/store.md#placement-against-alchemy); the middle column is this document's (analysis). The Nix page's reading: Nix has the immutable-artefact half and lacks the stateful-resource half; Alchemy is the reverse. The NixOS paper states what the store cannot express **(real, JFP §6.2)**: "NixOS does not have any mechanism to deal directly with mutable state … the running of a system (as opposed to the configuration) is inherently stateful." Tools that deploy cloud resources from Nix bring their own state: NixOps (a state file, "not recommended for new projects"), NixOps4 (unreleased; "Protocol v0 lacks plan and read operations", third-party README), Terranix (Terraform's state), while Colmena and deploy-rs push closures to existing hosts. deploy-rs's **magic rollback** reverts a host that cannot be reached within `confirmTimeout` after activation, which works because the previous generation is still on disk; "Nothing equivalent exists for a deleted S3 bucket."

| Option the store suggests | Cost stated on the Nix pages |
| --- | --- |
| A content-addressed artefact store with closures, roots and GC for build and deploy outputs (Lambda bundles, Worker scripts, container images) | A daemon, disk use, a trust model for builders |
| References tracked in types rather than found by scanning (string context does it at run time in Nix) | A staged type system |
| Later-stage values as typed placeholders in the plan (`drv^out` deriving paths; Alchemy's `Output<T>`) | Some generators move to separate steps; dynamic derivations make resolution "not guaranteed to terminate" |
| Tests as store objects keyed by their closure ([NixOS VM tests](../languages/nix/verification.md#2-nixos-vm-tests)) | Hermetic test environments |
| Deploy verdicts that record which trust they rely on (signature vs content hash), as proof verdicts record axioms | — (a question on the [Nix overview](../languages/nix/assessment.md#questions-it-raises)) |

(Analysis:) for the open questions this page feeds, Nix separates two things design §13 currently treats as one: the store of *code* (where Unison, Ship and Blood put definitions and their checks) and the store of *built artefacts* (where a shipped closure, a bundle or a test verdict lives). A content-addressed definition store gives early cutoff and renames; an artefact store gives substitution, closures and rollback. The Nix page's first question asks whether one structure could hold both kinds of entry plus identity-named resources with a reconciler, or whether they stay separate systems with a typed bridge ([Nix overview, questions](../languages/nix/assessment.md#questions-it-raises)).

### 2.18 Effect signatures as a supply-chain gate

New with Batch C. Flix compiles every dependency from source inside a **security context**, and records the type-and-effect signature of every public function a dependency exposes, so that a dependency that starts doing more than it did fails the build ([Flix tooling](../languages/flix/tooling.md#packages-security-contexts-and-effect-locks), [effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)).

```toml
# Flix (real, book "Using dependencies"): each dependency is mounted under a consumer-chosen name, with a context
[dependencies]
"github:flix/museum-giftshop" = { version = "2.0.2", mount = "giftshop" }
"github:flix/museum"          = { version = "4.0.0", mount = "museum", security = "unrestricted" }
```

| Security Context | Java Interop | Unchecked Casts | The `IO` Effect |
| --- | --- | --- | --- |
| `paranoid` | Forbidden | Forbidden | Forbidden |
| `plain` (default) | Forbidden | Forbidden | Allowed |
| `unrestricted` | Allowed | Allowed | Allowed |

(real, book "Trusting dependencies"). The claim it rests on: "a package that cannot reach Java, and cannot cast its way around the type system, can only do what its types and effects say it does". Contexts are transitive and the most restrictive request wins. `eff-lock` writes a hash per dependency function, and `eff-check` compares **(real, book "Locking effects")**:

```toml
[packages."github:flix/museum-clerk".defs]
"Clerk.welcomeVisitor" = "sha256:527d67f451945e784feca592a8e17b91f2a5152039171ce326efbdd200a01015"
```

```
            ~~ Signatures have changed! ~~

These declarations are not the ones that were locked. A dependency may now
be able to do things it could not do when you locked it.

  github:flix/museum-giftshop:
    Giftshop.buyGift
      def buyGift(): Unit \ IO

Do not build or run this project until you know why.
```

Two locks with two jobs: "The `packages.lock` file … catches a version whose files are no longer the ones we downloaded. The [`effects.lock`] catches a version that does more than the one we took on." The research write-up (OOPSLA 2026) reportedly evaluates the design against a corpus of real attacks and reports 48 of 51 as preventable; the Flix pages could not download it, so the figure is unverified.

| Mechanism | Source | What it bounds | Checked by |
| --- | --- | --- | --- |
| Effect signatures hashed per dependency function; security contexts close the escape hatches | Flix | What a dependency's code may do, as its types say | The type checker + `eff-check` |
| Capabilities and FFI symbols granted per dependency in the manifest | Blood `package.blood` | Which capabilities a package may use | The compiler |
| Macros, build plugins and manifests sandboxed | Swift | What build-time code may do | The sandbox |
| Audits recorded against named criteria | Rust `cargo-vet` | Human review, shared between organisations | Policy |
| Policy sets compared per request type | Cedar Analysis | Permissions of a policy, not of code | SMT |
| A build that may reference only declared outputs | Nix `allowedReferences` | The runtime closure of an output | Reference scan |

The Flix page's own limit: "What is missing for IAM is resource granularity: `FileRead` does not say which files, and the allow-list middleware that does is a run-time check outside the type." It also holds only while the escape hatches stay shut (no Java interop, no unchecked casts), and the lock does not cover Maven or URL JARs. (Analysis:) design §13.3's floated `!widened (iam _)` gate needs the same three parts at deploy time: a record of what each runtime closure may do, derived from its types; a committed copy to diff against; and a rule that nothing outside the types can add to it. Flix shows all three at the package boundary.

### 2.19 Live systems: hot reload, remote shells, notebooks

New with Batch C. The rest of this document assumes that code is changed in a repository and then deployed. Elixir and Julia also change code inside a running system, and both had to define what happens to code already running.

On the BEAM a module has at most two versions in memory **(real, OTP reference manual)**: "Both old and current code are valid, and can be evaluated concurrently. Fully qualified function calls always refer to current code." A production release carries a remote shell into the running node:

```console
$ _build/prod/rel/kv/bin/kv remote
$ bin/kv rpc "IO.inspect(Node.list())"
```

(sketch, after the Mix "Releases" guide.) From that shell an operator can inspect processes, trace calls, or compile and load a fixed module ([Elixir tooling §7](../languages/elixir/tooling.md#7-iex-and-remote-shells)). Mix nevertheless declines hot *upgrades* of releases: "they are very complicated to perform in practice, as they require careful coding of your processes and applications as well as extensive testing" ([Elixir runtime §6](../languages/elixir/runtime.md#6-hot-code-loading)). Hot loading survives for development (IEx `recompile`, the Phoenix code reloader), emergency patches, and pushing modules to other nodes (Livebook, FLAME's `code_sync`).

Julia's **Revise.jl** re-evaluates changed definitions in a long-lived REPL session, so loaded data and compiled code survive edits. **World age** makes this well defined: new methods become visible at the next top-level statement, and compiled code records the range of worlds it is valid in ([Julia tooling §5](../languages/julia/tooling.md#5-the-repl-and-revise), [runtime §4](../languages/julia/runtime.md#4-invalidation-and-world-age-in-the-compiler)). The same mechanism invalidates cached native code when a new method changes a dispatch the code relied on.

| Mechanism | Source | What happens to running code | Cost |
| --- | --- | --- | --- |
| Two module versions, switch on fully qualified call, purge on a third load; `code_change/3` migrates process state | Erlang/OTP (under Elixir) | Keeps running the old version until it makes a qualified call | Processes "may have both old and new messages temporarily mixed"; Mix releases do not support it |
| Remote shell into a production node (`bin/<app> remote`, `rpc`) | Elixir releases | Full Elixir session inside the node | Full trust; distribution cookies are secrets |
| Notebook attached to a running node | Livebook (not read in depth) | Cells run in a BEAM node | — |
| Revise: re-evaluate changed definitions; world age orders visibility | Julia | Sees new methods at the next top-level statement; struct redefinition (1.12) leaves old instances on the old type | "Method too new" errors; `invokelatest` |
| Reactive notebooks | Julia Pluto.jl, IJulia | — | — |
| Watch expressions cached by hash | Unison (existing, [§4 #24](#4-ideas-available-to-us)) | Recomputed when a dependency's hash changes | Pure only |
| Profiles and generations; magic rollback | Nix, deploy-rs ([§2.17](#217-artifact-stores-closures-roots-and-rollback)) | Nothing changes in place: a new closure is activated | Activation scripts handle state imperatively |

(Analysis:) Nix and the BEAM sit at opposite ends: Nix never changes anything in place and makes rollback a pointer swap; the BEAM changes a module in place and leaves the migration of state to hand-written code. Julia's world age is the one *rule* in the set for when new code becomes visible to running code, and the Julia page asks whether it is the right model for a deploy stage that defines behaviour which run-time code must then see as a fixed snapshot ([Julia overview, questions](../languages/julia/assessment.md#questions-it-raises)).

---

## 3. Tensions

### Store vs git, GitHub, editors, agents

| Pull toward the store | Pull toward files |
| --- | --- |
| Free renames, per-definition merges, never-broken codebase (Unison) | Editors, grep, GitHub review and agents "work as they are" (Unison's own table) |
| Gates over structural diffs in O(changed defs) (Ship) | Ship documents no git integration; edits outside its tools: unknown (OQ 18) |
| Derived code cached per definition hashes (Blood) | Unison loses comments and re-prints source |
| Lineages keep identity across renames (Blood) | Blood itself keeps files as the editing surface and installs a git merge driver rather than replace git; the price is a store that can fall behind the files |
| Agents via MCP/transcripts (Unison) | Rattle and Bend run agent loops entirely on plain files + one command |
| — | Changed with Batch A: all ten new languages are file-based, including the two with the most mature tooling (Rust, Swift); the best agent results in the batch (Rust repair loops, Move and SPARK provers) come from files plus a precise checker, not from a store |
| Rocq and Dafny name a content-addressed cache as what they lack ("do not give early cutoff by signature or a shared cache"; "every project at scale rebuilt one"); Hoogle-style search by type is natural over a store of elaborated types (Haskell page, analysis) | Changed with Batch B: the ten are file-based too, and the largest agent-written verified artefacts in the set (F*'s GC and TLS, AlgoStar) were produced on files through an IDE protocol wrapped as MCP |
| Nix shows a content-addressed store paying off at scale (binary caches: "most users never build"; atomic rollback); its own tooling page lists content-addressing definitions as the missing next step; Julia's invalidation is a cache hazard closed definitions avoid (Julia page, analysis) | Changed with Batch C: all nine keep source in files and git; Nix put its store *beside* git (sources enter it as whole trees) rather than replacing git, which is the shape Blood also chose |

### Hash identity vs stable ids vs durable data

```
Unison  hash-only terms  → had to add: unique GUIDs, ServiceName, OrderedTable.named "users-v2"
Ship    @id survives edits; (pin-id …) on merge
Rattle  path-hash ids; collisions must never merge two things
Blood   content hash + lineage from day one; a store is tied to the compiler that wrote it ("store vintage")
Wing    construct path = Terraform id; moving a resource in the tree can rename its state key (#901)
Move    (address, module name); stored layouts frozen after publish; enums grow only at the end
SPARK   proof settings keyed by Ada path + profile; renaming orphans the rule, the VC-keyed cache survives
Nix     store path = hash of recipe or bytes; an edit is a new path; continuity lives in profiles and attribute paths
Julia   package UUID (stable across versions) + git tree hash (per version)
BEAM    a shipped closure names its module by MD5 of the whole .beam; any edit to the module breaks old closures
Alchemy Logical ID ≈ @id ; diff compares content/closure hashes (design §13.1)
```

A stored `Value` in Unison carries no type, so data written under one type hash can't be checked after the type changes. Move is the counter-example on the durable-data half, with code identified by name rather than hash: the deploy target refuses an upgrade that changes a stored struct's fields, and Sui code that must change its state's shape carries an explicit version field and a `migrate` function ([Move storage](../languages/move/storage.md#upgrades-and-compatibility)). (Move's memory page makes the same point against [perspectives/overview](./overview.md).) Changed with Batch C: Julia's UUID-plus-tree-hash is the stable-id-plus-hash pattern at package granularity, and Nix is the pure hash-only pattern at scale, with the consequence Unison met: the store cannot say "the same thing, edited", so profiles, attribute paths and `system.stateVersion` carry continuity outside it ([Nix store §9](../languages/nix/store.md#mutable-state)).

### Cache speed vs trust

| Cache | Stated risk |
| --- | --- |
| AnTT SHA-256 group cache | "the cache is its weakest part": 21 of 591 wrong yeses came through it; "no state in which a check uses the cache and has the kernel check every cached item again" |
| Lean | `debug.skipKernelTC` + `addDecl` admits `False`; only external replay rejects it |
| Bend | Default checker "has no proof and may have bugs"; second checker caught proofs of `Empty` |
| Blood | A store's "stored definitions and hashes may not mean the same thing" under another compiler; cached test passes are untrusted until a whole run passes ("no pass is trusted until that run passes too"); mitigation: rebuild the store from source |
| SPARK | No proof object and no independent checker: "a VC is accepted when any configured prover says 'valid'", and several provers "do not cross-check one another: the first 'valid' wins". The cache admits only conclusive results and drops them when limits are raised ([SPARK verification §14](../languages/spark/verification.md#14-the-trusted-base-and-the-assumptions-list)) |
| ATS (bats) | Caches "only passing runs … so a hit never lets through what a cold build rejects": a stated cache-soundness rule (third party) |
| Move | The source compiler is outside the trusted base, the on-chain bytecode verifier inside it; "verifier bugs are critical" (Move overview) |
| F* | `.checked` files keyed on source digest and a cache version, not the compiler binary; before the 2026 format change "a stale artifact **segfaults** the compiler rather than failing to load". Hints (cached unsat cores) were removed for churn |
| Dafny | The CLI has no cache, so it cannot be wrong, but every run re-verifies; the IDE's per-symbol cache shows "stale" gutter icons; a `.doo` records that its contents were verified, with which options, and refuses other versions |
| Rocq | `.vo` files carry dependency digests, but the critical-bugs list includes "deserialization of .vo data not properly checked" ("arbitrary code execution on crafted .vo files", fixed 8.19) and "rocqchk trusts the serialized VM bytecode segment" ([Rocq verification](../languages/rocq/verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)) |
| Nix | A substitute is accepted on a trusted key's signature, and a build trace can be audited only "by performing the build again from scratch"; a non-deterministic build can put two different outputs for one derivation into one closure (RFC 62's "two-glibc issue"); the root daemon is "a large trusted base, unlike a small kernel", with 2026 privilege-escalation fixes; a self-reference hash collision went unfixed until 2.35 |
| Julia | Cached native code is reused only if the method table at load matches the one at compile time; otherwise it is invalidated and recompiled, "to ensure that execution semantics remain the same regardless of if a package was precompiled" |
| Flix | `packages.lock` refuses changed files and `effects.lock` refuses widened signatures; neither covers Maven or URL JARs |
| Recommended mitigation | AnTT: empty cache + `antt-core --show`; Lean: `lake comparator`; Bend: `--verdict`; Move inference paper: "a fresh checker process outside the agent's workspace"; SPARK: replay from session files or manifests with step budgets; Rocq: `rocqchk` re-checks `.vo` files without the elaborator, tactics or plugins; Nix: rebuild and compare (`--check`, the reproducibility reports) |

(Analysis:) Rocq's entries add a case the other rows do not: a compiled artefact read back from disk is itself an input to trust, so a shared or remote proof cache is an attack surface as well as a soundness risk. Changed with Batch C: Nix is the largest deployed instance of exactly that, and its manual's answer is that trusting someone else's build is "a fundamentally subject policy choice"; content addressing narrows the claim to "these bytes are named by this hash", not "this recipe produces these bytes" ([Nix verification](../languages/nix/verification.md)).

### Hermeticity vs convenience

| Hermetic | Convenient |
| --- | --- |
| Zig comptime can't read the environment; IO only in `build.zig`; `--cache-poison` | `build.zig` itself does IO, runs tools, fetches packages |
| Unison: only pure watches/tests cached; `test` sandboxed | IO tests run every time |
| C#: generators additive, deterministic, unordered, can't see each other | `partial` stubs everywhere |
| Ship `closure_hash` includes comptime file reads | Must track every read |
| Blood derivers and `const` run with no `needs` (and `const` with no allocation), under step budgets | No IO at check time at all: a schema can't be read from a file or URL |
| Swift macros and build plugins run sandboxed, without file or network access, seeing only the macro's syntax | Rust `build.rs` and proc macros run "the same resources that the compiler has", unsandboxed, on every developer machine, CI runner and IDE (rust-analyzer expands them when a project is opened) |
| Racket: each module expansion gets fresh compile-time module instances and compile-time internal effects are discarded (the "separate compilation guarantee"), so builds are reproducible | Racket compile-time code may still do I/O; the Racket page lists "arbitrary, unbounded, I/O-capable compile-time code" under options to leave; GHC Template Haskell likewise runs in GHCi's interpreter and forces object code for every import |
| Third-party mitigations (`watt` proc macros as interpreted Wasm, builds in containers) | Rust's supply chain answers mostly with policy and audit tools (`cargo-vet`, `cargo-deny`, planned quarantine) because the build itself is not sandboxed |
| Nix builds run sandboxed: inputs' closure only, cleared environment (`HOME=/homeless-shelter`), loopback network; flake evaluation pure by default | **Fixed-output derivations** get the network, as "carefully controlled impurity": only bytes matching a hash written in advance flow downstream; import-from-derivation (evaluation waiting on a build) is discouraged and being replaced by dynamic derivations |
| CUE evaluation is hermetic; effects live in a separate tooling layer (`_tool.cue` tasks run by `cue cmd`) | That layer may `exec.Run`, `file.Read` and `http.Do`, scheduled by data dependency |
| Flix runs no user code at compile time (no macros, no compile-time execution) | Building an `unrestricted` dependency "can by itself expose us to a supply-chain attack" (presumably through its Maven/JAR dependencies, the Flix page's reading) |
| — | Elixir module bodies and macros run arbitrary code at compile time (a module body *is* compile-time code); Julia `@generated` functions must be pure "by contract", enforced only partly |

### One compiler vs many tools

TS today: `tsc`, `tsgo`, `tsrs`, oxc (in the verifier), oxlint, a docs generator on `tsrs/ast`, and a provider linter, because "the checker has no API the tools can share". Scala and Ship put one typed tree (TASTy, Tree) under compiler, IDE and tools. Wing gets the same effect by shipping one artifact: `wing lsp` loads the compiler's own `wingc.wasm`, so editor and build diagnostics cannot diverge ([Wing tooling §2](../languages/wing/tooling.md#2-editor-support)). Blood puts check, lint, structural find-and-replace, codemods, tests, benchmarks, profiling, packages and git integration in one self-hosted `blood` binary, but ships no language server ([Blood tooling](../languages/blood/tooling.md#cli-commands-seen)).

Changed with Batch A: the batch adds both ends. Koka's one binary is compiler, build tool, REPL and language server; Effekt's `effekt` command likewise; Move's dialects each fold compile, test, prove, format, lint and publish into one CLI; Swift ships compiler, SwiftPM, formatter, LSP, test library, DocC and LLDB as one toolchain (cost: "release coupling"). At the other end, a language that extends another must fork every tool that reads its trees: OxCaml patches merlin, ocaml-lsp-server, ocamlformat, odoc, js_of_ocaml and more in its own opam repository and vendors merlin into the compiler; Verus forks rust-analyzer and tells users to disable the original; the ox9 notes warn that if the repositories are listed in the wrong order "the upstream merlin, ocamlformat and ppxlib would win" ([OxCaml tooling](../languages/oxcaml/tooling.md#install)). Rust's rust-analyzer keeps its own front end beside rustc, and the two contend for one build-directory lock.

Changed with Batch B: the batch shows the cost of editor tools that live outside the compiler, and one way to avoid it. HLS and Liquid Haskell link against GHC internals, so "each GHC release needs an HLS release" and Liquid Haskell tags its releases per GHC version; Idris 2's LSP is a community project "tested only against the compiler commit in its submodule"; the Agda Language Server supports "at most 3 versions of Agda at a single time"; Rocq's front ends split between an XML protocol and LSP for historical reasons; P has no language server at all. At the other end, F* serves every editor *and* its MCP server from one `--ide` protocol in the compiler, Agda 2.8 embedded the Emacs mode in the `agda` binary, and racket-langserver reuses DrRacket's public APIs so the two cannot disagree on bindings.

Changed with Batch C: the one-binary end gains three members. Flix's `flix.jar` is compiler, build tool, package manager, test runner, formatter, documentation generator, REPL and language server ("always a 1:1 correspondence between the Flix language and what is reported in the editor"; cost: a large JVM process with slow startup). CUE's `cue` is evaluator, validator, converter, formatter, refactoring tool, module client, workflow runner and LSP (its page lists "One binary that is also the only implementation" under options to leave: no independent checker). Elixir ships Mix, ExUnit, the formatter and IEx in the language repository, and its 1.18 compiler lock and listener protocol exist so that editor, REPL and web server share one build rather than three. PureScript shows a different way to keep many tools consistent: the compiler emits a **documented, versioned core IR** (CoreFn, JSON) that is part of the language's semantic-versioning surface, and an optimising backend plus Erlang, Chez Scheme, Lua and Go/C++ backends consume it with no compiler changes, while the compiler's Haskell library API stays explicitly unstable; its CST is likewise a public library on which the formatter is built ([PureScript runtime §2](../languages/purescript/runtime.md#2-pipeline-and-irs), [§8](../languages/purescript/runtime.md#8-alternative-backends)). The cost the PureScript page records: CoreFn is untyped, so backends re-derive invariants. At the other end again, Julia's static analysers and language server (JET, JETLS) are built on compiler internals that "change every minor release", and Expert, Elixir's official server, is still alpha after three community servers.

### A company-backed toolchain vs continuity

Added with Wing, the only input whose sponsoring company has closed. Its tooling was the strongest part of the language (CLI, simulator, Console, two-target tests), and much of it depended on the company.

| Date | Event (as the Wing pages state it) |
| --- | --- |
| 2025-02-03 | Last GitHub release, `v0.85.49` |
| 2025-04-09 | "Saying Goodbye": Wing Cloud shuts down; the post gives no plan for the language |
| 2025-04 → 2026-08 | One commit (2025-10-28: the Console no longer requires sign-in) |
| 2026-08-31 → 2026-10-07 | Community Fix Sprints 1 and 2 by the original author: ~30 bug-fix commits, npm `0.85.50`/`0.85.51`, no maintenance commitment |

| Tool | What the closure left |
| --- | --- |
| Compiler, SDK, simulator | MIT; still compile; 880 open issues |
| Wing Console | Source-available ("you can't use it for commercial purposes"); sign-in required until 2025-10 |
| Console "Expose" tunnels | Depend on a Wing Cloud endpoint; availability after the shutdown not checked |
| Playground, interactive tutorial | Linked from the docs; state after the shutdown not checked |

Sources: [Wing overview, Status](../languages/wing/assessment.md#status-as-of-2026-12-20), [Wing tooling §4](../languages/wing/tooling.md#4-the-wing-console), [§6](../languages/wing/tooling.md#6-documentation-and-learning-material).

Changed with Batch A: Wing is no longer the only continuity data point. Batch A spans the range from foundation- and company-backed toolchains to single-author projects, and the small ones are the ones carrying the ideas this research wants most (row-typed effects, capabilities, mutable value semantics, dependent and linear types together).

| Language | Who carries it (as the pages state) | What happened to the tooling |
| --- | --- | --- |
| Rust | Rust Project teams under a Leadership Council; the Rust Foundation funds maintainers | Cargo, rustup, rust-analyzer, Clippy, rustfmt, rustdoc all official; 2026 goals funded per area |
| Swift | Apple origin; Core Team + steering groups; open evolution | One toolchain; VS Code extension moved to Open VSX in 6.4 |
| OxCaml | Jane Street ("Jane Street's production compiler, as well as a laboratory for experiments") | ~600 patched packages kept in step; extensions migrate upstream over time |
| SPARK | AdaCore, with Capgemini and Inria | Commercial yearly releases; community builds lag ("intermediate commit") |
| Move | Two vendors (Aptos Labs, Mysten Labs) after Diem shut down in 2022; the original repository inactive since May 2024 | Two diverging CLIs, provers and editions; a community plugin left behind by the 2024 edition |
| Koka | Microsoft Research, with academic co-authors | Research cadence; no packages "after six years of v2/v3" |
| Effekt | University of Tübingen group | Weekly releases; Nix community build substitutes for a registry |
| Hylo | "One principal compiler author plus one or two regular contributors" (velocity data: 577 / 204 commits to the two main authors) | Rewrite since 2024 is behind the old compiler on strings, closures, collections; a stated goal list, not measurements |
| ATS | One maintainer (Hongwei Xi) | ATS2 frozen since 2020; ATS3 installed as prebuilt JS compilers run under Node; the most active 2026 tooling is a third-party, apparently agent-written package manager (bats, 0 stars) |
| Vale | One author, with sponsors (paused 2024) | Archived ("Vale is archived and no longer being worked on"); last release 2022; restarted as Valen in 2026, which needs a patched `rustc` bootstrapped by hand |

Two readings recorded on the pages: Vale's restart was driven by ecosystem access, not by its memory model ("Anyone trying to make a new mainstream language is completely insane, unless they're backed by a large corporation", the author in 2024, [Vale overview](../languages/vale/assessment.md#trajectory-and-why-it-stopped)); and ATS3's author names the learning curve, caused largely by error reporting, as ATS2's biggest problem ([§2.12](#212-diagnostics-as-an-interface)). (Analysis:) in this batch, tooling that outlived its authors' attention came from organisations; tooling from one or two people stalled or was rewritten.

Changed with Batch B: the batch adds governance forms the earlier inputs lacked, and one counter-example to "organisations keep tooling alive".

| Language | Who carries it (as the pages state) | What happened to the tooling |
| --- | --- | --- |
| Rocq | Core Team, an elected Project Leader, a funding Consortium whose members "get a voice in the evolution of Rocq" (Governance v1.0, 2026) | Twice-yearly releases; ~80 projects kept compiling by the prover's CI; the curated Platform lags by months |
| Haskell | GHC as a community project with full-time developers at companies, Haskell Foundation; steering committee for proposals, Core Libraries Committee for `base` | Separately governed tools (GHCup, Cabal, Stack, HLS, Hoogle); first LTS series |
| TLA+ | TLA+ Foundation (Linux Foundation); Apalache moved there after its company funding (2020–2024) | Toolbox abandoned for a VS Code extension; 2026 wave of independent checkers; FuzzTLA funded by the Foundation |
| Racket | PLT researchers at several universities; the Racket Programming Language Foundation | Quarterly releases since 1995 (as PLT Scheme); stable backwards-compatibility culture |
| F* | Microsoft Research with Inria and others | Weekly releases; the language team ships the agent plugin; old releases unmaintained |
| Cedar | AWS; CNCF Sandbox since 2025 | Formal model and DRT in the release gate; hosted form (Amazon Verified Permissions) |
| P | AWS ("a strategic open source project") | Backends retired (PSym, Stately); PeasyAI added; no LSP |
| Dafny | Created at Microsoft Research; maintained mostly by AWS's Automated Reasoning Group | **No release in 2026**; commits near zero for most of 2026, then a December burst; the page lists "a project whose release cadence depends on one company's priorities" under options to leave |
| Agda | Academic community (Chalmers, Gothenburg, TU Delft, Stockholm, …) | Yearly majors with breaking changes; ALS moved under the `agda` organisation |
| Idris 2 | "Primarily a research project, led by Edwin Brady"; volunteers (106 contributors) | Roughly yearly releases; community LSP and package manager (pack); a new core (Yaffle) in a separate repository |

(Analysis:) Dafny is the case Batch A's reading did not cover: a mature, company-maintained toolchain whose activity fell sharply when the company's priorities moved (AWS's Cedar model had already moved from Dafny to Lean in 2023–2024, per the Dafny and Cedar pages). Foundation and consortium governance (Rocq, TLA+, Haskell, Racket) is where long-lived tooling sits in this batch.

Changed with Batch C: four more small or research-paced projects, two company-backed ones, and the first case of a foundation-governed toolchain splitting into competing implementations.

| Language | Who carries it (as the pages state) | What happened to the tooling |
| --- | --- | --- |
| Ur/Web | One author (Adam Chlipala); now the substrate of his company, Nectry | Last release 2020; ~20 outside PRs (2024–2026) unmerged; removed from Debian since 2019 while the homepage still lists it; no package manager, formatter, test runner or REPL ("frozen upstream and evolving, if at all, inside a company") |
| Links | University of Edinburgh research group, grant-funded | No release since 0.9.8 (2023-11); work continues on unmerged `eio` and `wasm` branches with an 815-line `HANDOVER.md`; Sphinx manual largely `TODO`, the wiki and papers are the real documentation |
| Terra | One active maintainer (Elliott Slaughter, also Regent's lead); Stanford origin | Maintained at low traffic for its main downstream user (Regent, Legion 26.12.0 shipped 2026-12-18); a written stability policy is "the project's strongest tooling artifact"; no package manager or editor support |
| PureScript | Volunteer core team; "a handful of contributors" in 2026 | 13 months between 0.15.15 and 0.15.16; a promised 0.16 not released; registry and Spago 1.x healthy; several ecosystem libraries quiet since 2022–2023; many error-documentation pages still templates |
| Flix | Aarhus-led academic group with named research funding | Fast and breaking: module system, package manager and effect system changed in Q4 2026; one JAR keeps the tools in step |
| Elixir | Core team + Dashbit; type system with CNRS; sponsors | Six-monthly minor releases, v1 forever; official LSP unified from three community servers, still alpha |
| Julia | Large community; JuliaHub as the main company | Yearly minors; juliaup, Pkg and registry mature; compiler-powered LSP experimental |
| CUE | CUE Labs (venture-backed, 2025) | First LTS (v0.18) and a company-built signed distribution that "will differ from CUE OSS as we backport fixes"; Dagger dropped its CUE SDK in 2023 because "the number one complaint from our early users was having to learn CUE" |
| Nix | NixOS Foundation; downstreams Determinate Nix (company) and Lix (community fork); Snix (rewrite) | Three implementations plus a rewrite disagree on flakes; Lix warns its relaxed flake inputs "may no longer be able to evaluate" elsewhere; Snix answers with an implementation-agnostic language test suite |

The Ur/Web page draws the lesson most directly: "the hard part Ur/Web solved (inference for record metaprogramming without proofs) did not decide adoption; the surrounding ergonomics did: where errors appear, what they mention, how code crosses tiers, and whether the language fits the ecosystem around it" ([Ur/Web tooling §8](../languages/urweb/tooling.md#8-why-it-stayed-niche-a-cautionary-account)). (Analysis:) Batch C qualifies the earlier readings in two ways. Terra is a one-maintainer project whose tooling did *not* stall, because it is kept for one demanding downstream user under a narrow written promise. And Nix shows that organisational backing does not prevent fragmentation: a feature left "experimental" for years became a point where implementations diverged. Single-implementation languages cannot split this way, but CUE's page lists "one binary that is also the only implementation" as a cost (no independent checker), and Snix's shared test suite is Nix's late substitute for the specification it never had.

### Fast everyday checker vs small kernel

Bend (`bend.ts` + Lean kernel), Rattle (elaborator + proved kernel), Lean (kernel + external kernels): fast path for every edit, slow path for the verdict of record. Which one a gate consults is a choice. SPARK and Move have only the fast path, made fast in different ways: SPARK by caching and per-subprogram scoping (`--limit-subp`) with no kernel behind it, Move by a prover "with response times comparable to type checkers and linters" (Move's 2026 paper) beside which both chains now have experimental Lean backends (Aptos "Verex", Sui Prover) ([Move overview](../languages/move/assessment.md#status-as-of-2026-12-20)).

Changed with Batch B: the batch fills in the range. Rocq has the de Bruijn arrangement in full: elaborator and tactics untrusted, a kernel, and `rocqchk` to re-check compiled files without the elaborator; its `-vos`/`-vok` split is a fast path in the build itself. F* moved in 2026 to "Core the only VC generator; elaborator, unifier, tactics untrusted", with Z3 still trusted. Dafny, Idris 2 and Agda have only the fast path (Agda's `--double-check` and Agda Core are work in progress). Cedar runs the two paths on different code: Lean proofs about a model, a fast Rust implementation, and differential tests joining them. TLA+/Quint lets one spec be sampled, model-checked or proved in Lean, each a separate command ([§2.7](#27-testing-workflows)). Changed with Batch C: none of the nine has a kernel or a second checker; CUE's page lists its single evaluator as having "no independent checker", and Nix's trusted base for artefacts is a root daemon plus signing keys ([§2.17](#217-artifact-stores-closures-roots-and-rollback)).

### Proof automation vs proof stability

New with Batch B ([§2.13](#213-proof-stability-solver-pinning-and-replay)).

| Pull toward SMT automation | Pull toward stable, explicit proofs |
| --- | --- |
| Dafny: most small obligations need no proof text; the easiest target for LLMs (82% vericoding) | Proof success "is a property of (formula, Z3 version, seed), not of the program"; AWS: deployment delays "up to 14 days"; the fix is more proof text (300 → 1,100 lines) |
| F*: "reordering the clauses in a conjunct … handled seamlessly, in the vast majority of cases" | Everest pinned Z3 4.8.5 for six years; hints removed for churn; HACL* frozen |
| Liquid Haskell: refinements inferred from qualifiers, ~2 lines of spec per function | Per-GHC-upgrade breakage; "no published study of SMT-version brittleness" |
| Cedar's Dafny model: authorizer lemmas with empty bodies | Cedar moved to Lean: meta-theory "proved less suitable for Dafny's automation", "highly detailed proofs are better" for "minimal maintenance" |

### Agent throughput vs specification review

New with Batch B. Agents now produce verified code faster than people can read what it was verified against. F*'s GC author: "Auditing specifications is the main bottleneck"; the calculator example: "about 4,500 lines of F* and Pulse code, but we do not need to inspect any of it". TLA+-Bench: a spec that passes TLC matches its gold behaviour 41% of the time. F*'s response is to make specifications small and typed (rubrics); Quint's is to spend human time on validation (reachability witnesses, broken fault assumptions); Dafny's benchmarks build auditors. (Analysis:) the reviewable artefact moves from proofs to laws, which is the split Bend and Rattle already draw by directory ([§2.9](#29-ai-agent-workflows-and-skills)).

### Stability vs speed of change

New with Batch A ([§2.11](#211-stability-editions-and-language-evolution)).

| Pull toward stability | Pull toward change |
| --- | --- |
| Rust: "you should never have to fear upgrading"; Crater over public crates; editions confine breaks to opt-in, "skin deep" changes | Features wait years on nightly (never type: 10 years, "5 failed stabilization attempts"); deep changes cannot go through an edition |
| Swift: modes and upcoming flags let a dependency graph mix old and new behaviour | Many dialects at once; docs lag; ownership took 2023–2026 and is unfinished |
| OxCaml: every OCaml program stays valid; erasable extensions can be stripped | "No promises" for the extensions themselves; mode polymorphism Alpha after years |
| Move: the chain refuses incompatible upgrades of published code | Two dialects diverge; Aptos 2.0 still broke previously accepted programs to fix a check |
| — | Koka, Effekt, Hylo, Vale, ATS: breaking changes in ordinary releases, which is how they iterate on research ideas |
| Rocq: prover developers patch ~80 downstream developments themselves (overlays) | A large CI budget and a 7-day social contract; plugin API unstable |
| Haskell: GR1, `base` stability tier, LTS compiler series | 132 extensions, several "Experimental" for years; three build tools |
| Racket: "could cause existing code to fail" named per release; opt-in for new behaviour | Old implementation (BC) kept alive |
| TLA+: language essentially unchanged since TLA+2 | Tooling replaced around it (Toolbox → VS Code; new checkers) |
| — | F* (weekly, big 2026 removals), Agda (breaks every major), Quint 0.x: proof bases freeze (HACL*) or migrate continuously |
| CUE: old modules keep old semantics by declared language version; experiments staged per file | Rapid 2026 change (functions, closedness, LTS) carried by "a lot of migration machinery" |
| Elixir: "no plans for a major v2"; a whole type system introduced as warnings | Type signatures still unshipped two years in; checks users can ignore |
| Terra: breakage only if loud; no 2.0 ever planned | RAII cannot land as a silent change |
| Nix: experimental labels allow breaking changes until stable | Flakes neither changed nor stabilised for six years; implementations diverged |
| — | Flix (0.x, breaking minors despite "One Language"), Links (breaking point releases), Ur/Web (no policy) |

For a content-addressed store the tension takes a different form (analysis): hashed definitions never change, so stability of old code is structural, but the compiler that interprets them still evolves; Blood's "store vintage" warning is the only place in the inputs where that cost has shown up. Changed with Batch B: the same cost shows up in file-based form wherever checked artefacts are kept. Agda writes interface files per compiler version (`_build/VERSION/`), Idris 2 versions its TTC format and lists which TTC versions each installed package has, Dafny's `.doo` refuses another Dafny version, and F*'s `.checked` files once segfaulted a mismatched compiler. Each chose to rebuild rather than reinterpret old artefacts. Changed with Batch C: CUE chose to *reinterpret*: its evaluator interprets each module at its declared language version, so the cost moves from rebuilding artefacts into an evaluator that "carries every historical semantics". Julia's package images are rechecked against the method table on load and recompiled when it differs, and Nix closures are tied to the store directory they were built for ("Relocation to a different store directory is not possible without a rebuild").

### Coarse build units vs fast rebuilds

New with Batch A. Rust measured what a coarse incremental unit costs users ([§2.3](#23-incremental-checking-and-early-cutoff)): rebuilds over ten seconds for most respondents, workspaces split into many crates for speed, and compile time cited by about 45% of those who left. Hylo cuts off at the module interface hash; the store-based inputs (Unison, Ship, Blood) cut off per definition. Effekt compiles the whole program every time (monomorphization across modules); its pages give no build-time figures. Batch B adds verification time to the same tension: Project Everest took about two hours on 24 threads, IronFleet six hours serially, and both projects built distributed verification to get feedback down to minutes ([§2.4](#24-build-systems-and-configuration)); P compiles the whole program, which its scale of models tolerates. Changed with Batch C: PureScript is the plainest case of a unit with no cutoff (any rebuilt dependency rebuilds its dependents), Elixir's macros turn ordinary references into compile-time edges that cascade, Julia trades build units for invalidation of cached code, and Ur/Web and Flix compile the whole program for optimisations (closure elimination, monomorphization, purity reflection) that a separate-compilation unit would forbid; Ur/Web compensates with a type-inference daemon and a `-tc` mode.

### Changing a running system vs replacing it

New with Batch C ([§2.19](#219-live-systems-hot-reload-remote-shells-notebooks)).

| Pull toward changing in place | Pull toward replacing |
| --- | --- |
| Elixir: a remote shell into production; load a fixed module without a restart; Livebook attached to a live node | Mix releases refuse hot upgrades; teams use blue/green, canary and rolling deploys |
| Julia: Revise keeps a session's data and compiled code across edits; world age defines visibility | Invalidation recompiles cached code; "method too new" errors |
| — | Nix: nothing changes in place; activation of a new closure, rollback by symlink, state handled by scripts and conventions |
| An agent attached to the running application (Tidewave, by its description) | Remote access needs full trust: "distribution cookies are secrets" |

---

## 4. Ideas available to us

Phrased as options; none is chosen.

| # | Option | Source |
| --- | --- | --- |
| 1 | Store as source of truth with SQLite, edits via a daemon over a socket | [Ship tooling](../languages/ship/tooling.md#where-the-code-lives-on-disk) |
| 2 | Files as the editing surface, with a definition store synced from them that owns branches, lineages, caches and signed bundles (what Blood shipped; its claimed per-project store modes are not visible) | [Blood tooling](../languages/blood/tooling.md#what-the-004-compiler-shows) |
| 3 | Files canonical, Salsa-style query engine with item-relative spans | [Rattle tooling](../languages/rattle/tooling.md#3-incremental-queries) |
| 4 | Names as pointers to hashes; append-only store; `reflog`/`undo` | [Unison tooling](../languages/unison/tooling.md#names-are-pointers-the-store-is-append-only) |
| 5 | Stable `@id` plus a three-stratum hash ladder, reified as values for tests | [Ship tooling](../languages/ship/tooling.md#the-hash-ladder) |
| 6 | Hash excludes names, docs, formatting; deps by hash; cycles as one unit | [Unison type-system](../languages/unison/type-system.md#what-goes-into-a-hash) |
| 7 | Signature hash (including contract) as early-cutoff barrier for checks and proofs | [Ship](../languages/ship/tooling.md#the-hash-ladder), [design §9.3](../design.md#93-caching-and-early-cutoff) |
| 8 | Opacity by default so unfolding doesn't defeat caches | [Rattle verification](../languages/rattle/verification.md#opacity-is-sealing) |
| 9 | Proof cache keyed by what each check read, not by file/imports | [Bend verification](../languages/bend2/verification.md#checker-speed-and-caching) |
| 10 | Verdict of record from an empty cache + proved kernel | [Rattle verification](../languages/rattle/verification.md#6-an-unusually-honest-soundness-record) |
| 11 | External kernel replay of agent proofs with permitted-axiom list | [Lean verification](../languages/lean4/verification.md#checking-proofs-you-did-not-write) |
| 12 | Type-preserving edits propagate; type-changing edits open a temp branch with a `todo` frontier | [Unison tooling](../languages/unison/tooling.md#how-updates-propagate) |
| 13 | Per-definition merge; formatting/import order cannot conflict | [Unison tooling](../languages/unison/tooling.md#projects-branches-merge-conflicts) |
| 14 | Verified squash: plan replayed and checked, fail closed | [Ship tooling](../languages/ship/tooling.md#verified-squash-merges) |
| 15 | Gates as code over structural diff queries, additive per topic, CLI preview | [Ship tooling](../languages/ship/tooling.md#topics-and-diff-gates) |
| 16 | `#todo` contract stubs that type-check, trap, and block `@live` | [Ship tooling](../languages/ship/tooling.md#contract-first-stubs-and-the-live-gate) |
| 17 | Infra gates (stateful removal, IAM widening, law change) | [design §13.3](../design.md#133-gates) |
| 18 | Human-owned laws, agent-owned proofs, one gate command; claims can't depend on editable helpers | [Bend verification](../languages/bend2/verification.md#the-lawsbend--proofbend-workflow) |
| 19 | Directory split as a review/security boundary (`src/ specs/ proofs/`) | [Rattle tooling](../languages/rattle/tooling.md#1-crate-layout) |
| 20 | Tests as definitions, cached by hash; pure only; sandboxed runtime | [Unison tooling](../languages/unison/tooling.md#3-testing), [metaprogramming](../languages/unison/metaprogramming.md#sandboxing-by-reflecting-dependencies) |
| 21 | Tests rerun by `closure_hash`; docs reference tests by URI | [Ship tooling](../languages/ship/tooling.md#testing) |
| 22 | Interpreter/native parity mode | [Ship tooling](../languages/ship/tooling.md#testing) |
| 23 | Transcripts as executable docs, bug reports and tests | [Unison tooling](../languages/unison/tooling.md#2-transcripts) |
| 24 | Watch expressions cached like spreadsheet cells | [Unison tooling](../languages/unison/tooling.md#watch-expressions-instead-of-a-repl) |
| 25 | MCP tools tiered by effect: read / reversible edit / run / external | [Unison tooling](../languages/unison/tooling.md#4-mcp-agents-run-transcripts) |
| 26 | Agent Skills shipped with the compiler; habits-to-drop and symptom→fix tables | [Rattle tooling](../languages/rattle/tooling.md#4-the-ai-workflow) |
| 27 | Every store edit carries a `--why` | [Ship tooling](../languages/ship/tooling.md#how-editors-and-agents-edit-code) |
| 28 | Safe subset for agent code; spec strings with typechecked names | [Scala effects](../languages/scala3/effects.md#safe-mode), [type-system](../languages/scala3/type-system.md) |
| 29 | Diagnostics written as rule-then-fix instructions, grouped by root cause, applied by `--fix`; retired spellings named as replaced forms | [Blood tooling](../languages/blood/tooling.md#diagnostics-for-agents-real) |
| 30 | Build description written in the language; impure configure stage, pure comptime; cache-poison check | [Zig tooling](../languages/zig/tooling.md), [metaprogramming](../languages/zig/metaprogramming.md#hermeticity-and-buildzig-as-code-generation) |
| 31 | Compile-time steps rerun only on value-equal input change | [C# metaprogramming](../languages/csharp/metaprogramming.md#31-source-generators-incremental) |
| 32 | Derived code cached under (deriver, target, trait) hashes, expanded to a fixed point with a round limit | [Blood metaprogramming](../languages/blood/metaprogramming.md#7-comptime-and-the-content-addressed-store) |
| 33 | Specializations keyed by explicit guards | [Python metaprogramming](../languages/python/metaprogramming.md) |
| 34 | One typed tree as compiler, IDE, tools and distribution format | [Scala runtime](../languages/scala3/runtime.md#tasty-as-the-distribution-format) |
| 35 | Effect-aware editor: Layer graphs, `yield*` hover, fiber debugger | [TS tooling](../languages/typescript-effect/tooling.md#the-effect-language-service) |
| 36 | Language-native effect checks instead of lint rules + suppressions | [TS tooling](../languages/typescript-effect/tooling.md#lint-rules-as-a-second-effect-system) |
| 37 | Packages published and imported by content hash | [Bend runtime](../languages/bend2/runtime.md#modules-and-packages) |
| 38 | Coexisting dependency versions; `upgrade` via propagation | [Unison tooling](../languages/unison/tooling.md#dependencies-and-unison-share) |
| 39 | Code shipped on demand by hash with `validateLinks` | [Unison metaprogramming](../languages/unison/metaprogramming.md#the-receive-loop) |
| 40 | Codebase commands as typed AST queries and typed rewrite rules | [Unison metaprogramming](../languages/unison/metaprogramming.md#7-the-codebase-as-the-metaprogram) |
| 41 | Remote artifact caches + toolchain manager | [Lean tooling](../languages/lean4/tooling.md#lake) |
| 42 | Debug mode with backtraces vs release mode (a cautionary contrast) | [Vine tooling](../languages/vine/tooling.md#debug-and-release-modes) |
| 43 | Tests as runtime-stage closures, run unchanged on a local emulator or a real cloud, one fresh copy of the app per test | [Wing tooling §3](../languages/wing/tooling.md#3-the-test-runner) |
| 44 | Snapshot the synthesized infrastructure after a passing cloud run; CI asserts the snapshot without deploying | [Wing tooling §3](../languages/wing/tooling.md#3-the-test-runner) |
| 45 | Language server loaded from the same compiler artifact as the build | [Wing tooling §2](../languages/wing/tooling.md#2-editor-support) |
| 46 | A visual console over the local emulator showing the inferred permission graph (lift connections) | [Wing tooling §4](../languages/wing/tooling.md#4-the-wing-console) |
| 47 | Policy hooks over the planned deploy output that fail the build (Wing's are untyped JSON) | [Wing metaprogramming §5](../languages/wing/metaprogramming.md#5-platforms-programs-over-the-synthesized-output) |
| 48 | Keep every tool the workflow depends on under an open license and free of a hosted service (the cautionary contrast) | [Wing overview, Status](../languages/wing/assessment.md#status-as-of-2026-12-20) |
| 49 | Content hash plus a lineage per definition; derivers see the declared (`born`) name | [Blood tooling](../languages/blood/tooling.md#what-the-004-compiler-shows) |
| 50 | A git merge driver over definitions, so a store sits beside git rather than replacing it | [Blood tooling](../languages/blood/tooling.md#git-and-sharing-real) |
| 51 | Capabilities and FFI symbols granted per dependency in the package manifest | [Blood effects](../languages/blood/effects.md#capabilities-in-the-package-manifest-real) |
| 52 | Codemods (`rename`, `change_sig`, `retype`, …) applied by the store with identities intact | [Blood tooling](../languages/blood/tooling.md#cli-commands-seen) |
| 53 | A recheck that explains itself (`--why-rechecked`) | [Blood tooling](../languages/blood/tooling.md#the-sites-recheck-demo) |
| 54 | One choice tape for property tests, seeded schedules and model checking, with shrinking and replay tokens | [Blood tooling](../languages/blood/tooling.md#testing) |

Added with Batch A (cost after the dash, as the language pages state it):

| # | Option | Source |
| --- | --- | --- |
| 55 | Editions: opt-in breaking changes per package, every edition compiled to one IR and interoperating, migration by machine-applicable fixes — changes must be "skin deep" | [Rust tooling §2](../languages/rust/tooling.md#editions) |
| 56 | Unstable features behind gates on a nightly channel, plus an ecosystem-wide regression run (Crater) before each release — features can wait years; only public code is observed | [Rust tooling §2](../languages/rust/tooling.md#crater) |
| 57 | Language modes per module plus one-at-a-time upcoming-feature flags, testable in source, with `:migrate` fix-its — many dialects live at once | [Swift tooling §7](../languages/swift/tooling.md#7-source-compatibility-language-modes-and-upcoming-features) |
| 58 | Per-extension maturity (Stable/Beta/Alpha) and a per-library cap on the maturity it may use — ecosystems split by universe | [OxCaml tooling](../languages/oxcaml/tooling.md#stability-classification) |
| 59 | Erasable extensions, so one source can be published stripped for a compiler without them — only for extensions that change no runtime behaviour | [OxCaml tooling](../languages/oxcaml/tooling.md#stability-classification) |
| 60 | A community build: downstream projects pinned and built by every compiler change — needs maintained downstream projects and Nix (or similar) | [Effekt tooling](../languages/effekt/tooling.md#build-and-packages) |
| 61 | Deploy as publish of verified code, with the target running the verifier, linker and a compatibility check, aborting on failure — data migrations must be new code plus versioned state | [Move tooling](../languages/move/tooling.md#publishing-as-a-type-checked-deploy), [storage](../languages/move/storage.md#upgrades-and-compatibility) |
| 62 | Upgrade authority as a capability and the upgrade as a linear protocol (authorize → apply → commit, intermediate tokens cannot be dropped) — the protocol is visible only through abilities | [Move storage](../languages/move/storage.md#sui-every-upgrade-is-a-new-package) |
| 63 | Upgrade policies that can only get stronger, and dependencies at least as strong as their dependents — "even compatible upgrades can have hazardous effects" | [Move storage](../languages/move/storage.md#aptos-upgrade-in-place-at-the-same-address) |
| 64 | Named addresses bound at publish, so one source builds for several deployments — a second naming layer | [Move tooling](../languages/move/tooling.md#packages-and-manifests) |
| 65 | Test-only and spec-only code in modes that make a build unpublishable — none significant (Move page) | [Move tooling](../languages/move/tooling.md#testing) |
| 66 | SemVer breakage decided by the real type checker compiling generated witness programs, run by default on publish — type-aware lints still planned | [Rust tooling §8](../languages/rust/tooling.md#8-rustdoc-doctests-and-api-checking) |
| 67 | Doctests and `compile_fail` examples with an asserted error code — docs build depends on the compiler | [Rust tooling §8](../languages/rust/tooling.md#8-rustdoc-doctests-and-api-checking) |
| 68 | Diagnostics with a fixed anatomy (code, spans in story order, `help:` diff), applicability levels, JSON output and `--explain` — one format for humans, IDEs, fix tools and agents | [Rust tooling §10](../languages/rust/tooling.md#10-error-messages-as-a-tooling-asset) |
| 69 | Libraries own the error messages for their abstractions (`#[diagnostic::on_unimplemented]`) — type-level libraries still produce poor errors | [Rust tooling §10](../languages/rust/tooling.md#10-error-messages-as-a-tooling-asset) |
| 70 | Explain codes kept as data in the repository (illegal example, rule link, fixes) and validated by a tool | [SPARK tooling §5](../languages/spark/tooling.md#5-messages-and-explain-codes) |
| 71 | Suppressions that report when they stop being needed (`#[expect]`, unused `Annotate`) | [Rust tooling §7](../languages/rust/tooling.md#7-clippy-and-rustfmt), [SPARK verification §12](../languages/spark/verification.md#12-justifying-what-is-not-proved) |
| 72 | Diagnostic groups with stable ids, escalated or silenced per declaration, file or target — another configuration surface | [Swift tooling §2](../languages/swift/tooling.md#2-formatter-and-linting) |
| 73 | A proof cache that stores only conclusive results, keyed by obligation and limits, shared across machines — identity by path in SPARK; a store could key it by hash | [SPARK tooling §4](../languages/spark/tooling.md#4-results-caching-and-replay) |
| 74 | Proof replay recipes with machine-independent step budgets, per entity, hierarchical, most specific rule wins — renames orphan rules | [SPARK tooling §4](../languages/spark/tooling.md#4-results-caching-and-replay) |
| 75 | A per-check proof report naming the technique, prover and cache source of every result, plus SARIF and a run header — per check, not per property | [SPARK verification §13](../languages/spark/verification.md#13-the-proof-report-as-an-auditable-artifact) |
| 76 | An assurance level per unit (stone → platinum) held by CI from the report's category rows — in SPARK a convention, not declared in code | [SPARK levels](../languages/spark/levels.md#how-the-ladder-is-operated) |
| 77 | Module interface hash as the rebuild key, with bodies outside it unless exposed for inlining — module granularity | [Hylo tooling](../languages/hylo/tooling.md#compiler-and-build) |
| 78 | A shared check cache that admits only passing runs, keyed by toolchain content and every file reached — third-party, unproved | [ATS tooling](../languages/ats/tooling.md#third-party-bats-2026) |
| 79 | Checker verdicts as accept/reject fixtures with the exact expected error — tied to error text | [ATS tooling](../languages/ats/tooling.md#third-party-bats-2026), [OxCaml tooling](../languages/oxcaml/tooling.md#testing) |
| 80 | The verifier as an MCP tool plus per-edit hooks that check spec syntax; agent claims re-checked in a fresh process and scored against hidden mutants — maintenance across agent platforms | [Move tooling](../languages/move/tooling.md#ai-and-agent-workflow) |
| 81 | Typed holes, including natural-language holes, published over LSP with expected type and scope — a protocol to maintain | [Effekt tooling](../languages/effekt/tooling.md#holes-for-editors-and-agents) |
| 82 | Inlay hints for what inference decided but source does not show (capture sets; resolved implicits and overloads) — only as good as the editor integration | [Effekt tooling](../languages/effekt/tooling.md#editor-and-language-server), [Koka tooling](../languages/koka/tooling.md#editor-and-language-server) |
| 83 | The real compiler compiled to Wasm for a browser playground, with tour snippets checked in CI as expected-ok or expected-error — a second build of the compiler | [Hylo tooling](../languages/hylo/tooling.md#playground), [Koka tooling](../languages/koka/tooling.md#playground) |
| 84 | Manifests, build plugins and macros run sandboxed (no file or network access) — evaluation needs the compiler | [Swift tooling §1](../languages/swift/tooling.md#1-build-and-packages-swiftpm) |
| 85 | Dependency audits recorded against named criteria and shared between organisations — trust as recorded evidence | [Rust tooling §9](../languages/rust/tooling.md#audit-tools) |
| 86 | Registry states between yank and delete (quarantine) and publish-age cooldowns (the cautionary motivation: token theft across ~250 crates) | [Rust tooling §9](../languages/rust/tooling.md#incidents-and-registry-hardening) |
| 87 | Literate documentation whose code blocks are compiled and runnable | [Effekt tooling](../languages/effekt/tooling.md#repl-playground-literate-programs-docs) |

Added with Batch B (cost after the dash, as the language pages state it):

| # | Option | Source |
| --- | --- | --- |
| 88 | A machine protocol for every interactive command (case split, add clause, make lemma, proof search, generate definition, list holes with types), versioned separately from the compiler, as the primary interface for editors and agents — clients break when it churns (Agda) | [Idris 2 tooling §4](../languages/idris2/tooling.md#4-editors-the-ide-protocol-and-lsp), [Agda tooling §1](../languages/agda/tooling.md#1-the-interaction-protocol-and-editors) |
| 89 | Hole contexts that show quantities (erased, consumed) beside types — only meaningful with quantities on binders | [Idris 2 verification §3](../languages/idris2/verification.md#3-interactive-hole-driven-development) |
| 90 | Type-directed proof search and definition synthesis as editor commands, with every result re-checked — "small enough problems of almost any kind" (Mimer) | [Idris 2 verification §3](../languages/idris2/verification.md#the-editing-commands), [Agda verification §3](../languages/agda/verification.md#mimer-auto) |
| 91 | An agent-facing proof-state protocol beside LSP, cheaper and stateless — a second protocol | [Rocq tooling](../languages/rocq/tooling.md#agent-interfaces) |
| 92 | One incremental IDE protocol in the compiler, served to editors and wrapped as an MCP session for agents — prefix invalidation, no per-definition caching inside a file | [F* tooling §3](../languages/fstar/tooling.md#3-editors-and-the-ide-protocol) |
| 93 | An agent guide, plugin and skills maintained by the language team, with "do not weaken the spec" and "report assumptions" as rules — reviewing specifications becomes the bottleneck | [F* tooling §5](../languages/fstar/tooling.md#5-agents-as-users) |
| 94 | Rubrics: specifications as small dependently typed interfaces an agent must instantiate; erased + instrumented arguments to put cost in the type — algorithmic fidelity still needs code review | [F* verification §6](../languages/fstar/verification.md#6-ai-assisted-proof) |
| 95 | Agent skills that choose a verification route per property (simulate, model-check, induct, prove in Lean) — skills drift with the language | [TLA+ tooling](../languages/tla/tooling.md#ai-and-agent-workflow) |
| 96 | Checker traces as typed JSON that agent tools query; generate → compile → fix → check as one MCP workflow | [P tooling](../languages/p/tooling.md#ai-and-agent-workflow-peasyai) |
| 97 | Judge agent output against a reference behaviour (gold specs, conformance with code, reachability witnesses), not only "the checker passed" — needs a reference | [TLA+ practice](../languages/tla/practice.md#llms-writing-specs) |
| 98 | An audit command that lists every hole and fails CI when the report grows — misses what was not on the command line | [Dafny verification §11](../languages/dafny/verification.md#11-auditing-how-a-project-knows-what-is-proved) |
| 99 | Proof scaffolding as code actions (insert failing assertions into `by`, `calc`/`forall` skeletons) — agent-callable proof steps | [Dafny tooling §3](../languages/dafny/tooling.md#3-editor-and-language-server) |
| 100 | Brittleness measured in CI: deterministic resource counts, seeds mutated N times, variance gates per obligation — fixes add proof text | [Dafny verification §9](../languages/dafny/verification.md#9-proof-brittleness) |
| 101 | Solver diagnostics as compiler options (`--query_stats`, `--quake`, `--log_queries` with embedded limits) — users learn the solver's internals | [F* tooling §4](../languages/fstar/tooling.md#4-diagnosing-proofs) |
| 102 | Solver version pinned per release and part of what a cached proof means — upgrades become migrations | [F* tooling §1](../languages/fstar/tooling.md#1-installing-and-versions), [Dafny tooling §8](../languages/dafny/tooling.md#8-releases-stability-and-governance) |
| 103 | A verified-library artefact stamped with the verifier version and options, refused under others | [Dafny tooling §2](../languages/dafny/tooling.md#2-projects-libraries-and-packages) |
| 104 | Interfaces checked first, opaque proofs later and in parallel (`-vos`/`-vok`) | [Rocq tooling](../languages/rocq/tooling.md#building-rocq-compile-rocq-makefile-dune) |
| 105 | Reverse-dependency CI with overlays: the language's own CI keeps named downstream proof developments compiling, patches supplied by whoever breaks them — large CI budget, a social contract | [Rocq tooling](../languages/rocq/tooling.md#ci-of-reverse-dependencies-as-a-stability-mechanism) |
| 106 | An independent re-checker of compiled artefacts shipped with the system (`rocqchk`) — itself had bugs; compiled files are a trust input | [Rocq verification](../languages/rocq/verification.md#rocqchk) |
| 107 | Verification-guided development: an executable model in a prover, production code differentially tested against it with type-directed generators, release gated on both — production code tested, not proved | [Cedar verification §1, §5](../languages/cedar/verification.md#1-verification-guided-development) |
| 108 | A permission diff as gate output (equivalent / less / more / incomparable per request type, with counterexamples) and analysis findings (vacuous, shadowed, overridden) as lints — a solver in the lint loop | [Cedar tooling §2, §8](../languages/cedar/tooling.md#8-options-this-suggests) |
| 109 | Language version separate from the tool version, language-breaking changes marked; stabilization requires model and test updates | [Cedar tooling §6](../languages/cedar/tooling.md#6-evolution-process) |
| 110 | Search by type over the whole package set, fuzzy on variable names, argument order and constraints — informative signatures required | [Haskell tooling §3](../languages/haskell/tooling.md#hoogle-search-by-type) |
| 111 | Stable numeric error codes with a public index | [Haskell tooling §4](../languages/haskell/tooling.md#4-formatting-and-linting) |
| 112 | Standard-library stability tiers plus a written upgrade principle and an LTS compiler series — features stay experimental for years | [Haskell tooling §5](../languages/haskell/tooling.md#5-language-governance-and-stability) |
| 113 | Tools driven by binding provenance kept through macro expansion, so one analysis works for every DSL — macro authors must cooperate | [Racket tooling §3](../languages/racket/tooling.md#3-drracket-check-syntax-and-the-macro-stepper) |
| 114 | Languages answer tool queries (`get-info`: colorer, indenter, buttons, docs navigation) so a library-defined language gets editor support — a tool protocol to version | [Racket tooling §3](../languages/racket/tooling.md#3-drracket-check-syntax-and-the-macro-stepper) |
| 115 | Documentation as a language whose references are bindings and whose examples run at build — docs build runs code | [Racket tooling §5](../languages/racket/tooling.md#5-scribble-documentation-as-programs) |
| 116 | Compiler-pinned package collections instead of version solving | [Idris 2 tooling §2](../languages/idris2/tooling.md#2-packages-pack) |
| 117 | Replayable checker artefacts (schedules, seeds, JSON traces) and model-based testing that replays spec traces against code through a typed driver | [P tooling](../languages/p/tooling.md#check-p-check), [TLA+ verification](../languages/tla/verification.md#model-based-testing) |
| 118 | A specification corpus with expected results used as the conformance suite for every engine — curation | [TLA+ tooling](../languages/tla/tooling.md#codebase-organization-packages-community-specs) |
| 119 | Release notes that name every change that "could cause existing code to fail"; large changes measured on the package set first | [Racket tooling §7](../languages/racket/tooling.md#7-stability-policy-and-culture) |
| 120 | Release signing separated from snapshot builds (the cautionary motivation: a compromised build machine with signing keys) | [Racket tooling §7](../languages/racket/tooling.md#the-2026-infrastructure-compromise) |

Added with Batch C (cost after the dash, as the language pages state it):

| # | Option | Source |
| --- | --- | --- |
| 121 | A content-addressed artefact store with closures, roots and GC for build and deploy outputs, beside (not instead of) a definition store — a daemon, disk use, a trust model for builders | [Nix store](../languages/nix/store.md), [§2.17](#217-artifact-stores-closures-roots-and-rollback) |
| 122 | Substitution: fetch a prebuilt result by the hash computed before building, accepted on a trusted signature — trust is "a fundamentally subject policy choice" | [Nix store §6](../languages/nix/store.md#6-substitution-binary-caches-signatures) |
| 123 | Atomic rollback by switching a pointer to an older generation kept as a GC root — restores code, not data | [Nix store §7](../languages/nix/store.md#7-garbage-collection-profiles-rollback) |
| 124 | Controlled impurity: a step may use the network only if its output hash is fixed in advance; "masking" so provenance changes do not ripple — hashes must be written and updated | [Nix store §3](../languages/nix/store.md#3-input-addressed-vs-content-addressed) |
| 125 | Typed placeholders for values produced by a later stage (deriving paths `drv^out`; Alchemy's `Output<T>`) inside a plan that is data — dynamic graphs may not terminate | [Nix store §4](../languages/nix/store.md#4-derivations-and-deriving-paths) |
| 126 | Tests as store objects keyed by their whole closure, rerun only when the closure changes — hermetic environments (VMs, emulators) | [Nix verification §2](../languages/nix/verification.md#2-nixos-vm-tests) |
| 127 | Reproducibility as a measured, independently rechecked property of artefacts, not a claim — rebuild cost | [Nix store §5](../languages/nix/store.md#reproducibility-evidence) |
| 128 | Pin every external input by hash in a lock graph updated by a command; a standard, typed entry-point schema (what flakes lack) — lock churn; a schema to evolve | [Nix tooling](../languages/nix/tooling.md#options-this-suggests) |
| 129 | A time limit on "experimental", and features stabilised in small layers (RFC 136's lesson) — slower shipping | [Nix tooling §3, §7](../languages/nix/tooling.md#7-stability-policy-and-governance) |
| 130 | Per-dependency security contexts that forbid escape hatches (FFI, unchecked casts, I/O), so a dependency's types bound what it can do — only as strong as the closed escape hatches | [Flix effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) |
| 131 | An effect lock: hashed type-and-effect signatures per dependency function, committed, diffed in CI, failing closed on widening; a model for a deploy-time permission gate — no resource granularity (`FileRead` says not which files) | [Flix tooling](../languages/flix/tooling.md#effect-locks-experimental), [§2.18](#218-effect-signatures-as-a-supply-chain-gate) |
| 132 | Dependencies named by the consumer (mounts); transitive dependencies built but out of scope | [Flix tooling](../languages/flix/tooling.md#declaring-dependencies) |
| 133 | Minimal version selection (with or without a digest lock) — one version per package; upgrades explicit | [Flix tooling](../languages/flix/tooling.md#version-selection), [CUE tooling §2](../languages/cue/tooling.md#minimal-version-selection-no-lock-file) |
| 134 | Language version per module, old modules interpreted with old semantics, plus per-file experiments with recorded preview/stable/withdrawn versions and a fixer — the evaluator carries every historical semantics | [CUE tooling §3](../languages/cue/tooling.md#3-language-versions-experiments-and-migrations) |
| 135 | Module metadata written in the language and validated by a schema in the language | [CUE tooling §2](../languages/cue/tooling.md#cuemodmodulecue-is-cue-validated-by-cue) |
| 136 | OCI registries as the distribution channel, reusing cloud registries, auth and mirroring — blob-level addressing only | [CUE tooling §2](../languages/cue/tooling.md#oci-registries) |
| 137 | Bidirectional converters to and from other schema languages (JSON Schema, OpenAPI, Protobuf, Go types, CRDs) in the standard CLI — lossy toward weaker formats | [CUE metaprogramming §6](../languages/cue/metaprogramming.md#6-code-generation-to-and-from-other-schema-languages) |
| 138 | Compatibility as subsumption between two schema versions, as a gate — exact subsumption is undecidable or expensive; CUE allows false negatives | [CUE verification §2](../languages/cue/verification.md#2-subsumption-is-it-at-least-as-strict) |
| 139 | An executable language specification whose examples are checked in CI | [CUE tooling §7](../languages/cue/tooling.md#7-testing-and-quality-infrastructure) |
| 140 | A documented, versioned core IR as part of the language's compatibility promise, so other backends need no compiler changes — untyped in PureScript, so backends re-derive invariants | [PureScript runtime §2](../languages/purescript/runtime.md#2-pipeline-and-irs) |
| 141 | Immutable, hashed registry plus daily curated package sets and a registry-computed compiler-compatibility matrix — package-level, not definition-level, addressing | [PureScript tooling §3](../languages/purescript/tooling.md#3-the-registry-and-package-sets) |
| 142 | Type search over the whole registry, available offline and to agents (Pursuit is behind bot protection) | [PureScript tooling §4](../languages/purescript/tooling.md#4-pursuit) |
| 143 | The concrete syntax tree as a public, versioned library for formatters and generators | [PureScript tooling §6](../languages/purescript/tooling.md#6-formatter-and-linting) |
| 144 | Dependency edges classified as compile / export / runtime, with `explain`; DSL checks run at a verify step so references stay runtime edges — macros make compile-time edges | [Elixir metaprogramming §12](../languages/elixir/metaprogramming.md#12-compile-time-tracers-and-dependency-tracking) |
| 145 | A compiler lock plus a listener protocol so editor, REPL and server reuse one build — single-writer builds | [Elixir tooling §6](../languages/elixir/tooling.md#6-editor-support-expert) |
| 146 | Docs as data in the compiled artefact, reused by REPL, editor, doctests and site — artefact size | [Elixir tooling §4](../languages/elixir/tooling.md#4-docs-exdoc-iex-h-codefetch_docs) |
| 147 | A shell into the running production system; hot loading for patches, not for upgrades — requires full trust | [Elixir tooling §7](../languages/elixir/tooling.md#7-iex-and-remote-shells), [runtime §6](../languages/elixir/runtime.md#6-hot-code-loading) |
| 148 | New static checks shipped as warnings inside a compatibility promise — users can ignore them | [Elixir tooling §12](../languages/elixir/tooling.md#12-stability-policy) |
| 149 | Package identity by UUID plus source-tree hash; artifacts per platform by tree hash | [Julia tooling §2](../languages/julia/tooling.md#2-packages-environments-and-manifests) |
| 150 | A resolver whose errors name the chain of constraints and the file and line to edit | [Julia tooling §2](../languages/julia/tooling.md#2-packages-environments-and-manifests) |
| 151 | Live reload with a defined visibility rule (world age) and validity ranges on compiled code — invalidation, "method too new" | [Julia tooling §5](../languages/julia/tooling.md#5-the-repl-and-revise) |
| 152 | Per-package editions supported by every later compiler — macros see code from several editions | [Julia tooling §7](../languages/julia/tooling.md#7-stability-policy-and-editions) |
| 153 | A "loud breakage only" stability rule below a never-planned 2.0, with diagnostics output explicitly outside it — limits redesign | [Terra tooling §6](../languages/terra/tooling.md#6-stability-policy) |
| 154 | Every user-visible check inside the type checker with local errors; messages in the user's vocabulary, not the encoding's (Ur/Web's cautionary account) — richer types; per-library error customisation | [Ur/Web tooling §8](../languages/urweb/tooling.md#8-why-it-stayed-niche-a-cautionary-account) |
| 155 | A type-inference daemon and a stop-after-typing mode beside a slow whole-program optimising build — two modes to keep consistent | [Ur/Web tooling §3](../languages/urweb/tooling.md#3-compiler-workflow-and-editor-support) |
| 156 | Written principles for compiler messages (structure, tone, splitting generic errors) | [Flix tooling](../languages/flix/tooling.md#compiler-messages) |
| 157 | Error messages that list every definition site and suggest the priority fix, for values merged from many files | [Nix modules §6](../languages/nix/modules.md#6-error-messages) |

---

## 5. Sources

Language pages used (each lists its primary sources):

- TypeScript + effect: [tooling](../languages/typescript-effect/tooling.md)
- Lean 4: [tooling](../languages/lean4/tooling.md), [verification](../languages/lean4/verification.md#checking-proofs-you-did-not-write)
- Rattle: [tooling](../languages/rattle/tooling.md), [verification](../languages/rattle/verification.md) (adversary, opacity, soundness record)
- Bend 2: [verification](../languages/bend2/verification.md), [runtime: modules and packages](../languages/bend2/runtime.md#modules-and-packages)
- Vine: [tooling](../languages/vine/tooling.md)
- Blood (all seven pages read in full after the 2026-12-20 rewrite): [tooling](../languages/blood/tooling.md), [metaprogramming §7](../languages/blood/metaprogramming.md#7-comptime-and-the-content-addressed-store), [effects](../languages/blood/effects.md) (package capabilities, simulation), [overview](../languages/blood/overview.md), [type-system](../languages/blood/type-system.md), [runtime](../languages/blood/runtime.md), [memory](../languages/blood/memory.md)
- Unison: [tooling](../languages/unison/tooling.md), [type-system: hashing](../languages/unison/type-system.md#what-goes-into-a-hash), [metaprogramming](../languages/unison/metaprogramming.md) (Code API, sandboxing, §7)
- Ship: [tooling](../languages/ship/tooling.md), [overview: two views](../languages/ship/assessment.md#one-definition-two-views-stored-by-hash)
- Zig: [tooling](../languages/zig/tooling.md), [metaprogramming: hermeticity](../languages/zig/metaprogramming.md#hermeticity-and-buildzig-as-code-generation)
- Scala 3: [overview](../languages/scala3/overview.md), [runtime](../languages/scala3/runtime.md), [effects: safe mode](../languages/scala3/effects.md#safe-mode), [type-system](../languages/scala3/type-system.md) (spec strings), [metaprogramming §6.6](../languages/scala3/metaprogramming.md) (scala-cli)
- Python: [overview](../languages/python/overview.md), [runtime](../languages/python/runtime.md), [metaprogramming](../languages/python/metaprogramming.md) (Dynamo guards)
- C#: [overview](../languages/csharp/overview.md), [runtime](../languages/csharp/runtime.md), [metaprogramming §3.1](../languages/csharp/metaprogramming.md#31-source-generators-incremental)
- Wing (all eight pages read in full): [tooling](../languages/wing/tooling.md), [overview: status](../languages/wing/assessment.md#status-as-of-2026-12-20), [runtime](../languages/wing/runtime.md) (§4 state, §5 simulator and Console), [phases §8–9](../languages/wing/phases.md#8-the-simulator), [metaprogramming §5](../languages/wing/metaprogramming.md#5-platforms-programs-over-the-synthesized-output), [effects](../languages/wing/effects.md), [type-system](../languages/wing/type-system.md), [memory](../languages/wing/memory.md)
- Rust (Batch A): [tooling](../languages/rust/tooling.md) in full, [overview](../languages/rust/overview.md)
- Swift: [tooling](../languages/swift/tooling.md) in full, [overview](../languages/swift/overview.md)
- Hylo: [tooling](../languages/hylo/tooling.md) in full, [overview](../languages/hylo/overview.md) (velocity)
- Vale: [tooling](../languages/vale/tooling.md) in full, [overview](../languages/vale/overview.md) (trajectory), [successor](../languages/vale/successor.md) (Valen status)
- Koka: [tooling](../languages/koka/tooling.md) in full, [overview](../languages/koka/overview.md), [effects §15](../languages/koka/effects.md#15-effect-inference-and-its-error-messages) (error messages)
- OxCaml: [tooling](../languages/oxcaml/tooling.md) in full, [overview](../languages/oxcaml/overview.md) (stability classification), [modes: error messages](../languages/oxcaml/modes.md#error-messages-real)
- ATS: [tooling](../languages/ats/tooling.md) in full, [overview](../languages/ats/overview.md), [type-system: error messages](../languages/ats/type-system.md#error-messages)
- Move: [tooling](../languages/move/tooling.md) in full, [overview](../languages/move/overview.md), [storage: upgrades](../languages/move/storage.md#upgrades-and-compatibility)
- SPARK: [tooling](../languages/spark/tooling.md) in full, [overview](../languages/spark/overview.md), [levels](../languages/spark/levels.md), [verification §12–14](../languages/spark/verification.md#13-the-proof-report-as-an-auditable-artifact)
- Effekt: [tooling](../languages/effekt/tooling.md) in full, [overview](../languages/effekt/overview.md)
- Batch A `memory.md` "Corrections to other pages" sections were checked; none is aimed at this document
- Idris 2 (Batch B): [tooling](../languages/idris2/tooling.md) in full, [overview](../languages/idris2/overview.md), [verification §3](../languages/idris2/verification.md#3-interactive-hole-driven-development)
- Agda: [tooling](../languages/agda/tooling.md) in full, [overview](../languages/agda/overview.md), [verification §2–3](../languages/agda/verification.md#2-holes-and-interactive-development)
- Rocq: [tooling](../languages/rocq/tooling.md) in full, [overview](../languages/rocq/overview.md), [verification](../languages/rocq/verification.md) (critical-bugs list, `rocqchk`, maintenance)
- F*: [tooling](../languages/fstar/tooling.md) in full, [overview](../languages/fstar/overview.md), [verification §5–6](../languages/fstar/verification.md#6-ai-assisted-proof)
- Dafny: [tooling](../languages/dafny/tooling.md) in full, [overview](../languages/dafny/overview.md), [verification §9–13](../languages/dafny/verification.md#9-proof-brittleness)
- Cedar: [tooling](../languages/cedar/tooling.md) in full, [overview](../languages/cedar/overview.md), [verification §1, §5](../languages/cedar/verification.md#1-verification-guided-development)
- TLA+ / Quint: [tooling](../languages/tla/tooling.md) in full, [overview](../languages/tla/overview.md), [practice](../languages/tla/practice.md#llms-writing-specs), [verification](../languages/tla/verification.md#what-each-verdict-means)
- P: [tooling](../languages/p/tooling.md) in full, [overview](../languages/p/overview.md), [verification](../languages/p/verification.md#pobserve-the-same-monitors-on-production-logs)
- Haskell: [tooling](../languages/haskell/tooling.md) in full, [overview](../languages/haskell/overview.md), [Liquid Haskell §3, §8](../languages/haskell/liquid-haskell.md#3-how-it-is-implemented)
- Racket: [tooling](../languages/racket/tooling.md) in full, [overview](../languages/racket/overview.md), [rhombus §8](../languages/racket/rhombus.md#8-status-and-ecosystem-december-2026)
- Batch B `memory.md` "Corrections applied to other pages" sections were checked; the ones aimed at `perspectives/` concern the memory and type-systems documents, none this one
- Ur/Web (Batch C): [tooling](../languages/urweb/tooling.md) in full, [overview](../languages/urweb/overview.md)
- Links: [tooling](../languages/links/tooling.md) in full, [overview](../languages/links/overview.md)
- PureScript: [tooling](../languages/purescript/tooling.md) in full, [overview](../languages/purescript/overview.md), [runtime §2, §7–8](../languages/purescript/runtime.md#2-pipeline-and-irs) (CoreFn)
- Elixir: [tooling](../languages/elixir/tooling.md) in full, [overview](../languages/elixir/overview.md), [metaprogramming §5, §12](../languages/elixir/metaprogramming.md#12-compile-time-tracers-and-dependency-tracking), [runtime §5–6](../languages/elixir/runtime.md#6-hot-code-loading)
- Julia: [tooling](../languages/julia/tooling.md) in full, [overview](../languages/julia/overview.md), [runtime §3–4](../languages/julia/runtime.md#4-invalidation-and-world-age-in-the-compiler)
- Terra: [tooling](../languages/terra/tooling.md) in full, [overview](../languages/terra/overview.md)
- Nix: [tooling](../languages/nix/tooling.md), [store](../languages/nix/store.md) and [modules](../languages/nix/modules.md) in full, [overview](../languages/nix/overview.md), [verification](../languages/nix/verification.md) (VM tests, trust)
- CUE: [tooling](../languages/cue/tooling.md) in full, [overview](../languages/cue/overview.md), [metaprogramming §6](../languages/cue/metaprogramming.md#6-code-generation-to-and-from-other-schema-languages), [verification §2](../languages/cue/verification.md#2-subsumption-is-it-at-least-as-strict), [contrast](../languages/cue/contrast.md) (Dhall's semantic-hash imports)
- Flix: [tooling](../languages/flix/tooling.md) in full, [overview](../languages/flix/overview.md), [effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)
- Batch C `memory.md` "Corrections applied to other pages" sections were checked; the ones aimed at `perspectives/` (Links' control-flow-linearity flag) concern the memory document, none this one
- Design: [README](../README.md), [design.md §9.3](../design.md#93-caching-and-early-cutoff), [§13](../design.md#13-codebase-store-identity-gates), [open question 18](../design.md#open-question-18-where-code-lives), [open question 20](../design.md#open-question-20-relationship-to-ship)

### Contradictions and gaps noticed in the inputs

| Where | Note |
| --- | --- |
| Body edit → which tests rerun | Blood's site demo: "only its tests rerun" (Claimed; the 0.0.4 compiler caches verdicts per definition but its text doesn't settle the rule). Ship: caller `closure_hash` changes, so callers' tests re-run. Unison: "exactly the dependents of the changed definitions run again". design §13.1 uses `closure_hash` for test identity (Ship's answer). |
| Status of option C | `unison/tooling.md` "What we leave" says "We keep option C"; design.md §13.2 and OQ 18 say Open / leaning. |
| Hash names | design §13.1 `sig_hash` vs Ship `def_sig_hash`; design's `content_hash` "without docs and names" vs Ship "without doc comments or path spelling". |
| Proof caching vs trust | design §9.3 assumes proofs cached by hash; Rattle's AnTT reports its cache as the main source of false acceptances. |
| Unverified | Ship "agent skills" (third-party only); Ship ↔ git sync undocumented; Blood's "32 ms" recheck, "full blood store mode" and the store's hash function. |
| Blood store engine | Kit's posts say "sqlite-stored content-addressable code"; the 0.0.4 compiler has no SQLite string and writes its own K2 format (WAL + pack files). |
| Missing `tooling.md` | Bend 2, Scala 3, Python, C# have no tooling page; their rows rely on other pages. |
| Wing after the shutdown | Playground, interactive tutorial and Console tunnels not checked after 2025-04; the docs still say "This is a pre-release". |
| Wing `lift` syntax | Issue #7199 calls the documented `lift {…} {…}` syntax deprecated; the compiler at `bedcb17` accepts it. |
| Koka latest version | Book news: "Koka v3.2.8 released"; repository `news.mdk` and GitHub releases: v3.2.9; `package.yaml` on `master` says 3.3.0 with "Todo" release notes ([Koka tooling](../languages/koka/tooling.md#stability-policy)). |
| OxCaml install version | Website still names `5.2.0+ox`; the opam repository and ox9 notes use `5.4.0+ox` / `5.4.0-ox9`. |
| Swift docs vs shipped features | TSPL "Updated for Swift 6.4" has no matches for `~Escapable`, `Span`, `InlineArray`, `sending`, `nonisolated(nonsending)`, `@concurrent`. |
| Vale flag spelling | Guide `--region-override`; compiler source `--region_override`. |
| Vale status | README: "archived and no longer being worked on"; GitHub does not mark the repository archived. |
| Hylo specification | The specification page calls itself "quite outdated"; the new front end changed surface syntax (`type` → `struct`, `conformance` → `given … is`), so the specification does not describe the current compiler. |
| Unverified (Batch A) | Rust: crates.io trusted-publishing launch date, rustfmt style-edition details, whether `min-publish-age` shipped. Koka: a public playground deployment. SPARK: the vericoding forum post (title only). ATS: bats being agent-written (inferred from branches and `CLAUDE.md`). Move: MonoMove status (vendor claim via press). |
| design §9.3 vs SPARK | design §9.3 assumes proofs cached by hash with a signature-hash cutoff; SPARK's per-VC cache survives refactors precisely because it ignores names, while its per-path manifests do not. Which unit (law, definition, VC) a hashed proof cache keys on is open (the SPARK page's question). |
| "No studied language" claims | Rust's tooling page found "no study that isolates the effect of compiler feedback by comparing Rust with and without it"; the agent results in this document are therefore correlational. Batch B's prover studies do not change this: DafnyBench's "no LLM" baseline (26.9%) is the closest to a control, and none compares with and without checker feedback. |
| Dafny vs Lean for agents vs for maintenance | The vericoding benchmark puts Dafny far ahead of Lean for LLM-written proofs (82% vs 27%); Cedar moved its model from Dafny to Lean because detailed interactive proofs were easier to maintain. Both are on the pages; they measure different things (small fresh programs vs a long-lived meta-theory). |
| Cedar model size | The 2024 Lean blog gives 1,673 lines of model and 5,714 of proofs; at `b182068` `cedar-lean` holds about 137,000 lines including tests, glue and the symbolic compiler; the FSE paper gives slightly different timings (6 µs vs 10 µs) from the blog (5 µs vs 7 µs). |
| Rocq Platform version | Platform release 2026.07.0 ships Rocq 9.1.0; the Platform web page still listed `coq.8.20.1` when read. |
| Agda 2.8.0 date | GitHub release date 2025-07-05; release-candidate builds published later (Agda tooling table). |
| F* `.checked` load time | The 2026 serialization halves file size (125.8 → 59.5 MB) but loads slower (0.86 → 1.19 s) and uses more memory; the page reports both without a verdict. |
| Racket `.dep` checksums | SHA-1 in `.dep` files is stated "from memory and marked unverified" on the Racket page. |
| Unverified (Batch B) | Agda: third-party agent tooling ("unverified for third-party projects"). Dafny: DafnyComp figures (search summary). TLA+: "Can LLMs Write Correct TLA+ Specifications?" (search summary), TLAi+Bench (not opened). Rocq: AI-prover figures from abstracts. Haskell: LTS/renumbering rationale from summaries. Idris 2: "Idris3" (secondary source). Cedar: `cedar-language-server` contents not read. P: Peasy extension docs not checked. |
| design §9.3 vs Dafny | design §9.3 assumes a hashed proof cache; Dafny's CLI deliberately has none and its users built distributed re-verification instead. Whether a cache key must include solver version, seed and resource budget ([§2.13](#213-proof-stability-solver-pinning-and-replay)) is open. |
| Nix flakes' status | Upstream Nix 2.36: experimental; Determinate Nix 3.25: stable; Lix: "frozen so it can be pulled out into a separate plugin", and its relaxed `inputs` rule breaks compatibility; RFC 49 closed unmerged, yet the manual uses "flake" throughout. |
| Nix "reproducible builds" | Store-path *names* are reproducible by construction (input addressing); *bytes* are measured at 69–93% bitwise depending on study and period. Statements that "Nix builds are reproducible" are true only of the first ([Nix store §5](../languages/nix/store.md#reproducibility-evidence)). |
| Nix store vs this document's §2.1 framing | Earlier batches framed "the store" as a store of definitions; the Nix tooling page shows a content-addressed store whose unit is a build output or whole source tree, which gives substitution and rollback but no incremental re-evaluation. design §13 does not yet distinguish the two ([§2.17](#217-artifact-stores-closures-roots-and-rollback)). |
| Flix security-context names | Book: `paranoid` / `plain` / `unrestricted`; the OOPSLA 2026 summary (via search): "secure, trusted, unsafe". The "48 of 51 attacks" figure is from that summary, unverified. |
| Flix principles vs language | Principle 4 "One Language" (no flags or dialects) and the 0.x practice of breaking changes in minor releases both stand; several published principles (e.g. 38, `!` suffixes) no longer match the 2026 language. |
| Elixir hot code loading | Overview: "Two versions of a module can run at once" (BEAM); tooling: "Hot code upgrades are not supported out of the box" (Mix releases). Both are true at different layers; no conflict once the layer is named. |
| Ur/Web packaging | Homepage: "Debian: in latest stable release"; Debian tracker: removed from testing 2017 and 2019; issue #268 (2025): `Unable to locate package urweb`. |
| Links latest release | Project site: 0.9.7; GitHub and opam: 0.9.8 (2023-11-16). |
| PureScript plans | 0.14.0 changelog: re-exports in externs as "the first step towards smarter incremental rebuilds" (#3724), never followed; migration guides promise 0.16, not released. |
| Unverified (Batch C) | Flix: OOPSLA 2026 paper not read. Elixir: Hex retirement and private organisations (general knowledge), Livebook, Tidewave. Julia: JETLS status (search summary); formatters "from general knowledge". Nix: NixOS 26.11 figures (search summary), the 93% journal figure (secondary), nil/nixd features, Lix's 2026 security issues (secondary). CUE: LTS support period not announced; no checksum database found in the reference. PureScript: Pursuit live pages (bot challenge). Ur/Web: Ubuntu packaging, IRC channel. |

Resolved since, by the 2026-12-20 Blood rewrite:

- **Blood store claims "all Claimed".** The compiler's usage text and diagnostics and the released std store's layout now confirm per-definition storage, lineages across renames, per-definition rechecks and test verdicts, branches, a git merge driver and signed bundles (Real / Verified). What stays open is listed under Unverified above.
- **Blood `blood show` / `blood edit` / `blood lens` sketches.** The `show` and `edit` verbs exist with the usage the table now quotes; `blood lens` appears in no 0.0.4 artifact and has been dropped.
