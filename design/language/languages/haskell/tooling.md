# Haskell (GHC): tooling

Haskell's tooling is a set of separately governed projects around one compiler: **GHCup** installs toolchains, **Cabal** (and the older **Stack**) builds packages from **Hackage**, **Stackage** publishes curated snapshots, **HLS** is the language server, **Haddock** generates docs and **Hoogle** searches the whole package set *by type*. Language changes go through the **GHC proposals** process and library changes through the **Core Libraries Committee**; the Haskell Foundation's stability work produced a stability principle (GR1), a split of `base`, and in 2025 the first long-term-support GHC series (9.14). For a content-addressed codebase design the most relevant pieces are Hoogle (type-directed search over a package database) and the long struggle with compile times and upgrade breakage. Back to [overview](overview.md).

Snippets are **(real)** when copied from a cited source, **(sketch)** when written for this page.

---

## 1. Installing and building

### GHCup

GHCup installs GHC, cabal-install, Stack and HLS side by side and switches versions (`ghcup install hls --set 2.15.0.0`). Release announcements in 2026 are distributed "through GHCup" and as bindists on downloads.haskell.org; the wasm and JS cross-compilers are *not* in the bindists (see [runtime](runtime.md#3-targets)).

### Cabal and Hackage

A package is described by a `.cabal` file (components: library, executables, test suites; `build-depends` with version bounds; `default-language: GHC2024`; `default-extensions`). `cabal-install` resolves a build plan against **Hackage** (the central package archive, with revisions that let maintainers edit version bounds after release) and builds in a content-hashed store ("Nix-style local builds"). cabal-install 3.18.1.0 (announced 2026-08-13) bypasses the old `Setup` interface for most builds, ships a new `cabal.project` parser, raised the floor for building Cabal itself to GHC 9.4, and implements version 2 of the GHC jobserver protocol: GHC 10.0's `-jsem` "needs cabal-install 3.18 or later; otherwise GHC warns and compiles sequentially".

### Stack, Stackage and Nix

**Stackage** publishes snapshots (LTS and nightly) of package versions that build together; **Stack** builds against a snapshot for reproducibility. Nix users build with nixpkgs' `haskellPackages` or IOG's `haskell.nix`. Three build tools, two curation models, and Hackage revisions are the reason "which versions build together" is a recurring cost.

## 2. Editor and REPL

### HLS

The Haskell Language Server (HLS) runs GHC's type checker on edits (via `ghcide`) and adds plugins: refactorings, hole fits, Liquid Haskell diagnostics through the plugin mechanism, formatters. 2026 releases: 2.13 (January), 2.14 (April: support for `ExplicitLevelImports`, faster multi-component start-up), 2.15 (September/October: a case-split plugin for GHC 9.14 written in GSoC 2026, an export plugin, Ormolu/Fourmolu on 9.14). HLS links against a specific GHC's internals, so each GHC release needs an HLS release; GHC 10.0.1-rc1 notes that "HLS support for 10.0.1 is unblocked by the new linkable reloading/unloading work". Template Haskell is the main source of slow IDE responses: proposal #682's motivation cites HLS having to compile "a large number of modules … cautiously … to bytecode" when TH is enabled.

### GHCi

GHCi is the bytecode-interpreted REPL; it is also the engine that runs Template Haskell splices. 9.14 brought "Many performance and correctness improvements in the bytecode interpreter", multiple home units, numeric error codes for GHCi messages, and a debugger with `:stepout` and every `do` statement as a breakpoint, "setting the groundwork for integration with Debug Adapter Protocol". 10.0 adds bytecode libraries so dependencies need not be compiled to native code for interpretation. Typed holes (`_`) and `:type +d` make GHCi a type-directed exploration tool.

## 3. Documentation and search

### Haddock

Haddock renders module documentation from comments (`-- |`), including doctests (`>>>` examples, checked by `doctest`/`cabal-docspec`). Hackage hosts generated docs for every package version.

### Hoogle: search by type

Hoogle indexes the type signatures of Hackage (or a local package set) and answers queries by *type*, tolerating renamed type variables, argument order and missing constraints. **(real, hoogle.haskell.org JSON API, 2026-12-20)**

```
query: (a -> b) -> [a] -> [b]
  base Prelude map :: (a -> b) -> [a] -> [b]
  base Data.List map :: (a -> b) -> [a] -> [b]
  ...
query: k -> Map k v -> Maybe v                 (no Ord constraint, v instead of a)
  containers Data.Map.Lazy lookup :: Ord k => k -> Map k a -> Maybe a
  containers Data.Map.Strict lookup :: Ord k => k -> Map k a -> Maybe a
  rio RIO.Map lookup :: Ord k => k -> Map k a -> Maybe a
query: [a] -> Int -> Maybe a
  base Data.List (!?) :: [a] -> Int -> Maybe a
  safe Safe atMay :: [a] -> Int -> Maybe a
  extra Data.List.Extra (!?) :: [a] -> Int -> Maybe a
```

Type-directed search works because Haskell signatures are informative (parametricity, explicit effects in `IO`), and because the index is built from compiled interface data rather than text. A content-addressed codebase that stores elaborated types alongside hashes could offer the same query natively; Unison's `find` by type is the existing precedent (see `languages/unison/tooling.md`).

## 4. Formatting and linting

**Ormolu** (Tweag) is an opinionated formatter with almost no configuration; **Fourmolu** is its configurable fork; both had to be updated for 9.14 syntax. **HLint** suggests simplifications. GHC's own warnings carry stable numeric codes since 9.6 (`[GHC-12345]`, documented at the Haskell Error Index), which tooling and agents can key on.

## 5. Language governance and stability

### Extensions, editions and proposals

Language changes are made as **extensions** (132 in the 9.14 table) proposed through the **GHC proposals** process (a GitHub repository, steering committee review, an accepted-proposal document that records `date-accepted` and `implemented` versions). **Language editions** (`Haskell2010`, `GHC2021`, `GHC2024`) bundle extensions; GHC 10.0 makes `GHC2024` the default. Several features remain marked *Experimental* years after release (`LinearTypes`, `OverloadedRecordUpdate`, `RequiredTypeArguments`).

### Stability principles and the base split

The proposals repository's principles define **GR1**: upgrading GHC should not break a stable package whose dependencies still work, with explicit carve-outs for experimental features, for packages using `ghc-experimental` or `ghc-internal`, and for warnings. Haskell Foundation tech proposal 051 split the standard library into `base` (stable, owned by the Core Libraries Committee), `ghc-internal` (implementation) and `ghc-experimental` (new APIs, weaker guarantees, curated by the GHC team). 9.14 notes `ghc-prim` "is now a legacy interface".

### LTS releases

GHC 9.14 is described as the first long-term-support series (9.14.1 in December 2025, 9.14.2 on 2026-12-01, the latter several months late), and the "supermajor" renumbering of 9.16 to **10.0** reflects that "a supermajor series now ends with its LTS release" (ghc-devs, March 2026, as summarised in search results). 10.0.1 is at release candidate 1 (2026-12-15) with a final release hoped for "very early in the new year".

## 6. Compile times and upgrade cost

No authoritative compile-time numbers were found for this page; the evidence is structural:

| Cost driver | Evidence |
| --- | --- |
| Template Haskell forces object code for every import and serialises the build graph | Proposal #682 motivation; `ExplicitLevelImports` (9.14) |
| Type-level programming and `Generic` scale super-linearly with type size | `large-records` (Well-Typed) exists to address it |
| Specialisation and inlining across modules (`-fexpose-all-unfoldings`, `SPECIALISE`) | 9.12 added `-fexpose-overloaded-unfoldings` as a lighter alternative |
| Plugins and HLS track GHC internals | LH, HLS and effect plugins need releases per GHC version; Tweag quantified LH upgrade costs |
| Parallel builds across packages | `-jsem` jobserver (9.8, v2 in 10.0) shares cores between GHC processes |

## 7. AI and agent workflow

Nothing GHC-specific was found beyond the general properties that help agents: numeric error codes with an online index, typed holes that list valid fits, Hoogle's JSON API for type search, and HLS's code actions. No official agent integration was found.

## What to take (options)

- **Search by type over the whole package set** (Hoogle), with fuzzy matching on variables, constraints and argument order.
- **Stable numeric error codes** with a public index.
- **Explicit stability tiers in the standard library** (`base` / `ghc-experimental` / `ghc-internal`) and a written upgrade principle (GR1).
- **Language editions** to name curated feature sets.

## What to leave (options)

- **Several build tools and curation schemes** for one ecosystem.
- **Tools that link against compiler internals** (HLS, LH, plugins) without a stable API, so each compiler release waits on them.
- **Version-bound revisions on a mutable archive** as the compatibility mechanism; a content-addressed store makes "which code" unambiguous instead.

## Sources

All read 2026-12-20.

- GHC 9.14.1/9.14.2 release notes (GHCi, bytecode interpreter, `ghc-prim` legacy status); GHC 10.0.1-alpha1 and rc1 announcements (GHC2024 default, `-jsem` v2, bytecode libraries, HLS note).
- GHC proposal #682 (motivation on IDE cost); GHC proposals principles (GR1), via search summary of https://ghc-proposals.readthedocs.io/en/latest/principles.html; Haskell Foundation tech proposal 051, via search summary.
- HLS release summaries: blog.haskell.org posts for 2.13.0.0, 2.14.0.0, 2.15.0.0 and the 2.15 Discourse thread (via search results).
- cabal-install 3.18.1.0 and 3.18.2.0 announcements (via search results).
- Hoogle JSON API queries run on 2026-12-20 (output above).
- GHC 9.14.2 User's Guide `exts/table` (extension count).
- Not read in full: the GHC proposals process README, Stack and Stackage documentation, Haddock and Hoogle manuals, Ormolu/Fourmolu READMEs; statements about them are general descriptions. The LTS and renumbering rationale is from discourse/ghc-devs summaries, not the primary thread.
