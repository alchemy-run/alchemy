# Nix: effects

The Nix language is pure in the sense its manual uses: "Values cannot change during computation. Functions always produce the same output if their input does not change." It has no effect system, no IO type, no exceptions with types and no concurrency. Effects happen *around* the language, in three stages the system keeps apart: **evaluation** (pure Nix produces derivations), **build** (sandboxed processes produce store objects), and **activation** (a script switches a running machine to a new generation and touches mutable state). The few impurities inside evaluation (reading files, the clock, the environment, fetching) are removed by **pure evaluation mode**. The one place the stages mix, **import from derivation**, is where evaluation waits for a build, and it is the clearest real-world example of the "phase mixing" problem a three-stage language must decide about. Errors are untyped (`throw`, `assert`, `abort`) and only partly catchable, on purpose. This page covers each of these and what they suggest.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run).

## 1. The model: evaluation produces a plan

The architecture chapter is explicit that the language computes data, and the store acts on it. **(real, Nix manual, "Architecture")**

> The Nix language evaluator transforms Nix expressions into self-contained *build plans*, which are used to derive *build results* from referenced *build inputs*.

> The Nix language itself does not have a notion of *packages* or *configurations*. As far as we are concerned here, the inputs and results of a build plan are just data.

```
Nix expression ──evaluate (pure)──▶ derivations (.drv in the store)
                                    │ build (sandboxed processes)
                                    ▼
                                 store objects
                                    │ activate (mutable: /etc, /var, systemd)
                                    ▼
                                 running system
```

Calling `derivation` is the one operation that writes during evaluation: it "produces a store derivation as a side effect of evaluation". That write is idempotent and content-addressed (the `.drv` path is the hash of its text), so it does not break purity in any observable way.

## 2. The few impurities

Outside pure mode, some builtins read the world. **(real, `pure-eval` setting doc)**

> Pure evaluation mode ensures that the result of Nix expressions is fully determined by explicitly declared inputs, and not influenced by external state:
> - Restrict file system and network access to files specified by cryptographic hash
> - Disable impure constants: `builtins.currentSystem`, `builtins.currentTime`, `builtins.nixPath`, `builtins.storePath`
>
> As a result, every fetch must be a *pure fetch* — one that references immutable content: `fetchTree` and `fetchGit` require a locked revision, and `fetchTarball` and `fetchurl` require a `sha256` hash.

| Builtin | Reads | In pure mode |
| --- | --- | --- |
| `currentTime`, `currentSystem`, `nixPath` | Clock, machine, `$NIX_PATH` | Disabled |
| `getEnv "HOME"` | Environment | Returns `""` (restricted or pure) |
| `readFile`, `readDir`, `pathExists`, `import ./x.nix` | Local files | Allowed within the flake's source tree or hashed inputs |
| `fetchGit`, `fetchTarball`, `fetchurl` | Network | Only with a locked revision or hash |
| `trace`, `warn`, `traceVerbose` | Writes to stderr | Allowed; order "not defined, but may be expected to follow data dependencies" |
| `<nixpkgs>` | `$NIX_PATH` | Disabled |

Two rules keep file reads pure in practice. Files are assumed not to change during evaluation ("The Nix language assumes that all input files will remain *unchanged* while evaluating a Nix expression"), and the thesis argued that `import p` is pure because, with maximal laziness, it is evaluated once per `p`. Flakes make pure mode the default and pin every input in `flake.lock` by `narHash`.

## 3. Errors

Errors are strings, untyped, with a backtrace.

| Form | Effect | Catchable by `tryEval` |
| --- | --- | --- |
| `throw "msg"` | Evaluation error | Yes |
| `assert cond; e` | Error if `cond` is false | Yes |
| `abort "msg"` | Fatal error | No |
| Type errors from builtins, missing attribute, infinite recursion | Evaluation error | No |

`tryEval` returns `{ success; value; }` and deliberately hides the message. **(real, `builtins.tryEval` doc)**

> `tryEval` intentionally does not return the error message, because that risks bringing non-determinism into the evaluation result, and it would become very difficult to improve error reporting without breaking existing expressions.

So errors are catchable as a boolean only. That is a design decision worth noting: making error *contents* observable makes evaluation order observable, since which error surfaces first depends on order. Nixpkgs uses `tryEval` to skip broken packages when listing; `callPackage` uses `abort` precisely so that a wiring mistake cannot be skipped ([metaprogramming](metaprogramming.md#callpackage-reflection-on-function-arguments)).

Context is added with `builtins.addErrorContext`, which shows in the trace. A 2006 trace shows the problem of backtraces in a lazy language: the function that produced the failing value is missing, because it returned before the value was forced. **(real, thesis §4.4)**

```
error: while evaluating the file `foo.nix':
while evaluating the attribute `body' at `foo.nix', line 3:
while evaluating the attribute `x' at `foo.nix', line 2:
assertion failed at `foo.nix', line 2
```

Nix 2.36 added "Error traces now show both the selection site in addition to the definition site", "always show the derivations that were getting instantiated", and "Start of infinite recursion is now visible": twenty years of work on the same lazy-backtrace problem.

### Build failures are a different channel

A failed build is not an evaluation error; it is a builder process exiting non-zero. The thesis describes build goals as reference counted: when a subgoal fails, waiting goals fail and "decrement the reference counts of all remaining subgoals. If the reference count of a goal reaches 0, it is also killed. Associated child processes are terminated." `--keep-going` lets independent goals finish. A fixed-output derivation whose hash does not match fails, but its bytes are kept in the store so a corrected hash does not re-download (manual, "Floating versus Fixed").

## 4. Three stages: evaluation, build, activation

| | Evaluation | Build | Activation | Run |
| --- | --- | --- | --- | --- |
| Code | Nix | Builder (usually Bash via `stdenv`) | Activation script, `switch-to-configuration` | The deployed programs |
| Inputs | Source tree, locked inputs | The closure of declared inputs | A built system closure | Configuration in the store, state in `/var` |
| Can do | Compute, read pinned files | Write `$out`; network only if fixed-output | Anything: create users, `/var` dirs, setuid wrappers, restart services | Anything |
| Deterministic | Yes, in pure mode | Intended; measured at 69–93% bitwise | No | No |
| Repeatable | Cached by flake fingerprint | Cached by store path, substitutable | Idempotent by convention | — |
| Rollback | — | — | Switch generation; state not rolled back | — |

Activation is the stage where Nix admits effects. A system switch stops units, runs `$out/activate`, reloads systemd, and starts or restarts units whose definitions changed, in a fixed order (NixOS manual, "What happens during a system switch?"). Setuid programs cannot live in the store, so "we push the issue of supporting setuid programs to activation time, where we are allowed to have statefulness" (NixOS JFP §6.5).

For Alchemy, the mapping is close: evaluation ≈ Alchemy's plan, build ≈ bundling a Lambda, activation ≈ apply/reconcile. Nix's activation is a script with no plan and no diff beyond systemd unit comparison; `dry-activate` prints what it would do.

### Import from derivation: mixing two stages

IFD makes evaluation depend on a build output. **(real, Nix manual, "Import From Derivation")**

> When the store path needs to be accessed, evaluation will be paused, the corresponding store object realised, and then evaluation resumed.

> Since the Nix language evaluator is sequential, it only finds store paths to read from one at a time. While realisation is always parallel, in this case it cannot be done for all required store paths at once, and is therefore much slower than otherwise.

> Without IFD it is ensured that evaluation is complete and Nix can produce a build plan before starting any realisation.

The trade-off, in staging terms:

| Without IFD | With IFD |
| --- | --- |
| Evaluation finishes, then the whole plan is known; builds run in parallel; `--dry-run` is exact | The plan depends on build results; evaluation blocks per read; dry runs cannot see past the first IFD |
| Generated Nix must be checked in | Generators (lockfile → Nix) run as part of the build |
| CI can evaluate on any machine | Evaluation needs a builder for the right platform |

Nix's responses over time: a setting to forbid IFD (`allow-import-from-derivation = false`, used by Hydra and Nixpkgs), a 2.30 setting to warn on every IFD (`trace-import-from-derivation`), and **dynamic derivations**, which move the dependency into the store so evaluation stays a single pure stage and the store schedules "derivations that build derivations" ([store](store.md#dynamic-derivations-higher-order)). Build Systems à la carte models Nix with a "suspending" scheduler and classifies it as **monadic** (dependencies can be discovered while building), and the Nix manual uses the same vocabulary for dynamic derivations; the paper does not say which Nix feature it had in mind.

The same question faces Alchemy: a deploy-time value (a bucket ARN) known only after a resource is created, needed by code that is evaluated earlier. Alchemy answers with `Output<T>` resolved during apply; Nix's two answers are "block evaluation" (IFD) and "a typed placeholder resolved by the store" (deriving paths, `builtins.outputOf`, placeholders).

## 5. Concurrency

The language has none. The reference evaluator is single-threaded; builds are parallel (`max-jobs`, `cores`) and distributed (remote builders). Determinate Nix (a commercial distribution) added parallel evaluation, now using fibers: "a thread needing a value another thread was evaluating [previously] blocked until that value was done"; now "its thread picks up any other fiber that's ready to run" (Determinate Nix 3.23.3 changelog). Purity is what makes parallel evaluation of a lazy language safe; the remaining contention is in the GC ("roughly 65% of all futex waits came from the garbage collector").

## 6. Cancellation and resources

There are no resources in the language. Builds are processes: interrupting Nix kills builders (2.34: "Prevent runaway processes when Nix is killed with `SIGKILL`"; 2.36: build cgroups). The temporary build directory is removed after each build unless `--keep-failed`. Activation is not transactional: a failed switch leaves units in whatever state systemd reached, and the fix is to switch back to the previous generation (deploy-rs automates this with "magic rollback", [store](store.md#external-resources-with-identity)).

## 7. Handlers and continuations

None in the language. Inside implementations, evaluation suspension is real: C++ Nix blocks the evaluator thread on IFD; Snix rewrote its VM so that evaluation never grows the native stack and can be suspended, using Rust `async` generators as frames. **(real, snix `docs/components/eval/vm-loop.md`)**

> This is done by introducing a new frame stack in the VM, on which execution frames are enqueued that are either: 1. A bytecode frame [...] 2. A generator frame, consisting of some VM logic implemented in pure Rust code that can be *suspended* when it hits a point where the VM would previously need to recurse.

That is an internal effect handler: the evaluator yields "I need this thunk forced" or "I need this file" and a driver answers. A language with algebraic effects could expose exactly that boundary: evaluation as a computation that performs `Read`, `Build` and `Fetch` effects, with pure mode as a handler that refuses unhashed reads, and IFD as a handler that calls the builder.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Keep the planning stage pure and make every external read hash-pinned (pure eval + lock file) | Plans are reproducible and cacheable by input fingerprint | Every input needs a lock entry; updating is a separate step |
| Model evaluation-stage IO as effects with handlers (pure, locked, IFD) | One mechanism for pure mode, IFD and testing | Requires an effect system in the planning language |
| Forbid stage mixing by default; offer typed placeholders for later-stage values | Whole plan known before execution; exact dry runs | Some generators must run as separate steps (the cost Nixpkgs pays) |
| Catchable errors without observable messages (`tryEval`) | Order-independent results | Poor programmatic error handling |
| An explicit activation stage with its own state and rollback story | Names the place where purity ends | Nix shows that without a plan/diff, activation remains imperative scripting |

## Sources

- Nix manual (clone at `2984107c`): `language/index.md`, `language/evaluation.md`, `language/import-from-derivation.md`, `language/derivations.md`, `architecture/architecture.md` (read in full); `src/libexpr/include/nix/expr/eval-settings.hh` (`pure-eval`, `allow-import-from-derivation`, `trace-import-from-derivation` docs); `src/libexpr/primops.cc` (`tryEval`, `getEnv`); `store/derivation/outputs/content-address.md` (hash-mismatch behaviour); release notes 2.30, 2.34, 2.36
- Nixpkgs: `nixos/doc/manual/development/what-happens-during-a-system-switch.chapter.md`, `activation-script.section.md`, `lib/customisation.nix`
- Dolstra, PhD thesis (2006): §4.4 (implementation, backtraces), §5.5 (goal state machine, reference-counted goals)
- Dolstra, Löh, Pierron, NixOS JFP 2010: §6.2, §6.5
- Mokhov, Mitchell, Peyton Jones, *Build Systems à la Carte*, ICFP 2018, https://www.microsoft.com/en-us/research/uploads/prod/2018/03/build-systems.pdf: Table 2 and §5.4 (Nix as suspending scheduler with deep constructive traces)
- Determinate Nix 3.23.3 changelog, https://determinate.systems/blog/changelog-determinate-nix-3-23-3/ (via fetch summary)
- Snix (clone at `a05e4a25`): `web/content/docs/components/eval/vm-loop.md`
