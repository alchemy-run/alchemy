# Nix: verification

Nix has no prover, no contracts language and no kernel. What it verifies is not program behaviour but **the integrity and repeatability of builds**: that a store object's bytes match its name (content addressing, signatures), that a build depends only on declared inputs (sandboxing, the closure property), and, as an empirical property checked by rebuilding, that the same derivation gives the same bytes (`--check`, the r13y reports, academic studies). For whole systems, NixOS has **VM tests**: a test is a module that boots virtual machines from real NixOS configurations and runs a Python script against them, and Nixpkgs runs hundreds of them in CI. The formal side is small but real: the thesis gives an operational semantics for the language and the store, and the current manual specifies derivation resolution as inference rules and input addressing as a quotient. This page covers what is checked, how, and how far to trust it.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run).

## 1. What Nix verifies

| Property | Mechanism | Strength |
| --- | --- | --- |
| Bytes match the name (content-addressed objects, fixed outputs) | Hash on add and on substitution | Cryptographic |
| Bytes came from a trusted builder (input-addressed objects) | ed25519 signatures on narinfo (`Sig:`), `trusted-public-keys` | Trust in key holders |
| Build saw only declared inputs | Sandbox: only the input closure in the store, no network, cleared environment | OS-enforced on Linux (namespaces), weaker on macOS |
| Runtime closure complete | Reference scanning; `allowedReferences`, `disallowedRequisites`, `maxClosureSize` checks | Conservative; fails on hidden pointers ([store](store.md#references-are-found-not-declared)) |
| Plan fixed before build | Pure evaluation, lock files, IFD forbidden in CI | Enforced by settings |
| Same derivation → same bytes | Not enforced; measured by rebuilding | Empirical: 69–93% bitwise across Nixpkgs history |
| Configuration invariants | Module `assertions`, option types | Runtime checks during evaluation |
| System behaves correctly | NixOS VM tests | Testing |

### Reproducibility is checked by rebuilding

`--check` rebuilds a path that is already valid and compares. **(real, Nix manual, "Verifying Build Reproducibility")**

```console
$ nix-build ./deterministic.nix --attr unstable --check
checking outputs of '/nix/store/cgl13lbj1w368r5z8gywipl1ifli7dhk-unstable.drv'...
error: derivation '/nix/store/cgl13lbj1w368r5z8gywipl1ifli7dhk-unstable.drv' may
not be deterministic: output '/nix/store/krpqk0l9ib0ibi1d2w52z293zw455cap-unstable' differs
```

A `diff-hook` can print the difference. The MSR 2025 study used exactly this mechanism across 709,816 rebuilds. The figures are in [store](store.md#reproducibility-evidence).

The build-trace page states the limit of any such check: a different result "doesn't mean the original entry was a 'lie', because the derivation being built may be non-deterministic", so trusting someone else's build is "a fundamentally subject policy choice". The verified property is "these bytes are named by this hash", not "this derivation produces these bytes".

## 2. NixOS VM tests

A NixOS test is a module whose `nodes` are NixOS configurations and whose `testScript` drives them. **(real, NixOS manual, "Writing Tests")**

```nix
{
  nodes = {
    vm1 = { config, pkgs, ... }: { /* ... */ };
    vm2 = { config, pkgs, ... }: { /* ... */ };
  };
  containers = {
    container1 = { config, pkgs, ... }: { /* ... */ };
  };
  testScript = ''
    Python code…
  '';
}
```

**(sketch)** of a typical script, following the manual's test-driver API:

```python
machine.wait_for_unit("nginx.service")
machine.wait_for_open_port(80)
client.succeed("curl --fail http://machine/")
```

Each test is a derivation: building it boots QEMU VMs (or systemd-nspawn containers) inside the build sandbox, so a passing test is cached by the hash of every input, and changing any package in a test's closure re-runs it. Tests are run with `nix-build -A nixosTests.hostname` or, outside Nixpkgs, `pkgs.testers.runNixOSTest`. The NixOS paper notes the original motivation: VMs built from the same configuration as real machines.

| Strength | Limit |
| --- | --- |
| Tests real services on real kernels with real networking between nodes | Slow (boots VMs); needs KVM for speed |
| Cached by content: unchanged test closures are not re-run | Nondeterministic tests (timing) become flaky cached results |
| Same module as production | `testScript` is an untyped Python string |

## 3. Flake checks and evaluation checks

`nix flake check` evaluates every output and builds `checks.<system>.*` derivations. A check is just a derivation that must build. Since 2.32 it "skips derivations that can be substituted". Evaluation itself is a check: an option type error, a failed assertion or a missing `callPackage` argument fails before any build.

## 4. Formal semantics

The thesis gives two semantics:

| Object | Formalisation |
| --- | --- |
| Nix expression language | Small-step rewrite rules (β-REDUCE, SELECT, REC, IMPORT, …) and a proof that "All substitution terms occurring during evaluation are closed" (Theorem 2, §4.4) |
| Store | Set-theoretic definitions of closure, validity, substitution, GC liveness; the extensional and intensional models (ch. 5–6) |

The 2026 manual adds formal rules for the store. Resolution is a small-step relation, confluent, with a termination caveat. **(real, `store/resolution.md`, rule in prose)**

```
s ∈ store-path   *s ∈ derivation   *s resolved   build-trace[s][o] = t
──────────────────────────────────────────────────────────────────────  (output path resolution)
                            (s, o) ⇝ t
```

> For static derivations graphs, complete resolution is indeed total [...] For dynamic derivation graphs, however, this is not the case — resolution is not guaranteed to terminate.

Input addressing is defined as a quotient with inference rules for when two derivations are equivalent ([store](store.md#the-hash-scheme)). None of this is mechanised in a prover that this research found.

## 5. Trust and the bootstrap

Every build starts from a **bootstrap seed** (prebuilt binaries that build the first compiler). Nix's sandbox checks inputs are declared, not that the seed is honest. Guix has pushed further on this: secondary coverage of Guix 1.5.0 (2026-01-23) says Zig and Mono "now have full-source bootstraps", continuing Guix's reduced-binary-seed work (not verified in primary sources for this page).

The daemon is a large trusted component. 2026 saw several privilege-escalation fixes in Nix, Lix and Determinate Nix daemons ([store](store.md#8-the-daemon-and-multi-user-trust)). Unlike a proof kernel, there is no small checker that re-validates what the daemon does.

## 6. Contracts: Nickel

Nickel, the Nix-adjacent configuration language, has the strongest checking story in this family: contracts with blame for data, and gradual static typing for functions ([modules](modules.md#nickel-contracts-plus-merge)). Contracts are runtime checks, lazy, and point at the offending field. There is no prover.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Treat reproducibility as a property to verify by independent rebuild, and record results | Detects nondeterminism and tampered builds | Doubles build cost for checked paths |
| Separate "named by content" (checkable by anyone) from "produced by this recipe" (needs trust or rebuild), and say which a verdict relies on | Honest trust reporting, like a proof's axiom list | Two kinds of identity in the store |
| Integration tests as cached derivations over the production configuration | Tests re-run only when their closure changes | Needs hermetic test environments (VMs, emulators) |
| Specify the store and build semantics formally early (the manual's 2025–2026 rules came 20 years late) | Second implementations and CA derivations agree | Effort; Nix shows it pays off when stakes rise |
| Close the gap between "assertions" and proofs: module invariants as laws checked by SMT | Cross-module configuration errors found before deploy | Needs a typed configuration language |

## Sources

- Nix manual (clone at `2984107c`): `advanced-topics/diff-hook.md` (read in full), `store/build-trace.md`, `store/resolution.md`, `store/building.md`, `store/derivation/outputs/input-address.md`; release notes 2.32 (`nix flake check`)
- Nixpkgs: `nixos/doc/manual/development/writing-nixos-tests.section.md` (structure, calling tests; test-driver API names from general knowledge, so the Python snippet is a sketch), `nixos-tests.chapter.md`
- Dolstra, PhD thesis (2006): §4.3–4.4 semantics and closedness theorem; chapters 5–6 (store models)
- Malka et al., MSR 2025, https://arxiv.org/abs/2501.15919 (abstract)
- Guix 1.5.0 release, https://guix.gnu.org/blog/2026/gnu-guix-1.5.0-released/ (via search summary; bootstrap claim secondary)
- Nickel manual: `contracts.md`, `correctness.md`
