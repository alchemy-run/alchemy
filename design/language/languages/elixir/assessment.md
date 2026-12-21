# Elixir: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A dynamically typed functional language on the Erlang virtual machine (BEAM), with a hygienic macro system over a quoted AST and a gradual set-theoretic type system being added to the compiler |
| Version read | Elixir `main` (1.22.0-dev) and the `v1.21` branch, latest stable **v1.20.5** (2026-10-29), **v1.21.0-rc.0** (2026-11-30); Erlang/OTP **29.2** (2026-12-09) and OTP `master` (30.0-rc0) docs; read 2026-12-20 |
| Who | José Valim created Elixir (first commit 2011, v1.0 2014); the Elixir core team and Dashbit maintain it. The type system is a CNRS (IRIF) partnership: Giuseppe Castagna and Guillaume Duboc, with Valim. Erlang/OTP is Ericsson's (Armstrong, Virding, Williams, 1986 onwards) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [memory-concepts](../../memory-concepts.md), [typescript-effect](../typescript-effect/overview.md), [wing phases](../wing/phases.md) |

Elixir compiles to Erlang's abstract format and runs on the BEAM, a runtime of millions of tiny isolated **processes** (green threads with their own heaps, mailboxes and garbage collectors) that communicate only by copying messages, restart each other under **supervisors**, talk across machines with the same primitives, and can load a new version of a module while the old one is still running. Most of Elixir's own syntax (`if`, `def`, `defmodule`, `|>`, `defprotocol`) is macros over a plain-tuple AST, so libraries ship compile-time-checked DSLs (Ecto queries, Phoenix routes, HEEx templates). Since v1.17 (June 2024) the compiler type-checks programs without annotations using **gradual set-theoretic types** (unions, intersections, negations, singleton atoms); v1.20 (June 2026) infers types for every construct; user-written signatures have not shipped.

Snippets on these pages are labelled **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled.

## Status as of 2026-12-20

| Component | State | Source |
| --- | --- | --- |
| Elixir 1.20 | Stable (1.20.0 on 2026-06-03, 1.20.5 on 2026-10-29). Requires OTP 27+, supports 27–29. "Now a gradually typed language": inference of all constructs, guards, cross-clause narrowing, map domain keys | GitHub releases; `CHANGELOG-1.20` |
| Elixir 1.21 | **Release candidate** (rc.0, 2026-11-30): type-checker performance, more narrowing, `String.to_unsafe_atom/1`, `mix xref explain`; no new user-facing type syntax | `CHANGELOG-1.21` |
| Elixir 1.22 | `main` (planned May 2027 per the January 2026 roadmap); adds Gleam dependencies in Mix | `CHANGELOG.md` on `main` |
| Type signatures | **Not available.** Roadmap: milestone 2 typed structs, milestone 3 `$`-prefixed function signatures; "we don't have a precise date". The papers' authors use an internal compiler branch with annotations for benchmarks | Elixir blog 2026-01-09; Castagna & Duboc LMCS 2026 §7.3 |
| Erlang/OTP | OTP 29.2 current (29.0 on 2026-05-13); OTP 30 in development. OTP 29 added experimental native records (EEP 79) and `is_integer/3` | OTP release notes |
| Official LSP | **Expert**, "the official language server implementation for the Elixir programming language", in alpha with nightly builds | expert-lsp/expert README |
| Phoenix / LiveView | Phoenix 1.8.19 (2026-12-14); LiveView 1.2 (2026-06-10), 1.2.18 latest | GitHub releases |

## One representative program

A supervised counter: a `GenServer` process holds state, a `Supervisor` restarts it if it crashes, and callers talk to it by message. **(real, Elixir `Supervisor` and `GenServer` moduledocs, abridged)**

```elixir
defmodule Counter do
  use GenServer                                  # a macro: injects child_spec/1, defaults

  def start_link(arg), do: GenServer.start_link(__MODULE__, arg, name: __MODULE__)
  def bump, do: GenServer.call(__MODULE__, :bump) # sends a message, waits for a reply (5 s default)

  @impl true
  def init(counter), do: {:ok, counter}           # runs inside the new process

  @impl true
  def handle_call(:bump, _from, counter), do: {:reply, counter, counter + 1}
end

children = [{Counter, 0}]
{:ok, _pid} = Supervisor.start_link(children, strategy: :one_for_one)
```

If `handle_call` raises, the `Counter` process dies, its heap is freed in one step, linked processes are notified, and the supervisor starts a fresh one from `init(0)`. The caller's `GenServer.call` exits with the reason unless it handles it.

## Core ideas

### 1. Isolation, not sharing

Each process has a private heap and its own collector; a message is copied into the receiver. A crash, a leak or a GC pause is local to one process. → [memory](memory.md), [runtime](runtime.md#2-schedulers-reductions-and-preemption)

```
process A heap ─copy→ mailbox of B ─→ B heap      (refc binaries > 64 bytes and literals: shared, not copied)
```

### 2. Failure is a value of the system, handled by structure

"Let it crash": code handles the errors it expects; supervisors restart what it doesn't. Start order is declaration order, shutdown is reverse order, which is what effect-ts `Layer` + `Scope` give a single program. → [effects](effects.md#4-supervision-trees-lifecycle-as-structure)

### 3. The language is mostly macros over data

`quote do: sum(1, 2, 3)` is `{:sum, [], [1, 2, 3]}`. `if`, `def`, `defmodule` are macros; Ecto's `from u in User, where: u.age > ^age` is a macro that escapes the expression at compile time. → [metaprogramming](metaprogramming.md)

### 4. Types inferred from what the VM already checks

The type system is **sound** and **erased**: no runtime checks are inserted. It gets precision from guards and from the checks the BEAM performs anyway ("strong arrows"), and `dynamic()` is a bounded range, not TypeScript's `any`. → [type-system](type-system.md#7-gradual-typing-dynamic-strong-arrows-safe-erasure)

```elixir
def negate(x) when is_integer(x), do: -x
def negate(x) when is_boolean(x), do: not x
# inferred: (integer() -> integer()) and (boolean() -> boolean())
```

### 5. Code and closures move between machines

A closure on the wire is `{module, function index, MD5 of the module's code, captured values}`. Any node with the same module version can run it. FLAME uses this to run a closure on a freshly booted copy of the app. → [runtime](runtime.md#5-distribution-and-what-a-serialized-closure-is), [effects](effects.md#9-flame-shipping-a-closure-to-another-machine)

### 6. Two versions of a module can run at once

Loading code makes the previous version "old"; processes running it keep running it until they make a fully qualified call. → [runtime](runtime.md#6-hot-code-loading)

## What to take (options)

| Option | Cost |
| --- | --- |
| Set-theoretic types (union, intersection, negation, singletons) with semantic subtyping, so `{a or b, c}` equals `{a, c} or {b, c}` | A decidable but exponential-worst-case subtyping algorithm (BDDs); hard to combine with row polymorphism and with dependent types |
| A gradual `dynamic()` that is a *range* (`dynamic(integer() or binary())`) and is always at the root | Less precision inside data structures than per-field `any` |
| "Strong" function types: count runtime checks the target already performs as evidence | Ties the type system to the runtime's checking behaviour; a JS target checks less |
| Infer intersection types for multi-clause functions from patterns and guards | Inference that is "best-effort", with documented false positives |
| Per-process (per-actor) heaps: no global pause, crash = free | Copy on every message; data shared only through refcounted binaries, literals, ETS, `persistent_term` |
| Supervision trees as the lifecycle structure: ordered start, reverse shutdown, restart strategy | Restart semantics depend on idempotent `init`; no types relate siblings |
| Verify DSL references in `@after_verify` (Phoenix routes) so the referent is a runtime, not compile-time, dependency | Warnings, not errors; checks only literal segments |
| Closures on the wire as `{code hash, index, env}` | Both ends need the exact module version; no portable closure format |
| Change tracking derived at compile time from templates (LiveView) | Only works when templates read assigns directly, not through locals |

## What to leave (options)

| Option | Why it may not fit |
| --- | --- |
| Macros that build modules by side effect (`use`, accumulated attributes, `@before_compile`) | Order-dependent, invisible to types, and every macro use is a compile-time dependency that forces recompilation |
| Atoms as an unbounded, never-collected global table | `String.to_atom` on user input is a memory exhaustion bug; 1.21 renamed it `to_unsafe_atom` |
| Untyped messages and mailboxes | Selective `receive` is unchecked; message protocols are conventions |
| Hot code upgrades as a feature | Elixir releases do not support them; "rarely a viable option" (Mix docs) |
| Typespecs + Dialyzer beside a real type system | Two notations; Elixir plans to phase typespecs out |

## Questions it raises

- **Set-theoretic or tagged unions?** design.md §16 already asks this. Elixir's answer is set-theoretic with singleton atoms and negation; how this composes with dependent types (a refinement is a set too) is open.
- Can a closure format carry a *content hash of the function body* (Unison-style) rather than of the whole module (BEAM), so unrelated edits do not invalidate shipped closures?
- Is a supervision tree a Layer graph with restart policies? If Layers had restart strategies and per-child shutdown timeouts, what would the types say?
- Should DSL verification run at "verify time" (after all modules compile, against runtime deps), as Phoenix does, to keep incremental builds cheap?
- Per-actor heaps for the native target: is "isolation instead of sharing" an alternative to ownership types for a GC-free language? (BEAM still uses a copying GC per heap.)

## Pages

- [type-system.md](type-system.md) — dynamic values, patterns and guards, typespecs and Dialyzer, the set-theoretic type system in detail with real warnings, roadmap, comparison with TypeScript
- [metaprogramming.md](metaprogramming.md) — quote/unquote, the AST, hygiene, compile-time state, `use` and compile callbacks, protocols, sigils, Ecto, verified routes, HEEx/LiveView, Nx `defn`, tracers and dependency tracking, runtime reflection, scorecard
- [effects.md](effects.md) — processes, links, monitors, supervision vs Layers, GenServer/Task/Agent, errors, timeouts, back-pressure, Oban, FLAME
- [runtime.md](runtime.md) — compilation pipeline, BeamAsm, schedulers and reductions, distribution and closures on the wire, hot code loading, external term format, NIFs, targets (AtomVM, Popcorn, Gleam's JS backend)
- [verification.md](verification.md) — Dialyzer, the type system's soundness theorems, property testing, Concuerror, TLA+ in OTP
- [tooling.md](tooling.md) — Mix, Hex, ExUnit, ExDoc, formatter, Expert, IEx and remote shells, observer, Livebook, releases, compatibility policy
- [memory.md](memory.md) — per-process heaps and GC, message copying, refc binaries, literals, ETS, `persistent_term`, atoms, NIF resources; the six Rosetta tasks

## Sources

- Elixir repository, `main` and `v1.21` (cloned shallow 2026-12-20): https://github.com/elixir-lang/elixir — guides under `lib/elixir/pages/` (getting-started, meta-programming, mix-and-otp, references, anti-patterns, cheatsheets) read in full for the topics on these pages; `CHANGELOG.md` for 1.15–1.22; `lib/elixir/lib/{module,code,macro,supervisor}.ex` moduledocs; `lib/module/types/*`; type-system tests.
- Elixir releases and tags: https://github.com/elixir-lang/elixir/releases (dates above).
- Elixir blog index and "Type inference of all constructs and the next 15 months" (2026-01-09): https://elixir-lang.org/blog/ — roadmap and release dates.
- Castagna, Duboc, Valim, *The Design Principles of the Elixir Type System*, Programming 8(2), 2024: https://arxiv.org/abs/2306.06391 — read in full.
- Castagna, Duboc, *Guard Analysis and Safe Erasure Gradual Typing: a Type System for Elixir*, LMCS 22(4), 2026: https://arxiv.org/abs/2408.14345 — read §1–2, §7–10 in full, §3–6 and appendices skimmed for theorem statements.
- Armstrong, *Making reliable distributed systems in the presence of software errors*, PhD thesis, KTH 2003: https://erlang.org/download/armstrong_thesis_2003.pdf — chapters 1–2 read; later chapters skimmed.
- Erlang/OTP repository (`master`) and release notes OTP 26–29: https://github.com/erlang/otp — sources listed per page.
- Expert README: https://github.com/expert-lsp/expert — status.
- Phoenix / LiveView / Ecto / FLAME / Nx repositories (`main`) — sources listed per page.
