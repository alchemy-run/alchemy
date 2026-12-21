# Nix: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A lazy, pure, dynamically typed language for describing builds and system configurations; a content-addressed store of immutable build results; NixOS, a Linux distribution configured by a module system; Nixpkgs, the package set |
| Version read | Nix `master` at `2984107c` (2026-12-20, version string 2.37.0); latest release 2.36.1 (annotated tag dated 2026-12-13; 2.36.0 released 2026-11-16). Nixpkgs `master` at `dbdebca8` (2026-12-21 UTC). NixOS 26.11 "Zokor" (2026-12-03) |
| Who | Created by Eelco Dolstra (PhD thesis, Utrecht, 2006); developed by the Nix team under the NixOS Foundation; downstreams and forks: Determinate Nix (Determinate Systems), Lix (community fork), Snix (Rust rewrite, forked from Tvix in 2025) |
| Related | Guix (GNU, same store model in Guile Scheme, 1.5.0 on 2026-01-23); Nickel (Tweag, typed configuration language with contracts, 1.18.0 on 2026-09-19) |
| Pages | [store](store.md) and [modules](modules.md) are the extra pages and carry most of the weight |

Nix is in this research set as the most successful deployed instance of three ideas a new infrastructure language wants: a **purely functional, lazy language for describing infrastructure** whose output is a plan, a **content-addressed store** of immutable results with closures, garbage collection by reachability and atomic upgrades and rollbacks, and the **NixOS module system**, where typed options are merged from many modules and the configuration is the fixed point of them all. It is also the clearest record of where that model stops: mutable state, secrets, and external resources with identity, which is the part Alchemy's engine exists to handle.

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this research, not run). Nix was not installed or run.

## One representative program

A NixOS module that declares an option, reads the merged configuration, and contributes a systemd timer, written by the module author without knowing which other modules exist. **(real, NixOS manual, abridged)**

```nix
{ config, lib, pkgs, ... }:
let
  cfg = config.services.locate;
in
{
  options.services.locate = {
    enable = lib.mkOption { type = lib.types.bool; default = false; description = "…"; };
    interval = lib.mkOption { type = lib.types.str; default = "02:15"; description = "…"; };
  };

  config = {
    systemd.services.update-locatedb = {
      description = "Update Locate Database";
      script = ''
        exec ${pkgs.findutils}/bin/updatedb --output=${toString cfg.output}
      '';
    };
    systemd.timers.update-locatedb = lib.mkIf cfg.enable {
      wantedBy = [ "timers.target" ];
      timerConfig.OnCalendar = cfg.interval;
    };
  };
}
```

What happens to it, stage by stage:

```
evaluate (pure, lazy)      all modules merged into `config`, a fixed point
  └─ string context        ${pkgs.findutils} is recorded as a build input of the unit file
build (sandboxed)          the unit file, the script, the whole system → /nix/store/<hash>-nixos-system-…
activate (imperative)      switch-to-configuration: /etc symlinks, systemd reload, timers started
rollback                   point the system profile at the previous generation
```

## Current status (2026-12-20)

| Item | State | Source |
| --- | --- | --- |
| Nix | 2.36.0 (2026-11-16), 2.36.1 tag; `master` 2.37.0. Flakes and the `nix` CLI still behind experimental features | Release notes; `experimental-features.cc`; GitHub tags |
| 2025–2026 Nix work | 16-byte values, parallel GC marking, mimalloc, lazier source copying for flakes, CA-derivation rework (build trace, `builder-rpc-v0`), Rust installer, FreeBSD sandboxing, better error traces, AI contribution policy | Release notes 2.30–2.36 |
| NixOS / Nixpkgs | 26.11 "Zokor" (2026-12-03), ships Nix 2.35; "3348 contributors and 73910 commits" this cycle; modular services (new in 25.11, "in development") | Announcement (search summary); NixOS manual |
| Determinate Nix | 3.25.0 (2026-12-16); flakes stable; fiber-based parallel evaluation; experimental "baked flakes" | Determinate blog (summaries) |
| Lix | 2.96 "Bingsu" (2026-10-13); Rust via zngur; experimental Cap'n Proto daemon RPC; flakes frozen for extraction into a plugin; relaxed flake `inputs` rule breaks compatibility | Lix blog (summary) |
| Snix | Active (commit 2026-12-16); evaluator "not yet feature-complete"; BLAKE3 content-addressed store, rootless builder, language test suite shared with Nix and Lix | Snix repository and 2026-11-30 update |
| Guix | 1.5.0 (2026-01-23), after roughly three years | Guix blog (summary) |
| Nickel | 1.18.0 (2026-09-19) | GitHub releases |
| Cloud deployment | NixOps classic not recommended; NixOps4 unreleased; Colmena, deploy-rs, Terranix maintained | READMEs and summaries ([store](store.md#external-resources-with-identity)) |

## Core ideas

### 1. The language computes a plan, and the plan is data

Evaluation is pure and produces derivations; building and activation happen later. → [effects](effects.md#1-the-model-evaluation-produces-a-plan)

> The Nix language itself does not have a notion of *packages* or *configurations*. As far as we are concerned here, the inputs and results of a build plan are just data. **(real, manual "Architecture")**

### 2. Deployment as memory management

Store paths are pointers, the file system is the heap, closures are reachable subgraphs, and the collector is a tracing GC from roots. The thesis derives the store from this analogy and admits that Nix sits at "C with a conservative collector" in it. → [store](store.md#references-are-found-not-declared), [memory](memory.md)

### 3. Input addressing, content addressing, and controlled impurity

Outputs are named by the hash of their recipe (stable, the default) or of their bytes (experimental, except for fetchers). Fixed-output derivations are the one sanctioned impurity: network access in exchange for a hash written in advance. → [store](store.md#3-input-addressed-vs-content-addressed)

### 4. Strings carry their dependencies

Interpolating a package into a string records it in the string's context; `derivation` turns contexts into inputs. Nobody lists runtime inputs by hand. → [type-system](type-system.md#strings-carry-dependencies-string-context)

### 5. Configuration is a fixed point of typed partial definitions

Every module sees the final `config`; option types say how definitions merge; priorities resolve conflicts; assertions check invariants. → [modules](modules.md)

### 6. Late binding through `final`/`prev`

Overlays and `callPackage` give Nixpkgs an object system without objects: reflection on parameter names plus a fixed point. → [metaprogramming](metaprogramming.md#3-late-binding-fix-overlays-overrides)

### 7. Three stages, kept apart on purpose

Evaluation, build, activation. Import from derivation is the controlled breach, and Nix has spent years discouraging it and designing a replacement (dynamic derivations). → [effects](effects.md#4-three-stages-evaluation-build-activation)

## Positioning

| Against | Relationship |
| --- | --- |
| Alchemy's engine (plan → apply, reconcile, state, `Output<T>`) | Nix has the immutable-artefact half and lacks the stateful-resource half; Alchemy is the reverse. Comparison table in [store](store.md#placement-against-alchemy) |
| [Wing phases](../wing/phases.md) (preflight/inflight) | Wing's two phases ≈ Nix evaluation and run time; Guix gexps make the boundary explicit with quotes, as Wing does with phase modifiers |
| [Unison](../unison/tooling.md) and [Ship](../ship/tooling.md) stores | Both are content-addressed with closures; Nix hashes build recipes and whole source trees, Unison and Ship hash definitions |
| [Lean 4](../lean4/overview.md), [Koka](../koka/overview.md) | No relation in the language; Snix's notes on in-place updates point at their reference-counting reuse |
| [TypeScript + effect](../typescript-effect/overview.md) | `callPackage` is dependency injection by parameter name, the untyped cousin of Effect's `R` + Layers |

## Options to take

Each is an option for a new language, with its cost. Details on each page.

| Option | Gain | Cost |
| --- | --- | --- |
| A content-addressed artefact store with closures, roots and GC for build/deploy outputs ([store](store.md)) | Atomic deploys, rollback, sharing, caching, substitution, provenance | A daemon, disk use, a trust model for builders |
| Track build/deploy dependencies on values, as string context does, but in types ([type-system](type-system.md#strings-carry-dependencies-string-context)) | Inputs, closures and permissions collected automatically and checkably | Requires a staged type system |
| Quoted later-stage code with tracked splices, as in Guix gexps ([metaprogramming](metaprogramming.md#guix-g-expressions-quoted-build-code)) | No string-built scripts; native/target-aware splices (`#+`) | Hygiene and typing across stages |
| Type-directed merge and priorities for configuration, the module system made static ([modules](modules.md#8-toward-a-statically-typed-version)) | Many modules compose into one checked configuration | Merge laws per type; separating shape from values |
| Pure planning with hash-pinned inputs and a lock file ([effects](effects.md#2-the-few-impurities)) | Reproducible, cacheable plans | Lock maintenance |
| Forbid stage mixing; give later-stage values typed placeholders (deriving paths, `outputOf`) ([effects](effects.md#import-from-derivation-mixing-two-stages)) | Whole plan known before execution | Some generators move to separate steps |
| Reproducibility as an independently re-checked property ([verification](verification.md)) | Detects nondeterminism and tampering | Rebuild cost |

## Options to leave

| Nix choice | Why it may not fit | Where |
| --- | --- | --- |
| Dynamic typing | Type errors surface late, deep in lazy evaluation; the authors called it "less conscious" | [type-system](type-system.md#9-typing-efforts) |
| Code for later stages as strings | Three languages and three escaping schemes in one literal; no checking | [metaprogramming](metaprogramming.md#5-macros-quoting-staging) |
| Conservative reference scanning | Hidden pointers make closures incomplete; needs magic-looking hashes in every path | [store](store.md#references-are-found-not-declared) |
| No model for mutable state, secrets or external resources | Exactly what infrastructure needs; Nix leaves it to scripts and conventions | [store](store.md#9-what-the-store-cannot-express) |
| A long-lived "experimental" label on the main UX (flakes) | Became a de facto standard that could neither change nor stabilise | [tooling](tooling.md#3-flakes) |
| No language specification | Three implementations negotiate behaviour through tests | [type-system](type-system.md#implementation-behaviour-is-the-specification) |
| Lazy evaluation of the whole world with a conservative GC | Memory-heavy, hard to predict; a steady stream of 5–20% fixes | [runtime](runtime.md#performance-evidence) |

## Questions it raises

1. **One store for artefacts and resources?** Nix's store handles immutable artefacts perfectly and resources not at all; Alchemy's state handles resources. Is a new language's "store" one structure with two kinds of entry (content-named artefacts, identity-named resources with a reconciler), or two systems with a typed bridge? ([store](store.md#placement-against-alchemy))
2. **Explicit or inferred references?** Nix infers runtime references by scanning bytes; Guix and a typed language could make them explicit through splices. Is scanning still needed for foreign build tools that write paths themselves?
3. **Where does stage mixing go?** Nix forbids import-from-derivation in CI and is building dynamic derivations instead. A deploy stage needs values from resources that only exist after apply. Are typed placeholders (`drv^out`, `Output<T>`) enough, or does the deploy stage need IFD-like suspension? ([design §8.1](../../design.md#81-three-stages), [open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))
4. **Configuration as a fixed point in a typed language.** The module system's power comes from every module reading the final `config`. Can a type system make that sound without `mkIf`-style traps (shape before values)? ([modules](modules.md#not-lazy-enough-mkif))
5. **Closures as artefacts.** Nix never ships a function; it ships a built program whose captured references are store paths. Should a shipped runtime closure be a content-addressed artefact in the same store, with captured deploy values as typed references? ([design §8.2](../../design.md#82-closure-serialization))
6. **Trust.** Input-addressed artefacts need signatures; content-addressed ones need only hashes but cannot say how they were made. Should deploy verdicts record which kind of trust they rely on, as proof verdicts record axioms?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [store.md](store.md) (extra, core): store objects, input vs content addressing, the hash scheme, derivations and deriving paths, sandboxing and reference scanning, reproducibility evidence, substitution and trust, GC, profiles and rollback, the daemon, and what the store cannot express (state, secrets, external resources), with NixOps, NixOps4, Terranix, Colmena, deploy-rs and a comparison with Alchemy
- [modules.md](modules.md) (extra): the module system: options, types as merge rules, `submodule`, `attrTag`, freeform, priorities, assertions, the fixed point and `mkIf`, error messages, cost, and what a static version would need (Nickel, CUE)
- [type-system.md](type-system.md): values, numbers, strings with context, paths, attribute sets, conventions instead of ADTs, protocols by attribute name, absence of dependent types, soundness holes, typing efforts
- [metaprogramming.md](metaprogramming.md): functions over sets, `fix` and overlays, `callPackage` and `functionArgs`, overrides, IFD and dynamic derivations, string generation, Guix G-expressions, reflection, scorecard
- [effects.md](effects.md): purity, impurities and pure mode, errors and `tryEval`, evaluation/build/activation, import from derivation, concurrency, handlers inside implementations
- [runtime.md](runtime.md): pipeline, C++ Nix, Lix, Snix and the thesis evaluator, 16-byte values, call-by-need, cross-compilation, FFI, serialisation, caches, performance evidence
- [verification.md](verification.md): what is verified, reproducibility checks, NixOS VM tests, formal semantics, trust and bootstrap
- [tooling.md](tooling.md): files vs store, two CLIs, flakes and their status, Nixpkgs and Hydra, REPL, debugger, profiler, formatter, installers, stability policy, AI policy
- [memory.md](memory.md): the fixed 19-section memory outline, covering both the evaluator heap and the store as a heap

## Sources

Primary sources read for these pages (details and partial reads are listed on each page):

- Nix repository, shallow clone of https://github.com/NixOS/nix at `2984107c` (2026-12-20). The manual under `doc/manual/source/`: every page under `language/` (`index`, `types`, `syntax`, `operators`, `evaluation`, `string-context`, `string-interpolation`, `string-literals` skimmed, `derivations`, `advanced-attributes` index, `import-from-derivation`, `scope`, `identifiers` not read, `constructs/lookup-path`), every page under `store/`, `protocols/store-path.md`, `protocols/binary-cache/narinfo.md`, `package-management/` (GC, roots, profiles), `architecture/architecture.md`, `advanced-topics/{diff-hook,eval-profiler}.md`, release notes 2.30–2.36 (headlines in full, bodies where cited); `src/nix/flake.md`; source files in `src/libexpr/` and `src/libstore/gc.cc` as cited; `CONTRIBUTING.md`. Not read: the generated built-ins reference as a page (doc strings in `primops.cc` were read for the builtins cited), `command-ref/` beyond what is cited, `installation/`, `development/`.
- Nixpkgs `master` at `dbdebca8`: `lib/{modules,types,options,fixed-points,customisation}.nix` (relevant parts), `lib/tests/modules.sh`, `doc/module-system/module-system.chapter.md`, `doc/using/{overlays,overrides}.chapter.md`, `doc/stdenv/cross-compilation.chapter.md` (introduction and splicing), NixOS manual development chapters (writing modules, option declarations and definitions, assertions, freeform modules, modular services, system switch, state revision, writing tests). Not read: the full stdenv chapter, most of cross-compilation, the NixOS user chapters.
- RFCs from https://github.com/NixOS/rfcs: 62 (content-addressed paths), 92 (plan dynamism), 136 (stabilise incrementally), 166 (formatting), 42 (settings options, downloaded, not read in detail). RFC 49 (flakes) was closed and is not in the repository.
- Eelco Dolstra, *The Purely Functional Software Deployment Model*, PhD thesis, 2006, https://edolstra.github.io/pubs/phd-thesis.pdf: chapters 1 (start), 3 (read in full), §4.4 (read in full), §5.6 (read in full), table of contents. **Not read in full**: the rest of chapters 2, 4–11 (about 230 of 280 pages were not read word by word). The brief asked for a full reading; this is a gap.
- Dolstra, Löh, Pierron, *NixOS: A Purely Functional Linux Distribution*, JFP 2010, https://edolstra.github.io/pubs/nixos-jfp-final.pdf: abstract, §6 and §8 in full; §3–5 skimmed.
- Mokhov, Mitchell, Peyton Jones, *Build Systems à la Carte*, ICFP 2018: §4.2.4, Table 2, §5.4 and related work on Nix.
- Nickel, clone of https://github.com/tweag/nickel at `ad5669bf`: manual pages cited on [modules](modules.md#sources).
- GNU Guix Reference Manual, "G-Expressions" (version 1.5.0 page), read in full.
- Snix, clone of https://git.snix.dev/snix/snix at `a05e4a25` (2026-12-16): README, eval docs, castore docs, 2026-11-30 update.
- Web, fetched or searched 2026-12-20 (summaries; flagged where used): Lix 2.95/2.96 posts; Determinate Systems blog (3.23.3 changelog, CNSA post); NixOS 26.11 announcement; Guix 1.5.0 announcement; NixOps4 repository and manual; Terranix; deploy-rs; Colmena; reproducibility.nixos.social; arXiv 2501.15919 abstract.

Not verified: Lix's fork point; Snix's Wasm build of snixbolt; language-server features (nil, nixd); Guix's full-source bootstrap claims; absolute memory figures for evaluating NixOS or Nixpkgs.
