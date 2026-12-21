# Rattle: effects

IO as logs of system calls, effect limits, per-module allowances, threads and deadlock freedom, async and cancellation, and the five surface marks over one `spec` semantics. Back to [overview](overview.md). The `spec` desugaring itself is on [verification](verification.md#every-clause-is-sugar-for-one-spec). Code is quoted from `anthropics/rattle` at commit `3237c14`.

---

## 1. No effect system: five marks over one `spec`

Rattle has no effect system. The README lists unifying effects as its first open question: "Contracts can say which system calls a function makes and whether it may panic or fail to terminate, but each statement has its own mechanism. Can we unify these with an effect system in the surface language?"

On the surface the mechanisms look separate. Underneath, they are fragments of one `spec` predicate: an *allows* predicate on operations, plus pre- and postconditions ([verification](verification.md#every-clause-is-sugar-for-one-spec)). The logic's README calls the IO clauses "a placeholder for a design that is still to come."

| Concern | Mechanism |
| --- | --- |
| Panics | `#[never_panics]`, `panics_only_if` |
| Termination | `#[total]`, `total_if`, measures |
| Any IO / exit | `#[unconfined]` permission |
| Which syscalls, spawns, maps | `spec { λ run. limited_to … }` with words from `Prelude/Allowed.antt` |
| What the syscalls do | `io` clauses over a log of request/reply exchanges |
| Deadlock | Lock levels, `this-call.lock_limit` |

---

## 2. IO is a log of exchanges

The logic "knows no system call by name, but for a panic's `report`". It keeps a log of requests and replies, and libraries define reading and writing over it (`logic/README.md`). Here is `cat` (`rattle/tests/programs/cat/src/main.rt`):

```rattle
fn write_all(mut bytes: &[u8]) -> Result<(), Errno>
    requires io { specs.Behind io.old bytes.now × (length bytes.now ≤ 4096) }
    always io { specs.Own specs.Copying io.log }
    ensures io { elim result [ Ok _ ↦ specs.Behind io.new [] | Err _ ↦ specs.HasFailed io.new ] }
{
    while bytes.len() > 0 {
        let written = io::write(OUTPUT, bytes)?;
        bytes = bytes.split_at(written).1;
    }
    Ok(())
}

#[never_panics]
fn main() -> u8
    always io { specs.Own specs.Copying io.log }
    ensures io { specs.Exits result (specs.all_calls io.log) }
{
    match copy() { Ok(()) => 0, Err(_) => 1 }
}
```

```antt
-- specs/Lib.antt: the output is a prefix of the input, at most one buffer behind
abbrev pub Lags : List Exchange → (waiting : List ℕ) → Type 0
Lags calls waiting =
    (all is_copying calls ≡ true) × (bytes_out 1 calls ++ waiting ≡ bytes_in 0 calls)

abbrev pub Copying : List Exchange → Type 0
Copying calls = (waiting : List ℕ) × Lags calls waiting × (length waiting ≤ 4096)
```

`always io` is a safety property: it holds after **every** system call, even when the input never ends. `Copying` is also an example of type-level computation in AnTT: a predicate computed over the log ([metaprogramming](metaprogramming.md#16-type-level-computation-in-antt)). An IO contract describes a program's system calls, not what ends up on disk ([runtime](runtime.md#the-theorem)).

---

## 3. Effect limits

A function can bound what it, its callees and the threads it starts may do (`rattle/compiler/proving/statements/README.md#what-a-call-may-do`):

```rattle
fn parse(byte: u8) -> u8
    spec { λ run. partial (λ _ _. all_but system_calls) (λ _ _. ⊤) run (λ _ _ _. ⊤) }

fn len(&self) -> usize
    ensures { result ≡ length self.now }
    spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }
```

### Per-module allowances

A module can also carry an allowance table in `specs/Allows.antt` (`no_more`, `heap_aborts`, `fallible_allocations`, `calls_named [...]`). That is the closest thing to an effect lattice.

A bound's method gets an `m-allows` member, "so generic code can promise to do no more than its bounds". That is the closest Rattle comes to effect polymorphism.

Only `main`'s limit reaches the program's theorem. Limits name rows of a syscall table, so "a ban on `write` leaves `writev` and `pwrite64`": list what is allowed, not what is banned.

---

## 4. Threads and deadlock freedom

```rattle
fn count_on_two_threads<Brand>(tally: Tally<Brand>, left: Part<Brand>, right: Part<Brand>) -> u32
    requires { specs.AreNewShares (0, 1) left right }
    ensures { result ≡ 200 }
    total_if { 2 < this-call.lock_limit }
    panics_only_if { ⊥ }
{
    let locked = Mutex::with_level(tally);
    let (atomic, atomic_left, atomic_right) = AtomicCounter::new();
    let (first, second) = thread::join(
        || requires { … } ensures { result ≡ specs.counted 50 (left, atomic_left) }
           total_if { specs.MayLock locked.now this-call.lock_limit }
        { count(&locked, &atomic, (left, atomic_left)) },
        …
    );
    locked.into_inner().total(first.0, second.0) + atomic.total(first.1, second.1)
}
```

The lock's level is a ghost argument given in `Invariants.antt` (`with_level-locked-ghosts = record { level = some 0 }`). Proven deadlock freedom needs a `#[total]` `main`, which can't do IO. Total channels with several senders or receivers, and mixing total and partial rows, are self-declared redesigns (`logic/README.md`). The atomics and fences the logic allows are on [runtime](runtime.md#2-memory-allocation-and-concurrency).

---

## 5. Async and cancellation

An `async fn` is proved as straight-line code through four functions (create, poll, finish, drop). `canceled` is a goal at each `await`, and "Nobody writes an invariant for a state" (`rattle/logic/futures/README.md`):

```rattle
async fn set_later(target: &mut u8, value: u8)
    ensures { target.new ≡ value }
    canceled { target.new ≡ target.old }
```

---

#### Trade-offs

| For | Against |
| --- | --- |
| IO specs are about observable syscall traces, which the backend theorem preserves exactly | No handlers, no effect rows, no way to swap an implementation for a model in a test |
| Limits are part of the crate theorem and inherited through bounds | Five surface mechanisms over one `spec` semantics; "the syntax in this section is still changing" |
| Total code is guaranteed to terminate under fair scheduling | "Total" rules out IO entirely; a server can't be total |

Compared with our design ([§7](../../design.md#7-effects-errors-handlers-layers)): Rattle confirms the demand (capabilities need to show in signatures, and generic code needs to bound them) and shows what you get without an effect system: surface marks that desugar to one predicate on runs, with allowances as a hand-rolled lattice. The semantic core (an `allows` predicate on operations) is close to an effect row; what is missing is handlers and polymorphism over rows.

## What we take

- **Contracts that read IO as a trace of exchanges**, with `always` (after every call) beside `ensures` (on return). That maps directly onto reconcile laws over a provider's API calls ([§10](../../design.md#10-verification-engines)).
- **Effect limits inherited through bounds** (`m-allows`). This confirms that generic code must be able to promise "no more than my parameters do", which row polymorphism gives us natively ([§7.1](../../design.md#71-rows)).
- **One `spec` predicate underneath the surface marks.** Totality, panics, effect limits and pre/postconditions are fragments of one predicate on runs. Our `needs`/`fails`/`Div` rows should desugar to one semantic object the verifier sees ([§7.1](../../design.md#71-rows)).

## What we leave

- **Five surface mechanisms** in place of an effect system (one `spec` semantics underneath, but no handlers or row polymorphism). Rattle lists that as its own first open question.

## Questions for us

- **Which marks become effects?** Rattle needs `total`, `never_panics`, `unconfined` and syscall limits as separate mechanisms. Do our `Div`, `fails` and `needs` rows cover all four, including "may exit" and "may detach a thread" ([open question 3](../../design.md#open-question-3-non-termination))?

## Sources

- Top-level `README.md` (open questions); `rattle/logic/README.md`; `rattle/logic/futures/README.md`
- `rattle/compiler/proving/statements/README.md` (`#what-a-call-may-do`)
- `rattle/tests/programs/cat/src/main.rt` and `cat/specs/Lib.antt`; `tests/programs/counter`
- Full list and coverage notes: [overview](assessment.md#sources)
