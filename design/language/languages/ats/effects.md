# ATS: effects

ATS's dynamics is impure ML: any function may print, mutate references, raise exceptions or loop, unless its arrow says otherwise. The arrow carries an **effect set** drawn from four fixed effects (non-termination, exceptions, reference use, writes) and a function/closure kind; the checker rejects a call that would incur an effect the enclosing function forbids. There are no effect handlers, no continuations and no user-defined effects. What ATS uses instead for resources and protocols is **linear types**: an open file, a held lock, a channel in a given protocol state is a linear value or view that must be consumed. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## Effect tags on function types

Tags go between `<` and `>` on an arrow (`-<…>`) or after a function's colon (`:<…>`). The tag language, read from `src/pats_parsing_base.dats` and `src/pats_trans1_effect.dats`:

| Tag | Meaning |
| --- | --- |
| `<>` or `<0>` | Empty effect set: pure and terminating |
| `<1>` | All effects |
| `!ntm`, `!exn`, `!ref`, `!wrt` | Add one effect: non-termination, exception, reference, write ("writeover") |
| `~ntm` etc. | Remove one effect from the set built so far |
| `!exnwrt`, `!refwrt`, `!exnrefwrt` | Shorthands |
| `!laz` | All effects except `ref` (for lazy evaluation) |
| `prf` | Proof function (total, erased) |
| `lin` | Linear function (`-<lin,prf>`: a linear proof function, used by `vtakeout`) |
| `fun0`/`fun1`, `clo`, `cloptr0`/`cloptr1`, `cloref0`/`cloref1`, `lincloptr0`/`lincloptr1` | Function kind (envless, flat closure, linear heap closure, GC'd closure) with no effects (0) or all effects (1) |

The four effects are a bit set fixed in the compiler. **(real, `src/pats_effect.dats`)**

```ats
#define EFFntm 0 // nonterm
#define EFFexn 1 // exception
#define EFFref 2 // reference
#define EFFwrt 3 // writeover
//
// HX-2012-03:
// the maximal numberof effect is required to
// strictly less than the size of unsigned int
// as one bit is needed for the-rest-of-effects
//
#define MAX_EFFECT_NUMBER 4
```

Real signatures carry them. **(real, `libats/libc/SATS/stdio.sats`, book ch. 12, 13)**

```ats
fun fopen{m:fm} (path: NSH(string), fmode(m)) :<!wrt> FILEptr0(m) = "mac#%"
fun fclose0_exn (filr: FILEref):<!exnwrt> void = "ext#%"
fun cloptr_free{a:t0p}(pclo: cloptr (a)):<!wrt> void
fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r)   // pure, total
```

A violation produces "some disallowed effects may be incurred: " followed by the set (format string in `src/pats_trans3_env_effect.dats`). A recursive function without a termination metric raises the `ntm` effect (`the_effenv_check_ntm` in `src/pats_trans3_looping.dats`), so a `:<>` function must carry a metric. Effect variables exist in the syntax (`E0FFTAGvar`), so arrows can be polymorphic in effects, but the prelude rarely uses them.

What effect tags do **not** do: name which exception can be raised (just "exn"), name which state is touched (just "ref"/"wrt"), or interpret effects (no handlers). They are a purity check, closer to C++ `noexcept`/`const` than to Koka rows.

## Errors

### Exceptions

`exn` is an extensible datatype, and it is **linear**: an exception value is heap-allocated and a handler must free it with `~` (or re-raise it). **(real, book ch. 6)**

```ats
fun listprod3 (xs: list0 (int)) : int = let
  exception ZERO of ()
  fun aux (xs: list0 (int)): int =
    case+ xs of
    | list0_cons (x, xs) => if x = 0 then $raise ZERO() else x * aux (xs)
    | list0_nil () => 1
in
  try aux (xs) with ~ZERO () => 0     // ~ frees the exception value
end
```

The runtime implements `try` with `setjmp` and raising with `longjmp`, pushing a frame allocated with `alloca` onto "a designated global stack" (tutorial, `CHAP_EXCEPTION`; `ccomp/runtime/pats_ccomp_exception.h`). Unwinding runs no cleanup code. The tutorial's advice is to use exceptions only when "the range between the point where an exception is raised and the point where the raised exception is captured" spans many frames, and to treat exceptions like `ArraySubscriptExn` as "meant to be raised but not captured".

Whether the checker prevents raising while linear values are live in frames that the `longjmp` skips was not established from the sources read (unverified). The linear-type papers formalize exceptions only for the non-linear core (DML §6.2).

### Options and error results

Most library functions come in pairs: an `_exn` version that raises (or aborts), and an `_opt` or proof-returning version. The proof-returning style ties the error to the resource. **(real, `libats/libc/SATS/stdio.sats`)**

```ats
fun fclose1 {l:addr}{m:fm}
  (filp: !FILEptr(l, m) >> ptr(l)) :<!wrt>
  [i:int | i <= 0] (option_v (FILE_v (l, m), i < 0) | int i) = "mac#%"
// if fclose fails (i < 0), the caller gets the FILE_v view back: it still owns the open file
```

`assertloc(b)` aborts with the source location at run time; `val-` and `case-` silence non-exhaustiveness and abort on a failed match.

## State

References `ref(T)` are heap cells with `!r` and `:=`, garbage-collected or leaked; the book calls them "a dangerous feature in functional programming" and advises "If you want to run your program without GC, please do not create references in the body of a function". Linear state is preferred: a stack variable `var x` with its view `view@(x)`, or a linear object (`absvtype timer`) passed with `!` ([memory](memory.md#5-aliasing-sharing-and-mutation)).

## Async, concurrency and cancellation

ATS2 has OS threads through pthreads, no async/await, no green threads and no cancellation model.

**Threads** take a linear closure, so the thread owns everything the closure captures. **(real, `libats/SATS/athread.sats`)**

```ats
fun{} athread_create_cloptr (tid: &tid? >> _, fwork: () -<lincloptr1> void) : int(*err*)
fun{} athread_create_cloptr_exn (fwork: ((*void*)) -<lincloptr1> void): lint(*tid*)
```

**Locks** are linear: acquiring returns a linear proof `locked_v` that must be handed back to unlock, so forgetting to unlock is a type error. **(real, book ch. 16 "Locking and Unlocking")**

```ats
absvtype shared(a:vtype) = ptr
absview locked_v
fun shared_make{a:vtype}(x: a): shared(a)
fun shared_ref{a:vtype}(!shared(a)): shared(a)               // count + 1
fun shared_unref{a:vtype}(shared(a)): Option_vt(a)           // count - 1; last owner gets the resource back
fun shared_lock{a:vtype}(!shared(a)): (locked_v | a)
fun shared_unlock{a:vtype}(locked_v | !shared(a), x: a): void
```

The book's implementation of these four functions uses `$UN.castvwtp0`, `$UN.castview0` and `unsafe_spin_vt2t`: "An implementation without such casts would be highly involved even if it could be done." The safety lives in the interface; the implementation is trusted.

**Channels.** The book's linear channel (`channel_insert`/`channel_remove`, blocking on condition variables) illustrates "programmer-centric program verification": queue operations require a proof `ISFUL(id, false)` obtained from `queue_isful`, with a fresh stamp `id2` after every mutation, while `queue_isful` itself is trusted. The paper "A Linear Type System for Multicore Programming in ATS" (Shi and Xi, SCP 2013) formalizes this area; only its bibliographic record was available.

## Session types

Dyadic session types are embedded in the linear types: a channel `chpos(S)` / `chneg(S)` has a protocol `S` as a list of `snd(T)`/`rcv(T)` steps, and each operation changes the channel's type in place. **(real, Xi, Ren, Wu, Blair, *Session Types in a Linearly Typed Multi-Threaded Lambda-Calculus*, 2016)**

```
chanpos_send : (!chpos(snd(T) :: S) >> chpos(S), T) -> 1
chanpos_recv : (!chpos(rcv(T) :: S) >> chpos(S)) -> T
```

The paper proves type preservation and global progress ("the evaluation of a well-typed program in the MTLC can never reach a deadlock"), gains "a form of dependent session types" from ATS's indices, and reports an implementation that "generates Erlang code from well-typed ATS source".

## Laziness and streams

`$delay` builds a memoized thunk (GC'd); `$ldelay(e1, e2)` builds a **linear** thunk with a second expression that frees whatever `e1` captured, so lazy streams work without GC. **(real, tutorial `CHAP_STREAM_VT`)**

```ats
fun from(n: int): stream_vt(int) = $ldelay(stream_vt_cons(n, from(n+1)))
// lazy_vt_force (!) runs the suspension; lazy_vt_free (~) runs the free-expression instead
```

The tutorial: "As far as I can tell, linear stream-based lazy evaluation is currently a unique programming feature of ATS." It is also used to make non-tail-recursive list functions stack-safe (`stream2list_vt` is tail-recursive).

## What ATS has instead of handlers

| Effect-system need | ATS mechanism | Gap |
| --- | --- | --- |
| Declare what a function may do | Four effect tags | No user effects, no capability names (cannot say "writes to S3") |
| Provide an implementation later (Effect's `Layer`/`provide`) | `fun{}` templates overridden by a local `implement` | Compile time only, by lexical scope ([metaprogramming](metaprogramming.md#templates-as-late-binding)) |
| Scoped resource release | Linear values that must be consumed | No finalizers on `longjmp`; linear values do not help when the program aborts |
| Typed errors | `option_vt`, proof-carrying returns, untyped `exn` | Exception type is one open sum; no error rows |
| Interruption, fibers, structured concurrency | None in ATS2 | Session types and linear channels for protocols |

ATS3: none of the effect tag machinery is documented for ATS3 yet; its prelude uses templates and `~`/`!` linear parameters (see [type-system](type-system.md#ats3-changes-to-the-type-system)).

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| A small fixed effect set on arrows, with `<>` meaning pure and total | Cheap purity and termination checks; proofs and pure helpers marked | Too coarse for IAM-style inference: "ref" and "wrt" say nothing about *which* resource |
| Linear exceptions | GC-free exceptions | Handlers must free them; interaction with live linear values unclear |
| Errors that return the resource proof (`fclose1`) | The type says who owns the file after a failure | Proof plumbing at every call |
| Linear lock tokens | Unlock cannot be forgotten | Implementations need unsafe casts |
| Session types on linear channels | Protocol conformance and deadlock freedom, compiled to Erlang | Separate formal system; adoption unknown |

## Sources

- *Introduction to Programming in ATS*, chapters 6 (effects, exceptions, references), 12, 13, 16 (locks, channels): http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html
- Tutorial chapters `CHAP_EXCEPTION`, `CHAP_STREAM_VT`, `CHAP_CLOPTR` in https://github.com/githwxi/ATS-Postiats/tree/master/doc/BOOK/ATS2TUTORIAL
- ATS2 source: `src/pats_effect.dats`, `src/pats_trans1_effect.dats`, `src/pats_parsing_base.dats` (`p_e0fftag`), `src/pats_trans3_env_effect.dats`, `src/pats_trans3_looping.dats`, `ccomp/runtime/pats_ccomp_exception.h`, `libats/SATS/athread.sats`, `libats/libc/SATS/stdio.sats`.
- Hongwei Xi, *Dependent ML*, JFP, §6.2 exceptions, §6.3 references: https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/DML-jfp07.pdf
- Xi, Ren, Wu, Blair, *Session Types in a Linearly Typed Multi-Threaded Lambda-Calculus*, arXiv:1603.03727 (abstract, §1–2 read): https://arxiv.org/abs/1603.03727
- Shi and Xi, *A Linear Type System for Multicore Programming in ATS*, SCP 78(8), 2013, doi:10.1016/j.scico.2012.09.005 (not read; bibliographic data only).
