# Blood: type system

Syntax, the keyword list, ADTs and patterns, methods and traits, loops, generics, ownership kinds and parameter modes, refined types, contracts and check elision. Back to [overview](overview.md). Where values live and who frees them is on [memory](memory.md); derivation and reflection on [metaprogramming](metaprogramming.md).

Labels: **Real**, **Verified**, **Claimed**, **Inferred**, **Sketch**, **Unknown** ([overview](assessment.md#labels)).

**What was read for this page.** The `blood guide` text in full; the compiler diagnostics on syntax, patterns, generics, refinements and ownership (~600 of ~2,000 sentences); std `core`, `num`, `copy`, `text`, `time`, `rand`, `iter`, `option`, `result`, `bytes_ops`, `map_table` and `tasks` (declarations and doc comments); psychoscript's "Hard Blood Rules" and thermite's `CONTRIBUTING.md` in full; censuses over all 1,439 public files.

> Forms found later by a census of all public Blood source, and not covered on this page, are in [syntax](syntax.md): `scope(max_concurrency = N) { }`, map literals `["k": v]`, closure parameter binders `|mut x: T|` and `|move x: T|`, `for x in mut xs`, positional enum variants, raw identifiers `r#kw`, and a `layer X = { … }` group used as a bundle in a `needs` row.

---

## Syntax

### A function (Real)

The guide's five "core laws" fix the surface:

```text
// Real: `blood guide` (embedded in the 0.0.4 compiler)
  1. Ownership: params borrow; `mut x: T` (not `x: mut T`), `move x: T`; `let x = ..` (mutable).
  2. Length: `.len()` everywhere (`.len` is legacy compat on `str`/slices only).
  3. Failures: `fn f() -> T fails { E }`; `?`/`??`; `try { .. } catch { E { .. } => .. }`; tests omit `fails`.
  4. Effects: `needs { S }`; `provide { Layer } { .. }` at root (`std.os.Libc`, `std.sys.Host`).
  5. Syntax: bare items are public (`priv` marks file-private); `.` not `::`; `if x is .Some(v)`; `"${e}"`; tail returns.
```

The canonical package the guide prints:

```blood
// Real: `blood guide`, "Canonical minimal package (copy-paste; `blood check` is clean)", src/app.blood
namespace app;
@derive(Copy)
pub struct Point { x: i64, y: i64 }
@derive(Copy)
pub enum Shape { Dot, Line { a: Point, b: Point } }
pub fn area(s: Shape) -> i64 fails { std.Malformed } {
    match s {
        Shape.Line { a, b } => (b.x - a.x) * (b.y - a.y),
        Shape.Dot => 0,
    }
}
test "shapes" {
    let p = Point { x: 1, y: 2 }
    let s = Shape.Line { a: p, b: Point { x: 5, y: 6 } }
    let total = area(s)?
    assert total == 18
}
```

(The binary stores the guide in fragments; closing braces and the `$` of rule 5 are restored here.)

| Feature | Seen as | Label |
| --- | --- | --- |
| Files | every definition is preceded by its `namespace x;`; names are fully qualified at declaration (`pub fn std.sys.temp_dir()`) or relative to the namespace | Real |
| Visibility | `pub`, bare and `priv`. The guide: "bare items are public (`priv` marks file-private)"; thermite: bare items are "public across packages", so mark library API `pub` and everything else `priv` | Real |
| Paths | `.` only; `::` is refused ("`.` not `::`") | Real |
| Statements | `;` optional; the last expression is the value ("tail returns") | Real |
| Locals | `let x = e` is reassignable; `let mut` is the old form ("zero `let mut`", psychoscript rule 1) | Real |
| Arguments | positional, then labelled ("write positional arguments first, or label this argument") | Real (diagnostic) |
| Conversions | no `as`: "a form Blood replaced: `as` becomes a conversion (`.to_u64()`)" | Real (diagnostic) |
| Strings | `"$a and ${b.c}"` interpolates, `$$` is a literal `$`; `"""` block strings; `b"…"` byte strings; `c"…"` C strings; no `+` on `str` | Real |
| Collections | list literals `[a, b]`, comprehensions `[f(x) for x in xs]`, struct update `{ fields: …, ..v.clone() }` | Real (std/meta.blood) |
| Comments | `//` and `///` doc comments with `[[std.sys.Fs.stat]]` links; no `/* */` | Real |
| Numbers | literal suffixes (`0u32`, `1u8`), `_` separators, hex | Real |

### The full keyword list (Verified)

The site's highlighter listed the keywords in November. The 0.0.4 compiler retires three of them and the corpus adds several the highlighter lacked. Short keywords are compiled into the binary inline, so this list is assembled from the highlighter, diagnostics and the corpus.

| Group | Words | Status |
| --- | --- | --- |
| Declarations | `namespace` `fn` `struct` `enum` `trait` `impl` `type` `const` `test` `service` `layer` `bundle` `extern` `shareable` `linear` `pub` `priv` | Real use |
| Control | `let` `if` `else` `match` `is` `for` `in` `while` `loop` `break` `continue` `return` `defer` `errdefer` | Real use |
| Effects and errors | `needs` `fails` `fail` `try` `catch` `provide` `suspends` | Real use |
| Concurrency | `scope` `fork` | Real use; `all`/`race` are ordinary identifiers in app code ("expected at least two concurrent arms" shows a multi-arm construct exists, spelling Unknown) |
| Ownership | `mut` `move` `view` `from` `dyn` | Real use (`dyn`: diagnostics only) |
| Contracts | `requires` `ensures` `where` `assert` | Real use |
| Metaprogramming | `quote` | Real use (std) |
| Retired | `as`, `inout`, `region` ("`inout` becomes `mut`, `region { .. }` becomes `provide { std.mem.Arena } { .. }`"), `.copy()` ("`.copy()` is retired") | Real (diagnostic) |
| Older forms still in app code | `copy struct` (thermite, hex) beside `@derive(Copy)`; `recur(…)` (11 uses, thermite) beside `continue(…)` | Real |

Built-in types: `u8 u16 u32 u64 i8 i16 i32 i64 f16 f32 f64 bool str`, `()`, tuples, `[T; N]`, slices `[T]`, `simd<T, N>`, the runtime buffer `buf<T>` (Real, `std.meta.TyNode`). The lexer also has `@attr` attributes and `#hex` literals ([metaprogramming](metaprogramming.md#hash-literals)).

### A forgiving parser (Claimed)

Kit, 2026-11-09: the parser is "extra tolerant of near-misses", auto-fixing and reporting. The 0.0.4 compiler shows the same stance in a stricter form: most diagnostics name the fix (`blood check --fix` applies them), and retired spellings are reported as "a form Blood replaced" (Real). We found no "bring-your-own-syntax" plugin facility (Verified absence of any syntax-extension diagnostic).

---

## ADTs, `match`, `is` (Real)

Structs and enums take record fields with defaults; enum variants are records or unit. Variants are written in full (`std.Option.Some { value }`) or with a leading dot where the type is known (`.Some(v)`).

```blood
// Real: std/sys.blood
@derive(std.Eq, std.Show)
pub enum std.sys.SqlValue {
    Null,
    Int { value: i64 },
    Text { value: str },
    Bool { value: bool },
    Json { text: str },
}
```

`is` tests a pattern as a boolean, binds names, and chains with `&&`:

```blood
// Real: std/sys/host.blood
if std.sys.Env.var(primary) is std.Option.Some { value } && value.len > 0u64 {
    return std.Option.Some { value }
}
```

The patterns the compiler reflects (`std.meta.PatNode`, Real): wildcard, binding, literal, variant, struct, tuple, or-pattern (`.Null | .Bool { .. }`), slice with a rest, bare `const`, and integer ranges `lo..hi` / `lo..=hi` "over one unsigned scalar". The rules the checker enforces (Real diagnostics):

```text
the `match` has no arm for a case: name the missing variant (`.Some(v)`, `.None`, `.Ok(x)`, `.Err(e)`), and use `_` only as a last resort
a `match` guard must be a pure read-only expression: it cannot assign, mutate (`mut`), `move`, fail, defer, or call functions with `needs`
a `let .. else` block must diverge: end it in `fail`, `return`, `break` or `continue`
a range pattern matches an unsigned integer or a byte: a signed scalar ranges through a guard (`arm if x >= lo && x <= hi`)
an earlier `match` arm already covers this one: delete the arm, or move it above the arm that swallows it
```

Pattern bindings are views of the scrutinee, so "an enum's payload can't be changed in place" (thermite CONTRIBUTING, Real); `match move x` consumes it ([memory](memory.md#5-aliasing-sharing-and-mutation)). A linear enum must be `match`ed, not tested with `is` (Real diagnostic).

## Methods declared as `Type.name` (Real)

A method is a top-level function named `Type.method` whose first parameter is the receiver. These are the type's "companion" functions. Calls use either form: `std.Vec.len<u8>(b)` or `b.len()`.

```blood
// Real: std/sys/host.blood
pub fn std.sys.IoError.with_path(e: std.sys.IoError, label: str) -> std.sys.IoError {
    std.sys.IoError {
        kind: e.kind,
        path: if e.path.len > 0 { e.path.clone() } else { label.clone() },
    }
}
```

**Traits and `impl` exist** (Real, std and toolchain packages). A trait lists function signatures; `Self` is the implementing type; an `impl` is selected implicitly by trait dispatch (compiler string: "trait impls (DefTag.Impl: selected implicitly by trait dispatch)", Verified).

```blood
// Real: std/num.blood, std/draw.blood
@deriver(std.meta.derive_ord)
@prelude
pub trait Ord {
    fn cmp(a: Self, b: Self) -> Ordering;
    fn unordered(v: Self) -> bool;
}

impl<T: Draw> Draw for Option<T> { … }
```

| Corpus | `trait` declarations | `impl` blocks |
| --- | ---: | ---: |
| std | 19 | 241 |
| toolchain packages (386 files) | 25 | 301 |
| apps (869 files) | 0 | 1 |

Applications get traits from `@derive` and from std, and put their own abstraction into services ([effects](effects.md#services-layers-handlers)). A trait-returning function picks its impl from where the value goes: "`let p: Point = std.Default.default();` names no type" (Real, std/num.blood). `dyn Trait` exists but "a `dyn` trait takes no type arguments yet: generic trait objects wait for the trait-object runtime" (Real diagnostic); the corpus has no `dyn` use.

## `loop` with state and `continue` (Real)

`loop` takes named state; `continue(next…)` re-enters with new values, and `break v` makes `v` the loop's value. Older code wrote `recur(…)`; std 0.0.4 writes `continue(…)`.

```blood
// Real: std/sys.blood, std.sys.SystemSleep (abridged)
loop (elapsed: u64 = 0) {
    let us = std.sys.sleep_step_us(ns, elapsed)
    if us == 0 { break }
    let rc = provide { std.sys.SleepSys } { std.sys.SleepSys.usleep(us) }
    let now = std.rt.monotonic_ns()
    if now < start { break }
    continue(now - start)
}
```

```text
// Real: diagnostics
`continue` passes a different number of values than the loop holds: pass every loop value in order, as in `loop (n: u64 = 0) { .. continue(n + 1) }`
a `for` that breaks with a value needs an `else`: add `else { .. }` so the miss has a value too, or `break ()`
```

`for … else` is an expression: `let n: u64 = for i: u64 in 0..width { if name.bytes[width + i] == 0 { break i } } else { width };` (Real, std/sys/host.blood). One diagnostic mentions totality: "a definition held to totality returns on some path: make every path diverge (`loop { }`, `fail`, `continue`)". Which definitions are held to it is **Unknown**.

## Generics (Real)

Type parameters take trait bounds (`<T: std.Eq + std.Hash>`), `?Discard` relaxes the implicit droppability bound ([parameter modes](#parameter-modes-move-mut-plain-real)), and explicit type arguments follow the name with no turbofish: `std.Vec.new<str>()`, `Task.join<T, E>(move t)`. Traits can be generic (`trait std.Iter<T>`, `impl<T, I: std.Iter<T>> std.Iter<T> for std.Take<I>`).

What generics cannot do yet (Real diagnostics): "type arguments written on a value path (`Type<A, B>.method()`) are not built yet"; "a service op takes no type arguments". Numbers in types appear only in built-ins (`[T; N]`, `simd<u8, 32>`). **Inferred (high):** there are no user const generics: `std/draw.blood` writes one `impl Draw` per array length (`[T; 1]`, `[T; 2]`, `[T; 3]`, `[T; 4]`, `[T; 8]`, `[T; 16]`, `[T; 32]`).

Error rows are polymorphic: a callback's failures pass through its caller with `fails E`.

```blood
// Real: std/map_table.blood
pub fn std.Map.retain<K: std.Eq + std.Hash, V>(mut m: std.Map<K, V>, keep: |K, V| -> bool fails E) fails E {
```

---

## Ownership kinds and parameter modes

The full model is on [memory](memory.md). This section keeps the type-level surface.

### Linear types: compile-time "must consume" (Real)

A `linear` type must be consumed on every path ("linear value must be consumed before scope exit", Real diagnostic). Std uses it for handles whose release matters: tasks, permits, shared counts.

```blood
// Real: std/tasks.blood
pub linear struct BlockingPermit { … }
pub fn BlockingPermit.release(move p: BlockingPermit) { … }
```

An unmarked type is affine: it moves on use and drops implicitly. `@derive(Copy)` makes it copy on every read. The older `copy struct` form (`copy struct Point { x: f64, y: f64 }`, hex) is still accepted in app code.

### `copy struct` (Real)

```blood
// Real: anomalyco/hex site/scripts/annotate/ink_core.blood:10
copy struct Point { x: f64, y: f64 }
// Real: std/sys/host.blood — the current spelling
@derive(Copy)
@repr(C)
pub struct std.sys.TtyMode { words: [u64; 9] }
```

`Copy`, `Clone`, `Discard`, `Storable`, `Portable` and `Shareable` are prelude traits that a type "meets by its parts, never by an impl" (Real, std/copy.blood).

### Parameter modes: `move`, `mut`, plain (Real)

Callers write the mode at the call site as well as in the signature.

| Mode | Seen as | Meaning |
| --- | --- | --- |
| plain | `opts: ScanOpts` | read borrow (Real: "params borrow") |
| `mut` | `mut out: Vec<T>`, call `mut out` | exclusive in-place update the caller sees (Real) |
| `move` | `move t: Task<T, E>`, call `move t` | ownership transfer; required to consume a `linear` value (Real) |
| `view T` | `x: view T`, `-> view T from { b }` | a type modifier for a borrowed value, not a parameter mode: "`view` goes on the type, not the parameter" (Real diagnostic) |
| `?Discard` | `<T: ?Discard>` | the type may be linear, so the body must consume each `T` (Real) |
| closure | `f: \|T\| -> R from { f }`, `\|K, mut V\| -> ()` | closure parameter types name each argument's mode and what the result may borrow (Real) |

`inout` is gone ("`inout` becomes `mut`"). The reflected convention enum still says `Read`, `Inout`, `Move` (Real, `std.meta.Convention`).

---

## Refinements and check elision

### What the site shows (Real + Claimed)

The home-page demo marks the guard `pos + 32 <= len` as a "compiler fact" that removes two bounds checks and one overflow check ("3 checks proved away · 0 runtime traps · 0 unsafe", Claimed). The loop it is about:

```blood
// Real: site excerpt, apps/bgrep/prefilter.blood
while starts - at >= 32 {                      // the guard is the "fact"
    let mut pm: u64 = ((std.simd.u8x32.load(a, at) == vc1)
                     & (std.simd.u8x32.load(b, at) == vc2)).bitmask().to_u64()
    // …
    at = at + 32
}
```

### Refined types in std (Real)

A refined type is an unsigned integer type with a rule over `self`. Std has ten:

```blood
// Real: std/text.blood, std/time.blood, std/rand.blood, std/sys/process.blood
pub type std.text.Ascii = u8 where self < 128;
pub type std.text.Char = u32 where self < 1114112 && (self < 55296 || self > 57343);
pub type std.time.Month = u8 where self >= 1 && self <= 12;
pub type std.time.Nano = u32 where self < 1000000000;
pub type std.rand.Bound = u64 where self >= 1;
pub type std.sys.Width = u64 where self >= 1;
```

`T(x)` builds a value and traps if the rule fails, and the derived `T.check(x)` returns `Option<T>` (Real diagnostic: "the derived member is `check` (`T.check(x)` answers Option<T>), or trap with `T(x)`"). Std calls the trapping form directly: `let month: std.time.Month = std.time.Month((r + 1).to_u8());` (Real, std/time.blood).

What the checker accepts (Real diagnostics):

```text
the checker proves a refined type's rule only over an unsigned base, so this `i…
a value of one refined type is not proved to meet another's rule, even over the same base: read it as its base and …
an aggregate or stacked base cannot carry a law yet: aggregate checks are not built
a `str` check would move borrowed bytes into `Some`: use the trap form `T(s)` until refined str is supported
text never lends its bytes mutably: a `str` is bytes that stay valid UTF-8, and a refined value never lends its base mutably
```

Refinements reach derivers: a field's `std.meta.Refined` carries its base, rule text and a derived predicate `holds`, so derived JSON and CLI parsers check the rule without restating it ([metaprogramming](metaprogramming.md#7-comptime-and-the-content-addressed-store)).

### Contracts: `requires` and `ensures` (Real)

`requires` states a precondition over parameters; `ensures |r|` binds the result.

```blood
// Real: std/bytes_ops.blood:89
pub fn std.bytes.find(buf: [u8], from: u64, to: u64, needle: [u8]) -> u64
    requires from <= to && to <= buf.len ensures |r| r >= from && r <= to {
```

Std has ~200 `requires` and 8 `ensures`; apps have 180 `requires` and none (Verified census). A call that cannot be shown to meet a `requires` keeps a run-time check that traps (`requires_violation`, Verified trap name). A proved violation is a compile error: "the checker proved a `requires` or `ensures` law broken here: tighten the law, or make the call satisfy it" (Real). One std idiom uses `requires` as an assertion the prover can see: `priv fn det_owner_check(ok: bool) requires ok {}` (Real, std/tasks.blood).

The guide-level example of the user's side:

```text
// Real: diagnostics for std.text.push_byte (`requires b < 128`)
`std.text.push_byte` gets a byte not proven ASCII; a byte at or past 128 is one byte of a multi-byte UTF-8 scalar and traps its `requires b < 128` check
prove the byte `< 128` (a literal, `x & 127`, an `if b < 128` / `if b >= 'A' && b <= 'Z'` branch, `std.text.Ascii`), or append with `std.text.push_char` …
```

### How checks are discharged (Inferred)

The compiler's `blood.prove` module names show a difference-constraint solver over dominating guards: `diff_bounds_spfa_with_adj`, `diff_build_adj`, `facts_apply_guard_direct`, `facts_apply_le_aff`, `cfg_dominates`, `check_mul_nowrap` (Verified symbol names). **Inferred (medium):** facts are linear inequalities of the form `x - y <= c` collected from branch guards that dominate a check, closed by shortest paths (SPFA), which is enough for bounds, overflow and unsigned-integer rules. It is not an SMT solver: no solver library is linked and no SMT strings appear (Verified absence). Overflow is checked by default; `@overflow(wrap)` opts a function out (1,930 `@overflow` attributes in the corpus). `blood profile --prove` reports what was proved (Real, CLI usage text).

### A refinement in a type, on a constant (Claimed)

Kit's 2026-11-08 sketch, headed "Constants are checked before your program runs", is the November form of what shipped:

```blood
// Claimed: sketch image HWoNCTabAAANovm.jpg
type Port = u16 where 1 <= self
const BROKEN: Port = 0
```

The shipped syntax matches. Whether `const BROKEN: Port = 0` is a compile error rather than a trap at first use is **Inferred (medium)**: a `const` initializer is evaluated by the compiler ("a `const` initializer must be a constant expression: literals, other `const`s, and calls the eval stage can run with no `needs` and no allocation"), and the compiler has a "constant traps before entry" message (Verified), so a failing constant is reported at build time.

### What is not shown

Refined types over `str`, records or signed integers are not built yet (Real diagnostics above). Quantified or relational contracts (over all elements of a slice) do not appear. Whether `ensures` is proved at the definition or only assumed at call sites is **Unknown**.

---

## Scorecard

| Area | Blood | Label |
| --- | --- | --- |
| Syntax | Rust-like; `.`-paths, `.Some(x)`, `@attr`, interpolation, comprehensions, `pub`/bare/`priv` | Real |
| ADTs | structs and enums with record variants, field defaults, `@repr`, or/slice/range/const patterns, exhaustiveness, `let … else` | Real |
| Methods and traits | `fn Type.name`; traits with `@deriver`; `impl` blocks in std and packages, almost none in apps; `dyn Trait` without generics | Real |
| Generics | bounds, `?Discard`, generic traits, `fails E` rows; no const generics, no type arguments on value paths | Real + Inferred |
| Ownership | `linear`, `@derive(Copy)`, `move`/`mut` at both ends, `view T … from { p }` | Real |
| Refinements | `type T = uN where …` with `T(x)` and `T.check(x)`; unsigned bases only | Real |
| Contracts | `requires`, `ensures \|r\|`; proved, refuted or trapped | Real |
| Overflow | checked by default; `@overflow(wrap)` | Real |
| Iteration | `loop (state) { … continue(next) }`, `for … else` as an expression | Real |

## What we take

- **`linear` as a kind, not a library.** "Linear value must be consumed before scope exit" is the property our `cap` kind needs ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)). `?Discard` lets generic code accept linear arguments.
- **Call-site ownership markers (`move`, `mut`).** In a pure language they become in-place-update hints that Perceus can check ([§12 Memory model](../../design.md#12-memory-model)).
- **`loop (state = init) { … continue(next) }`**: imperative-looking iteration that is tail recursion, which keeps the core functional ([§1.6](../../design.md#16-additional-requirements-from-the-design-discussion)).
- **Refined types with two constructors.** `T(x)` traps, `T.check(x)` returns an option, and both are derived from the one rule. Derivers read the rule as data, so parsers check it for free. This is the shape for our `where` types ([§6.1](../../design.md#61-refinements-and-dependent-types)).
- **`ensures |r|` and a decidable prover.** A difference-constraint fragment covers bounds and overflow with predictable cost; our verifier can use the same fragment as the fast path before SMT.

## What we leave

- **Rust surface syntax with `.`-paths and `Type.method` functions.** Our surface question ([open question 5](../../design.md#open-question-5-surface-syntax)) is about refinements and unions, which Blood handles only over unsigned integers.
- **Imperative core** (`while`, reassignment, mutable locals by default). We want pure semantics with in-place execution.
- **`[u8]`/`u64` as everyday types.** We keep exact `Int`/`Nat` with fixed widths opt-in ([§5.2](../../design.md#52-numbers)). `@overflow(wrap)` is still a good model for our `wrapping_*` opt-out.

## Questions for us

- **Contracts or refinement types?** Blood has both and uses both: `where` for value sets, `requires`/`ensures` for relations between parameters and the result. We lean toward `where` in types ([§6.1](../../design.md#61-refinements-and-dependent-types)); Blood's split suggests we want both.

## Sources

- Std source from the 0.0.4 store: `std/core.blood`, `num.blood`, `copy.blood`, `text.blood`, `time.blood`, `rand.blood`, `iter.blood`, `draw.blood`, `bytes_ops.blood`, `map_table.blood`, `tasks.blood`, `sys.blood`, `sys/host.blood`, `sys/process.blood`, `meta.blood`, `meta_nodes.blood`
- `blood` 0.0.4 binary: the `blood guide` text, diagnostics, `blood.prove.*` symbol names
- `anomalyco/psychoscript` `blood/ARCHITECTURE.md`; `anomalyco/thermite` `blood/CONTRIBUTING.md`, `blood/thermite/*.blood` (`recur`, `copy struct`); `anomalyco/hex` `site/scripts/annotate/ink_core.blood`
- blood-lang.org bundles (`apps/bgrep/prefilter.blood` excerpt, home-page proof demo, highlighter keyword table in `bgrepSpec-DRaMFDG-.js`)
- Kit Langton: https://x.com/kitlangton/status/2119596857022460041 (near-miss parser), …/2119521296698806406 (the `Port` sketch image)
- Full list: [overview](assessment.md#sources)
