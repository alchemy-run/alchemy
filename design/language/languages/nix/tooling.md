# Nix: tooling

Nix's tooling is a store, a daemon, two command-line interfaces, a package collection, and a long-running argument about flakes. Code lives in ordinary files and Git; the content-addressed store holds build *results*, not source definitions, so it is a build cache with closures rather than a codebase store like Unison's or Ship's. **Flakes** add a standard entry point (`flake.nix`), pinned inputs (`flake.lock`) and an evaluation cache; in upstream Nix 2.36 they are still an experimental feature six years after RFC 49 was closed, while Determinate Nix ships them as stable and Lix has frozen them to move them into a plugin. Nixpkgs (the package set) and Hydra (its CI) are the largest users of everything. Recent additions: an official formatter (RFC 166), a sampling evaluation profiler, better error traces, a Rust installer, and in 2026 an explicit policy that AI-assisted contributions need a responsible human. This page describes each part and what it suggests.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run).

## 1. Where code lives

Nix source is files in a Git repository. The store never holds definitions as units; it holds whole source trees as store objects (a flake's source, a `fetchGit` input) addressed by the NAR hash of the tree.

| | Nix | Unison / Ship |
| --- | --- | --- |
| Unit stored by hash | A build output or a whole source tree | One definition |
| Identity of code | Path in a repo + Git revision; `narHash` of the tree | Hash of the definition's syntax tree |
| Incremental re-evaluation | None below the flake level | Per definition |
| What is shipped to a machine | A store closure (built files) | A closure of definitions by hash |

See [unison tooling](../unison/tooling.md#1-the-content-addressed-codebase) and [ship tooling](../ship/tooling.md) for the other side. The overlap is real: both Nix and Unison name things by hashes of their inputs and copy closures between stores. The difference is granularity (a package vs a function) and what is hashed (a build recipe vs a definition).

## 2. Two CLIs

| Command family | Status (Nix 2.36) | Examples |
| --- | --- | --- |
| Legacy: `nix-build`, `nix-instantiate`, `nix-env`, `nix-store`, `nix-shell`, `nix-collect-garbage` | Stable | `nix-build -A hello`, `nix-env --rollback` |
| New: `nix build`, `nix develop`, `nix flake …`, `nix store …`, `nix profile …` | Behind the `nix-command` experimental feature | `nix build .#hello`, `nix why-depends`, `nix store gc --dry-run` |

RFC 136 (stabilise incrementally) proposed doing the store-only CLI first, then the language-level CLI, then flakes last, because "Flakes are obviously the most controversial, and so they are saved for last". As of 2.36, `nix-command` and `flakes` remain in the experimental-features list (`src/libutil/experimental-features.cc`).

## 3. Flakes

A flake is a directory with `flake.nix`: inputs, and an `outputs` function. **(real, Nix manual, `nix3-flake`)**

```nix
{
  description = "A flake for building Hello World";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-20.03";
  outputs = { self, nixpkgs }: {
    packages.x86_64-linux.default =
      with import nixpkgs { system = "x86_64-linux"; };
      stdenv.mkDerivation {
        name = "hello";
        src = self;
        buildPhase = "gcc -o hello ./hello.c";
        installPhase = "mkdir -p $out/bin; install -t $out/bin hello";
      };
  };
}
```

`flake.lock` is a JSON graph "isomorphic to the graph of dependencies of the root flake", mapping each unlocked input (`github:NixOS/nixpkgs/nixos-20.03`) to a locked one (`rev`, `narHash`). Evaluation of a flake is pure by default, and the evaluation cache is keyed by the hash of the locked flake.

| Flakes give | Flakes cost |
| --- | --- |
| A standard schema of outputs (`packages`, `nixosConfigurations`, `devShells`, `checks`) | The schema is convention; `nix flake check` knows some of it |
| Pinned, hashed inputs and an update command | Copying sources to the store on every evaluation (fixed lazily in 2.35: "made flakes unusable in large repositories") |
| Pure evaluation and an eval cache | Inputs cannot be computed (no function calls outside `outputs`); Lix 2.96 relaxed this and broke compatibility |
| Composition by input `follows` | A single community fight for six years |

Status in December 2026:

| Implementation | Flakes |
| --- | --- |
| Nix 2.36 | Experimental (`--extra-experimental-features 'nix-command flakes'`) |
| Determinate Nix 3.25 | Stable; also experimental "baked flakes" (outputs evaluated ahead of time) |
| Lix 2.95/2.96 | "The Flakes feature set is frozen so it can be pulled out into a separate plugin"; 2.96 allows `let` and interpolation in `inputs` |

RFC 49 (flakes) was closed without merging; the manual now uses "flake" throughout anyway. The lesson for a designer is about governance as much as design: a feature that fixed real problems (pinning, purity, a standard entry point) shipped as "experimental", became the de facto default, and then could not be changed or stabilised without breaking its users.

## 4. Nixpkgs, Hydra, releases

Nixpkgs is one Git repository holding the package set, the NixOS modules and `lib`. NixOS 26.11 "Zokor" (2026-12-03) reports "3348 contributors and 73910 commits" and 8,486 packages added, 23,965 updated, 3,098 removed in the cycle (official announcement via search summary). Hydra builds every package for each channel, and channel updates wait for a set of required jobs (including NixOS VM tests) to pass. The binary cache (`cache.nixos.org`) makes the store's input addressing pay off: most users never build.

## 5. Editor, REPL, debugger, profiler

| Tool | What it does | Source |
| --- | --- | --- |
| `nix repl` | Interactive evaluation; 2.34 added `inherit` and multiple bindings; `:r` reloads files | Release notes |
| Debugger (`--debugger`) | Breaks on errors with the environment in scope; Lix 2.96: "more stable", relative frame movement | Lix 2.96 notes |
| Eval profiler (2.30) | `--eval-profiler flamegraph` samples the Nix call stack; output for `flamegraph.pl` | Manual, `advanced-topics/eval-profiler.md` |
| Error traces | 2.36: selection site and definition site, instantiated derivations, start of infinite recursion | Release notes |
| Lints (2.34) | `lint-url-literals`, `lint-short-path-literals`, `lint-absolute-path-literals` | Release notes |
| Formatter | RFC 166: a "standard Nix format", an "official Nix formatter", Nixpkgs reformatted | RFC 166 |
| Language servers | nil and nixd exist (option completion from declarations in nixd); not read for this page | — |

With no types, editor help is limited to syntax, scope, and whatever a server can evaluate. Option declarations in the module system are the richest typed information in the ecosystem, and they are used for the generated NixOS options manual.

## 6. Installation and distribution

Nix 2.34 put a Rust installer, derived from Determinate Systems' installer, in beta; 2.36 ships it with releases. The installer can uninstall (`/nix/nix-installer uninstall`), a capability the old script lacked. Nix 2.35 added FreeBSD sandboxing; 2.36 added powerpc64 binaries. Determinate Nix is a downstream distribution with its own release line (3.25.0 on 2026-12-16 stabilised post-quantum "CNSA" signing).

## 7. Stability policy and governance

Experimental features are named, documented, and gated by a setting; the feature list in 2.36 includes `ca-derivations`, `impure-derivations`, `flakes`, `fetch-tree`, `nix-command`, `git-hashing`, `recursive-nix`, `fetch-closure`, `dynamic-derivations`, `pipe-operators`, `external-builders`, `blake3-hashes`. The experimental label allows breaking changes, which RFC 136 restated: "we are allowed to make breaking changes to experimental features, which includes both the new CLI and Flakes, until they are stable". In practice the label has lasted years for widely used features.

Governance has split implementations three ways (Nix, Lix, Determinate Nix) plus a rewrite (Snix). Lix explicitly warns that flakes using its relaxed `inputs` rule "may no longer be able to evaluate" elsewhere. Snix's response is an implementation-agnostic language test suite.

## 8. AI and agent workflow

Nix 2.36 "Establish AI policy". **(real, `CONTRIBUTING.md`)**

> Every contribution to Nix [...] must have a responsible person in the loop who is accountable for that contribution and reviews it before submission, and must transparently disclose any non‐trivial use of automation to produce it, including but not limited to LLM‐based AI tools.
>
> Human communication must remain human. Pull request / issue descriptions and comments, documentation, commit messages, and code comments must be human-authored.

On the technical side, Nix's properties suit agents: an environment is data (`flake.nix` + `flake.lock`), builds are sandboxed and attributable to declared inputs, and `nix develop` gives a reproducible shell. There is no structured edit protocol, no typed API for an agent to query beyond evaluation, and errors are text.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Pin every external input by hash in a lock file, updated by a command | Reproducible planning; review of dependency changes as diffs | Lock churn; a resolver |
| A standard entry-point schema with typed outputs (what flakes lack) | Tools know what `packages` or `deployments` are | A schema to evolve |
| Stabilise features in small layers with a time limit on "experimental" (RFC 136's lesson) | Avoids de facto standards that cannot change | Slower shipping |
| An official formatter and test suite before a second implementation appears | Less fragmentation | Upfront work |
| Content-address definitions, not just build outputs | Incremental evaluation and fine-grained caching (Unison/Ship), which Nix lacks | A codebase store and its tooling |
| A disclosure-and-accountability rule for AI contributions | Clear norms | Enforcement relies on honesty |

## Sources

- Nix (clone at `2984107c`): `src/nix/flake.md` (flake format, lock files), `src/libutil/experimental-features.cc`, `doc/manual/source/advanced-topics/eval-profiler.md`, `CONTRIBUTING.md` (AI policy), release notes 2.30–2.36
- RFCs: 136 (stabilise incrementally, read: summary, high-level design), 166 (Nix formatting, summary and motivation), https://github.com/NixOS/rfcs; RFC 49 (flakes) closed, noted in RFC 136
- NixOS 26.11 release, https://nixos.org/blog/announcements/2026/nixos-2611/ (via search summary)
- Lix 2.95 and 2.96 release posts, https://lix.systems/blog/2026-03-25-lix-2.95-release/ and https://lix.systems/blog/2026-10-13-lix-2.96-release/ (via search/fetch summaries)
- Determinate Systems: https://determinate.systems/blog/determinate-nix-cnsa-stable/, https://determinate.systems/blog/changelog-determinate-nix-3-23-3/ (via search/fetch summaries); https://zero-to-nix.com/concepts/flakes/ (flakes stable in Determinate Nix)
- Snix 2026-11-30 status update (clone at `a05e4a25`)
- In this repo: [unison tooling](../unison/tooling.md), [ship tooling](../ship/tooling.md), [perspectives/tooling](../../perspectives/tooling.md)
