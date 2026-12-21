# Blood: tooling

The definition-addressed store, incremental rechecks, testing, packages, and the `blood` CLI. Back to [overview](overview.md). How the store keys derived code is on [metaprogramming](metaprogramming.md#7-comptime-and-the-content-addressed-store); the tools written in Blood are on [runtime](runtime.md#tools-written-in-blood).

Labels: **Real**, **Verified**, **Claimed**, **Inferred**, **Sketch**, **Unknown** ([overview](assessment.md#labels)).

**What was read for this page.** The compiler's verb table, every usage line and global-flag text, the `blood guide` workflow section and scaffold, and every diagnostic mentioning store, branch, checkout, lineage, hash, sign, trust, package, manifest, import, rename, test, seed, replay, lint or bench (~400); the layout of the released std store (file names, headers, the 16 `proofs/` files by name); the compiler's hashed symbol names grouped by module; std `test.blood`, `tape.blood`, `draw.blood`; `pkg/verify/README.md`; all 41 public `package.blood` files and crypt's `workspace.blood`.

---

## The definition-addressed store

### What is claimed

From Kit's posts and the site (Claimed):

- "sqlite-stored content-addressable code"
- "one definition per hash, so a one-file edit is rechecked in 32 ms"
- "zero-cost worktrees, semantic merging"
- three modes: "file-first, git mirror, and full on blood store mode"
- "code as a database of hashed definitions, so any test only ever runs once" (Joel Hooks interview description)
- code is "stored in abstract tree form"; "The AST approach comes straight from Unison"

The 0.0.4 compiler contains no "sqlite" string at all (Verified absence); its store is its own format, called K2 (below). The other claims are largely borne out.

### What the 0.0.4 compiler shows

**Files stay the editing surface.** The store is synced from the working tree, and every verb works on a checkout:

```text
// Real: blood guide
Workflow (auto-syncs disk; --frozen skips):
  blood load .                  bind and check the whole checkout
  blood check [PATH|SYM...]     types+ownership (--fix, --verbose)
  blood test [-k SUBSTR] [TGT]  tests (--show-output, --list, --trace; dbg(expr) prints)
  blood show <sym>...           source, --sig, --callers, --expanded derives
  blood map [--sig] [PATH|GLOB] tree, deps, hotspots, definition sigs
```

```text
// Real: diagnostics
: the store is behind the working tree (…
… changed on disk since the checkout was read; run blood load . first
edit the files on disk, then run `blood check` and `blood test`
the store refused a read or write: retry, and if it repeats run `blood load .` to rebuild the store from source
```

**Branches live in the store.** `--branch NAME` selects one; a branch has a head, a checkout it was loaded from, and a lock ("this K2 store belongs to another branch", "concurrent update conflict on branch", "unsaved edits merge 3-way", Real). The store is a write-ahead log plus pack files (`k2.wal.head.v4`, `k2.wal.frame.v4`, `std.pack`, `memo.pack`, `intern.pack`, `backing.pack`, Verified). `--db DIR` or `BLOOD_DB` points elsewhere (Real).

**Identity has two parts.** Each definition has a content hash and a **lineage** that survives renames and moves (`b2.store.lineage.v2`; "rename refused: projection would lose the identity of …"; `std.meta.Field.born`, "the name it was declared with, which a rename edit keeps", Real/Verified). The compiler's own functions are named `module.name#<12 hex>`, e.g. `blood.own.check_body_rules_in#00071f580194` (10,185 symbols, Verified), so 48 bits of a definition hash ride along with each printed name. The hash function for definitions is **Unknown**; std has BLAKE3, and package pins are `blake3:` plus 64 hex digits (Real), so BLAKE3 is likely (Inferred, medium).

**The store keeps source text.** The released std store holds, per definition, its `namespace` line and source text with doc comments (Verified: our extractor recovered 8,874 such texts). Kit's "abstract tree form" is the checked representation; source text is kept beside it, which is how `blood show` prints a definition (Inferred, high).

**The released std store** (Verified file layout):

| File | Size | Likely role (Inferred) |
| --- | ---: | --- |
| `k2-std/<id>/std.pack` | 20.8 MB | definitions: source text and checked forms |
| `std.paths` | 3.9 KB | the 184 source file paths |
| `std.names`, `std.sources` | 4.2 MB, 1.9 MB | hash-indexed tables of names and sources |
| `backing.pack`, `genesis.k2` | 9.5 MB, 2.1 MB | the sealed base the user's store mounts |
| `proofs/<id>/memo.pack`, `intern.pack`, `std.front`, `std.proof`, `behavior-N` (11) | ~50 MB together | cached check, proof and test results for std |
| `sysroot.k2` | 4 KB | the manifest that authenticates the std store to the compiler |

The directory names are 40-byte strings of four LEB128-encoded 64-bit words, a 256-bit identifier (Verified encoding; meaning Inferred). A store is tied to the compiler that wrote it: "its stored definitions and hashes may not mean the same thing, so load the checkout into a fresh store or read it with the compiler that wrote it" ("store vintage", Real). The sysroot is signed: "the K2 sysroot manifest does not authenticate" (Real).

### The site's recheck demo

The site's demo graph has six definitions with stable ids (`text #01` … `export #06`) and three edit kinds (Claimed):

| Edit | Rechecks | Tests rerun |
| --- | --- | --- |
| rename | none (id stable) | none |
| body only | the definition | its own tests |
| signature | the definition plus transitive callers | tests reached through them |

The compiler confirms the categories. `blood check --why-rechecked` explains a recheck, and "the recheck refused the edit: a structural, signature, callee, template or pinned change, or a receipt it reads is absent" names the cases that fall back to a wider check (Real). Test verdicts are cached and invalidated per definition: "untested definitions were not checked; run blood check && blood test for a whole-workspace verdict", "no pass is trusted until that run passes too" (Real). The 32 ms figure is **Unverified**.

### Git and sharing (Real)

The store sits beside git, not in place of it. `blood setup-git [--local | --global]` installs `blood merge-driver`, a git merge driver over definitions (`--style merge|diff3|zdiff3`, Real usage). Code moves between stores as signed bundles: the `forge` module has `push`, `pull`, `pack`, `summary`, `trust` and `key` operations, ed25519 keys (`blood key new NAME | pub KEY-FILE`), trust files, manifests with roll-back protection ("remote latest manifest rolled back below local push floor"), and PR views (`blood.forge.diff_pr_views`, `render_pr_summary`) (Real usage + Verified symbols). This is **Inferred (medium)** to be the "semantic merging" and sharing Kit described; nothing public documents it.

---

## Packages (Real)

A package is a directory with `package.blood`, whose content is a Blood value. A workspace lists packages.

```blood
// Real: `blood guide`, canonical package.blood
Package { name: "app" }

// Real: anomalyco/crypt workspace.blood (abridged)
Workspace {
    members: ["pkg/abi", "pkg/tls", "pkg/http", "pkg/ui", "pkg/sqlite", "libs/ws", "libs/relay", "client"]
    default: ["client"]
}
```

Fields seen across the 41 manifests: `name`, `version`, `entry` (the root definition, `"crypt.main"`), `src`, `deps: [Dep { name, path, caps, allow_ffi }]`, `caps`, `test_caps`, and `ffi: .Some { value: Ffi { symbols, macos/linux/windows: Link { c_sources, c_flags, libs, frameworks } } }` (Real). Capabilities are granted per dependency ([effects](effects.md#capabilities-in-the-package-manifest-real)). External dependencies are locked: "external package dependencies must use locked names, not paths", "external dependency needs blood pkg lock, then blood pkg fetch", and a fetched package needs a "package provenance receipt" (Real). Package hashes are `blake3:` plus 64 lower-case hex digits (Real).

---

## Testing

Tests are top-level `test "what it shows" { … }` blocks in `<module>_tests.blood` beside the module (thermite CONTRIBUTING). `assert` resolves through the `std.test.Asserts` service, wired automatically in a test block; a helper that asserts declares `needs { std.test.Asserts }` (Real diagnostic). `?` in a test fails it; `dbg(expr)` prints. The corpus has 2,459 test blocks (Verified census).

```text
// Real: blood test usage
[TARGET...] [-k TEXT] [--all-reaching] [--list] [--seeds START:COUNT | --search N|Ns | --replay TOKEN] [--engine vm|native|release|guarded] [--trace] [--timeout SEC|TEST=SEC]... [--show-output]
```

| Mechanism | What it is | Label |
| --- | --- | --- |
| Layers as fakes | `provide { std.r#test.FixedClock, std.r#test.NoSleep } { … }`; `std.sim.Env` for a whole simulated machine | Real |
| Seeded tests | `test "SegStore seeded concurrent WAL/pack/crash schedule linearizes on every seed" (seed: u64) { … }` with `--seeds START:COUNT` | Real (`pkg/verify`) |
| Property tests | `std.Tape` is a choice stream; `@derive(std.Draw)` writes generators; `--search N` explores, shrinks to the shortest-lex tape, and prints a replay token for `--replay` | Real (`std/tape.blood`, `std/draw.blood`) |
| Deterministic concurrency | under `--engine vm`, `DeterministicTasks` runs each fork as a seeded fiber: "a native run executes fiber_spawn inline and fiber_sleep as a no-op, so it tests no interleaving: use --engine vm" | Real |
| Crash testing | `std.sim.sim_fs_cut_sweep` replays power loss at every mutating edge ([effects](effects.md#fault-injection-real)) | Real |
| Model checking | `pkg/verify`: `Model<S, A>`, breadth-first `explore`, liveness (`[]P`, `<>P`, `P ~> Q` under fairness), conformance of real code to the model, `@derive(verify.Statechart)` diagrams, verdicts `Proved` / `Bounded` / `Sampled` / `Violated` / `Unknown` | Real (README) |
| Resource contracts | `@budget(max_heap_allocs = 0)` traps if a call allocates | Real |
| Publish gate | `--publish-gate` "requires consecutive passes" | Real |

Vendor results (Claimed): "Tests: 431/431 + 140/140 with poisoning" (`bfd` changelog), "2,500/2,500 fuzz parity" against One True AWK (`bawk`). The `pkg/verify` README's phrase for its design is "zero extra keywords" (Real): model checking is a library over the same `Tape`.

---

## CLI commands seen

The help screen groups the verbs (Real, compiler strings):

| Group | Verb | What it does (Real usage text) |
| --- | --- | --- |
| Everyday | `check` | "typecheck, ownership & doclinks (--fix)"; `--why-rechecked` |
| | `test` | "run tests (-k, --list, --seeds, --search, --replay, --trace)" |
| | `build` | "compile binary, shared lib, wasm, or IR (-o, --dev)" ([runtime](runtime.md#building)) |
| | `lint` | "soundness, style & dead-code lints (--fix, --ratchet)", `--dead [--entry NAME]` |
| | `map` | "workspace tree, module deps & definition outline"; `--hotspots`, `--smells`, `--kind fn\|type\|trait\|impl\|test` |
| | `show` | "inspect symbol source, --sig, --callers"; `--expanded` derives |
| | `profile` | "1-screen runtime + compiler performance diagnosis"; `--prove`, `--alloc`, `--mca`, `--against CMD` |
| | `bench` | "statistical benchmark harness & regression gate"; `bench_*` functions, `--against REF` |
| Project & Packages | `new` | scaffold a package (`PATH [--name PKG]`) |
| | `load` | bind and check the whole checkout |
| | `pkg` | `lock`, `fetch` |
| | `key` | `new NAME`, `pub KEY-FILE` |
| Reference | `find` | structural search and replace: `PATTERN [--replace TEMPLATE [--apply]] \| --rules FILE` |
| | `guide` | the language and CLI cheat sheet; `guide std` for the library |
| | `merge-driver`, `setup-git` | git integration |
| Others in the binary | `edit` (`[--stdin [-t\|--test]] FILE...`, `--sync`), `status`, `forge` (`pack\|push\|pull\|summary\|trust\|key`) | Verified |

Global flags: `--db DIR`, `--branch NAME`, `--json`, `--color WHEN`, `--format=tty|compact|json`, `--frozen`, `--self-profile`, `--all-errors`, `--max-errors N` (Real).

`find --rules` takes codemod steps the store applies with identities intact: `rename` (with `.*` wildcards), `rename_field`, `change_sig`, `retype`, `set_modifier` (`copy`, `linear` or `affine`), `add` (a parameter with a default), `rewrite PATTERN => TEMPLATE in "…"` (Real diagnostics). **Inferred (high):** this is how agents make large refactors without editing text by hand.

No language server or formatter verb exists: no LSP strings are in the binary (Verified absence). `blood edit` reprints definitions ("is stale (reprinted): `blood edit` its file first", Real), and `check --fix` / `lint --fix` apply the fixes diagnostics name.

### Diagnostics for agents (Real)

Every diagnostic states the rule and then the fix, often with the code to write:

```text
a value that is kept (stored, returned or moved on) must be owned, and copies are stated, never implicit: write `.clone()` where it is kept, `move x` if the caller gives it up, or return `-> view T` to hand back the parameter itself
a typed hole was reached: write the value it stands for, or run `blood check FILE` for its expected type and in-scope locals
a compiler invariant broke, not your program: report it with this definition (`blood check <symbol>` shows it alone), and leave the line itself alone
```

Errors are grouped by root cause ("root causes (", "needs-callee rows folded into the roots above, one per caller", "one fix there unblocks every caller", Real). `--json` gives machine output. The near-miss-tolerant parser Kit described is visible as "a form Blood replaced" messages for retired spellings ([type-system](type-system.md#a-forgiving-parser-claimed)).

---

## What we take

- **The recheck table (rename, body, signature).** Same early-cutoff model as [§9.3](../../design.md#93-caching-and-early-cutoff) and [§13.1](../../design.md#131-identity), now confirmed by a shipping compiler with an explanation flag (`--why-rechecked`).
- **Content hash plus lineage.** Blood keeps a definition's identity across renames separately from its content hash, and gives derivers the born name. That is our stable-id / content-hash split.
- **Files as the surface, the store as the truth for checking.** Edits happen in files; `load` syncs; git keeps working, with a merge driver over definitions. This answers "where code lives" without forcing an editor.
- **Diagnostics written as instructions**, grouped by root cause, with a JSON mode. Our verifier's refusals should read the same way.
- **Seeded, shrinking, replayable tests over swappable layers**, with one tape for property tests, schedules and model checking.

## Questions for us

- **Where code lives.** Blood shipped "file-first" with a store behind it, plus signed bundles for sharing; the "full blood store mode" is not visible. That matches the middle option of [open question 18](../../design.md#open-question-18-where-code-lives). Do we also keep source text in the store, as Blood does, or only trees?

## Sources

- `blood` 0.0.4 binary (toolchain release `toolchain-3e3a92ed-6ad85ad3a`): verb table and usage strings, global flags, `blood guide`, scaffold text, store/branch/package/test diagnostics, `b2.*`/`k2.*` record names, `blood.forge.*` and other hashed symbol names
- Released std store: `bin/std-store/sysroot.k2`, `k2-std/<id>/{std.pack, std.paths, std.names, std.sources, backing.pack, genesis.k2}`, `proofs/<id>/*` (names and sizes)
- Std source: `std/test.blood`, `tape.blood`, `draw.blood`, `sim_fs.blood`, `sim_env.blood`, `tasks.blood`, `meta.blood`
- Toolchain release packages: `pkg/verify/README.md`, `pkg/verify/segstore_spec_tests.blood`, `pkg/*/package.blood`
- `anomalyco/crypt` `workspace.blood`, `client/package.blood`; `anomalyco/thorn` `cli/package.blood`; `anomalyco/thermite` `blood/CONTRIBUTING.md`; `anomalyco/psychoscript` `blood/psychoscript/src/tests_thermite_host.blood`
- Site (earlier pass): `bgrepSpec-DRaMFDG-.js` (store demo nodes), `RedactedDossierPage-BgTNO65L.js`; https://blood-lang.org/changelog, /bawk, /bgrep
- Kit Langton: https://x.com/kitlangton/status/2131309046917726209 (file-first / git mirror / store mode), …/2119521296698806406, …/2119675225323540730
- Joel Hooks with Kit Langton (metadata only): https://www.youtube.com/watch?v=QOGvNOcbE5U
- Full list: [overview](assessment.md#sources)
