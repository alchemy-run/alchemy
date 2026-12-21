# Terra: staging systems compared

An extra page for the Terra folder: Terra is the cleanest example in this set of **multi-stage programming with a separate meta-language**, so this page places it beside the other staging systems the research covers, on the same axes, with one small program (the specialized power function) written in each where a source exists. Back to [overview](overview.md); Terra's own mechanisms are on [metaprogramming](metaprogramming.md).

Terms used throughout. A **stage** is a period in which some code runs (compile time, deploy time, run time). **Staging** is writing one program whose parts run in different stages, with earlier stages producing code for later ones. A **quote** turns code into a value; a **splice** (or escape) inserts a value into quoted code. **Cross-stage persistence** (CSP) is a later stage using a value computed by an earlier one. **Hygiene** means names introduced by generated code cannot capture, or be captured by, the user's names. **Scope extrusion** is generated code referring to a variable outside the binder that should bind it. **Level** or **phase** is the number of quotes around a piece of code minus the splices.

Cells marked **(analysis)** are this page's own conclusions from the cited material; everything else is cited. Snippets are **(real)** when copied from a cited source and **(sketch)** otherwise.

---

## 1. The one table

| System | Meta-language = object language? | Quotes typed? | When is generated code type-checked? | Can stages share variables? | Can a later stage be shipped or serialized? | Guarantees |
| --- | --- | --- | --- | --- | --- | --- |
| **Terra / Lua** | No: Lua (dynamic, GC) builds Terra (static, C-like) | Quotes carry a Terra type once built (`q:gettype()`), but Lua has no `Code<T>` type | At definition of each quote/function (eager since 2016); generator never checked | Yes, one lexical scope: Lua values are copied in at definition; Terra variables appear in Lua as symbols | Yes: `saveobj` writes `.o`/`.so`/executable with no Lua; pointers into Lua's heap are baked as raw addresses (analysis: not portable) | Hygiene; scope extrusion detected when the receiving function is checked; no "well-typed generator ⇒ well-typed code" |
| **MetaOCaml** (BER N153, May 2025) | Yes: OCaml | Yes: `'a code` | When the generator is type-checked; generated code compiles "by construction" | Locals by `lift` (value); globals by name ("common knowledge") | Yes: closed code can be printed and compiled offline, or `Runcode.run` online | Well-formed, well-typed, well-scoped; extrusion "detected already during code generation" |
| **LMS** (Scala) | Yes: Scala (heterogeneous targets: C, CUDA) | No quotes: stages are types, `Rep[T]` vs `T` | When the generator is type-checked | Homogeneous: generator heap objects accessible ("cross-stage persistence") | Yes, by code generation to other targets | "if the generator is well-typed so is the generated code" |
| **Zig `comptime`** | Yes: Zig | No quotes; comptime values fold into code | Ordinary compilation (once) | Comptime values usable at run time if representable | Run-time code is the binary; comptime state is not shipped | Generated code checked like source; comptime is hermetic except `@embedFile`/`@import` |
| **Scala 3** quotes and splices | Yes: Scala | Yes: `Expr[T]`, `Type[T]` | When the macro/quote is type-checked; "If a quote typechecks, the code it generates typechecks" | Locals only at their own level; lift with `ToExpr`; globals at any level | Macros: inlined at compile time; runtime staging (`scala.quoted.staging`) on the JVM | Level consistency static; extrusion checked at run time under `-Xcheck-macros` |
| **Racket** phases | Yes: Racket (`#lang` changes the surface) | Syntax objects carry scopes, not types (Typed Racket aside) | After expansion, by whatever checker the `#lang` installs | Only by requiring a module again at another phase, getting a separate instance | Compiled modules strip compile-time code; no closure shipping | Hygiene by sets of scopes; wrong-phase references are unbound-identifier errors; compile-time internal effects discarded |
| **Julia `@generated`** | Yes: Julia | No: generator returns an untyped `Expr` | When the generated body is inferred and compiled for that type signature (JIT) | Generator sees argument **types only**, not values | No | Purity required, not fully checked ("can currently only detect a subset of the invalid operations") |
| **Lean 4** elaboration (`meta`) | Yes: Lean | `Syntax` (category-tagged, advisory) and `Expr` (kernel terms) | `Expr` results are kernel-checked when declared | `meta` code calls only `meta` code; import a module twice to use it in both | Compiled code only; meta code not shipped | Small kernel re-checks every declaration; hygiene by macro scopes |
| **Wing** preflight/inflight | Yes: one language, two phases | Phase is part of every function type | Ordinary type checking, with phase rules | Preflight values lifted into inflight if liftable; never the reverse | Yes: inflight closures become bundled JS shipped to cloud functions | Phase errors static; liftability partly at synthesis time |

Sources for the non-Terra rows: [MetaOCaml ten years later](https://okmij.org/ftp/meta-programming/design-10.pdf) (2026), [LMS](https://infoscience.epfl.ch/record/150347/files/gpce63-rompf.pdf) (GPCE 2010), [Zig](../zig/metaprogramming.md#3-compile-time-code-execution), [Scala 3](../scala3/metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle), [Racket](../racket/metaprogramming.md#67-compared-with-scala-3-zig-lean-and-wing), [Julia manual, Generated functions](https://docs.julialang.org/en/v1/manual/metaprogramming/) (1.13.5), [Lean](../lean4/metaprogramming.md#the-meta-phase), [Wing](../wing/phases.md#12-side-by-side-with-staged-programming).

---

## 2. The same program in each

### Terra: a Lua function returns a specialized Terra function

**(real, `docs/index.md`)**

```lua
function makePowN(N)
    local function emit(a,N)
        if N == 0 then return 1
      else return `a*[emit(a,N-1)]
      end
    end
    return terra(a : double)
        return [emit(a,N)]
    end
end

local mymath = {}
for n = 1,10 do
    mymath["pow"..n] = makePowN(n)
end
print(mymath.pow3(2)) -- 8
```

`emit` is Lua; `` `a*[…] `` is a Terra quote with a splice. Nothing tells Lua that `emit` returns Terra code of type `double`.

### MetaOCaml: typed brackets

**(real, Taha 2004 §2.2)**

```ocaml
let rec power (n, x) =
  match n with
    0 -> .<1>. | n -> .<.~x * .~(power (n-1, x))>.;;

let power2 = .! .<fun x -> .~(power (2,.<x>.))>.;;
```

`x : int code`, and the type checker rejects `1 + .<5>.`. Kiselyov's 2026 system description states the guarantee: "the generated code is well-formed, well-typed and well-scoped, by construction."

### LMS: stages by type

**(real, LMS §1)**

```scala
trait PowerA { this: Arith =>
  def power(b: Rep[Double], x: Int): Rep[Double] =
    if (x == 0) 1.0 else b * power(b, x - 1)
}
```

No quote syntax. `b: Rep[Double]` *is* the annotation; `*` on `Rep` builds IR. The Terra authors' objection, from PLDI 2013 §7: "In practice we have found that this type-directed staging makes it difficult to know when code will execute."

### Zig: comptime parameter

**(sketch)**

```zig
fn power(comptime n: u32, x: f64) f64 {
    var r: f64 = 1;
    inline for (0..n) |_| r *= x;   // unrolled at compile time
    return r;
}
```

No code values at all; the compiler unrolls. Generated code is just Zig.

### Scala 3: quotes and splices

**(sketch, after the reference's `unrolledPowerCode`)**

```scala
def powerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  if n == 0 then '{ 1.0 } else '{ $x * ${ powerCode(x, n - 1) } }
```

`'{ power($x, n) }` with a local `n` is a level error; `${ Expr(n) }` lifts it ([scala3 §5.3](../scala3/metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle)).

### Julia: a generator over types

**(real, Julia manual)**

```julia
julia> @generated function foo(x)
           Core.println(x)
           return :(x * x)
       end
```

The body runs once per argument *type*; `x` inside the generator is `Int64`, not `2`. A power function specialized on the exponent would need the exponent in a type (`Val{3}`).

### Racket: a macro at phase 1

**(sketch)**

```racket
(define-syntax (power stx)
  (syntax-case stx ()
    [(_ x 0) #'1]
    [(_ x n) #`(* x (power x #,(sub1 (syntax->datum #'n))))]))
```

The transformer runs at phase 1, in its own instance of every module it requires.

### Wing: a closure that crosses into the runtime

**(sketch, after [wing/phases.md](../wing/phases.md#1-the-two-phases-in-one-example))**

```js
let bucket = new cloud.Bucket();           // preflight: a resource
new cloud.Function(inflight () => {        // inflight: shipped code
  bucket.put("k", "v");                    // lifted: becomes a client + IAM grant
});
```

Here the later stage is not specialized code but a shipped closure; the capture is a resource identity, not a value.

---

## 3. Axis by axis

### Is the meta-language the same language?

Terra is the only system here where it is not. The SNAPL paper defends the choice: "Using a statically-typed high-level language in a two-language system can introduce added complexity. It adds an additional set of typing rules to the high-level language that is different from the low-level type system, as well as an additional phase of type checking." And: "Some meta-programming systems such as MetaML avoid this complexity by making the staging language and target language the same, but this design is not possible when we explicitly want to use different languages."

(analysis) The cost shows up as Terra's scorecard: everything the meta-language can do is unchecked, and the object language has no polymorphism of its own because Lua provides it. A same-language design (Zig, Lean, MetaOCaml) gets one type system for both and lets ordinary code run at either stage; it pays by making the core language expressive enough to be its own generator language.

### Typed or untyped quotes?

| Typed at the meta level | Typed only after construction | Untyped |
| --- | --- | --- |
| MetaOCaml `'a code`, Scala `Expr[T]`, LMS `Rep[T]`, Lean `Expr` (kernel) | Terra (eager checking gives each quote a type, readable from Lua) | Julia `Expr`, Racket syntax objects, Lean `Syntax` (category tags are advisory) |

Terra's middle position is a 2016 addition: quotes were untyped until type checking moved to definition time ([metaprogramming §7](metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here)).

### When is generated code type-checked?

| When | Systems | Consequence |
| --- | --- | --- |
| When the *generator* is checked | MetaOCaml, Scala 3, LMS | Every input to the generator yields well-typed code |
| When each piece of generated code is built | Terra (since 2016), Lean (kernel at `addDecl`) | Errors per input, located at the generator call that built the bad code |
| When the generated code is first compiled | Terra before 2016, Julia | Errors can surface far from their cause; Terra abandoned this for that reason |

### Can stages share variables?

| Rule | Systems |
| --- | --- |
| One lexical scope; values copied at definition; object variables seen as symbols | Terra |
| Locals one level only; lift by value; globals by name | Scala 3, MetaOCaml |
| Separate instance per phase | Racket, Lean (import twice) |
| Comptime values fold into run-time code | Zig |
| Only types cross (values only when lifted into types: `Val{3}`, `NTuple{N}`, [Julia metaprogramming §5](../julia/metaprogramming.md#5-values-in-types-val-and-constant-propagation)) | Julia `@generated` |
| Liftable values and resources cross one way | Wing |

MetaOCaml's two kinds of CSP clarify Terra's: globally bound names (`Int.shift_left`) are emitted as names because the later stage has the same library; locally bound values must be lifted, and lifting a mutable reference or an open channel has no meaning offline ("If chancode is saved into a file and then compiled and executed on a different computer … what exactly the open channel value … might possibly mean there"). Terra's rule converts Lua globals, functions and constants correctly, and turns Lua-allocated aggregates into raw pointers ([metaprogramming §12](metaprogramming.md#12-cross-stage-values-that-do-not-travel)).

### Can a later stage be shipped?

| | What is shipped | What it may depend on |
| --- | --- | --- |
| Terra | Object file or executable (`saveobj`), CUDA/AMDGPU kernels, or JIT in-process | Whatever was baked: constants, other Terra functions, C libraries; process-specific pointers are not rejected |
| MetaOCaml | Closed code printed to a file and compiled, or run in-process | Shared standard library names |
| LMS | Generated C/CUDA/Scala | Its own runtime |
| Wing | Bundled JS per inflight closure | Lifted values as JS literals, resources as clients from environment variables |
| Unison (for reference) | Closures by content hash | Dependencies fetched by hash |

(analysis) Only Wing and Unison treat "ship the later stage to another machine" as the main use. Terra treats it as an export of compiled code; its CSP rule was designed for the JIT case.

### What guarantees hold?

| Guarantee | Terra | MetaOCaml | Scala 3 | LMS | Racket | Julia | Lean | Wing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Hygiene | Yes (renaming at specialization; `symbol` to opt out) | Yes | Yes | n/a (no names in quotes) | Yes (sets of scopes) | Partial (`esc` opts in) | Yes (macro scopes) | n/a |
| No scope extrusion | Detected at use (type check of receiver) | Detected at splice | Run-time check under a flag | By construction (shallow embedding) | Unbound identifier | n/a | n/a | n/a |
| Well-typed generator ⇒ well-typed code | No | Yes | Yes | Yes | No | No | No (kernel checks results) | Yes for phase rules |
| Earlier stage is hermetic | No (full Lua I/O) | No | Partly | No | Internal effects discarded per instance | Purity required, partly checked | No (arbitrary `IO`) | No (Node I/O) |

---

## 4. What Terra adds that the others do not

| Feature | Closest analogue elsewhere | Difference |
| --- | --- | --- |
| Exotypes: lazily queried layout and method properties | F# type providers, Ur's record metaprogramming | Run during staged compilation and produce raw C-like layouts; providers run ahead of time on the CLR |
| Generate, compile, run, measure, regenerate in one process | MetaOCaml `Runcode.run`, Scala runtime staging | Terra's target is LLVM machine code with SIMD vectors, intrinsics and GPU kernels; the auto-tuner pattern (PLDI 2013 DGEMM) is the headline use |
| Parser extensions keyed by entry keywords | Racket `#lang`, Lean `syntax` | Co-embeds whole DSLs (Regent) beside Lua and Terra in one file |
| Compartmentalized runtimes | — | The object language never touches the meta-language's GC; "Terra code can run in another thread (we use pthreads directly) without worrying about interaction with Lua's runtime or garbage collector" (SNAPL) |

## 5. Options for a three-stage language

| Option | From | Gain | Cost |
| --- | --- | --- | --- |
| Separate meta-language for compile and deploy stages | Terra | Small object language; generators in a convenient dynamic language | Unchecked generators; two languages; Lua-style "constant baking" surprises |
| One language, stages as quotes with typed code | MetaOCaml, Scala 3 | Well-typed generator ⇒ well-typed generated code | Level rules users must learn; quotes in signatures |
| One language, stages as types | LMS | No quote syntax | Hard to see when code runs (Terra's critique) |
| One language, stage inferred, explicit form on hover | [design open question 13](../../design.md#open-question-13-implicit-or-explicit-stages) | Light syntax | Inference must be predictable; Wing shows the analysis holes |
| Eager checking of each generated fragment | Terra 2016 | Errors near their cause; types of built code available to generators | Declarations need types up front |
| Lazy, memoized, termination-bounded property functions for computed types | Terra exotypes | Recursive generic types compose | Authors must write them functionally; order of queries is the compiler's |
| Scope-extrusion detection at generation time | MetaOCaml | Detailed, early errors | Run-time check in the generator |
| CSP split into "by name" (shared library) and "by value" (lifted data), with a kind for "cannot cross" | MetaOCaml analysis, [design §8.2](../../design.md#82-closure-serialization) | Shipped closures carry identities, not pointers | Needs a kind or effect for non-liftable values |
| Stage polymorphism (one evaluator interprets or generates) | Amin and Rompf, POPL 2018 | A verifier's interpreter over models doubles as a compiler of per-model checks | Every operation needs a `lift` path |

## Sources

- Terra: see [metaprogramming sources](metaprogramming.md#sources) (docs, `CHANGES.md`, PLDI 2013, PLDI 2014, SNAPL 2015, `terralib.lua`, `tcompiler.cpp`), all read 2026-12-20.
- Oleg Kiselyov, *MetaOCaml: ten years later – System description*, Science of Computer Programming 250 (2026) 103397, https://okmij.org/ftp/meta-programming/design-10.pdf; read the abstract, §1–2, §4.1 (scope extrusion), §5–5.1 (CSP, online vs offline). Current version N153 (May 2025) per §1.
- Walid Taha, *A Gentle Introduction to Multi-stage Programming*, DSPG 2004, CiteSeerX PDF; read §1–3.5 (constructs, power, staged interpreter).
- Tiark Rompf, Martin Odersky, *Lightweight Modular Staging*, GPCE 2010, https://infoscience.epfl.ch/record/150347/files/gpce63-rompf.pdf; read §1 (`Rep[T]`, the list of LMS properties).
- Nada Amin, Tiark Rompf, *Collapsing Towers of Interpreters*, POPL 2018, https://www.cs.purdue.edu/homes/rompf/papers/amin-popl18.pdf; read the abstract, §1–3 (stage polymorphism, Pink).
- Julia manual 1.13.5, Metaprogramming, "Generated functions", https://docs.julialang.org/en/v1/manual/metaprogramming/ (fetched 2026-12-20; access to types only, purity, world age, the `foo` example).
- In this repo (read for the comparison rows): [zig/metaprogramming.md](../zig/metaprogramming.md), [scala3/metaprogramming.md](../scala3/metaprogramming.md) §5, [racket/metaprogramming.md](../racket/metaprogramming.md) §6, [lean4/metaprogramming.md](../lean4/metaprogramming.md), [wing/phases.md](../wing/phases.md) §12, [design.md](../../design.md).

Not verified: the Zig, Scala 3, Racket and Wing snippets are sketches; the Racket and Julia rows rely on this repo's Racket page and the Julia manual, not on running either system. Julia's `esc` hygiene opt-in is confirmed by the manual's Hygiene section ([Julia metaprogramming §2](../julia/metaprogramming.md#hygiene-rename-locals-resolve-globals-at-the-definition-site-esc-to-opt-out)).
