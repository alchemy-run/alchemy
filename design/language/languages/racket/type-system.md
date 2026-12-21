# Racket: type system

Racket itself is dynamically typed: every value carries a run-time tag and primitive operations check it. What Racket adds on top is a spectrum of specification mechanisms. *Contracts* are run-time-checked specifications attached at module boundaries, with higher-order wrappers and *blame* that names the party at fault. *Typed Racket* is a statically typed sister language whose central feature, *occurrence typing*, is the closest relative of TypeScript's narrowing; it interoperates soundly with untyped code by compiling types to contracts, and that interoperation has a measured cost. Rhombus adds a third point, *static information* propagated by macros. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

---

## 1. Values and data

### 1.1 Everything is a tagged value

A Racket value is either an immediate (fixnums, characters, booleans, `'()`, `#<void>`) or a reference to a heap object (Reference §1.1.5). Predicates (`pair?`, `string?`, `posn?`) are ordinary functions, and every primitive checks its arguments and raises `exn:fail:contract` on misuse. There is no undefined behavior in safe code; `racket/unsafe/ops` is the opt-out ([memory](memory.md#12-escape-hatches)).

### 1.2 Immutable by default where the reader is involved

| Kind | Default | Notes |
| --- | --- | --- |
| Pairs and lists | Immutable | `mcons` mutable pairs are a separate type; "a mutable pair is not a pair" (Reference §4.11) |
| Strings, byte strings, vectors | Mutable when built by procedures, immutable when produced by the reader (literals) | `immutable?` tells which; `string-append` returns a fresh mutable string |
| Hash tables | Both kinds: `hash`/`hasheq` immutable (persistent HAMT), `make-hash` mutable | `equal?`-based, `eqv?`-based or `eq?`-based |
| Boxes | `box` mutable, `box-immutable` immutable | |
| Structs | Fields immutable unless declared `#:mutable` | |
| Variables | Mutable with `set!`; module-level definitions are constant unless the module contains a `set!` for them | Reference §1.1.9; Guide §19.4 |

### 1.3 Structs

`struct` defines a new nominal type with a constructor, predicate and accessors; instances are opaque unless `#:transparent` or `#:prefab`. **(real, Guide §8.4)**

```racket
> (struct posn (x y))
> (write (posn 1 2))
#<posn>
> (struct posn (x y) #:transparent)
> (write (posn 1 2))
#(struct:posn 1 2)
> (write #s(sprout bean))    ; a prefab struct: named by shape, readable, serializable
```

*Structure type properties* (`prop:procedure`, `prop:equal+hash`, `prop:sequence`, `prop:evt`) attach protocols to a struct type, so a struct can be called like a function, compared structurally, iterated or synchronized on. `racket/generic` builds generic interfaces on properties.

### 1.4 Equality

`eq?` compares identity, `eqv?` identity plus numbers and characters, `equal?` structure (and for transparent or `prop:equal+hash` structs, fields). Immutable hash tables keyed by `equal?` are ordinary values. There is no single canonical form: two `equal?` hash tables can have different internal orders, and `eq?`-hashed tables observe identity.

---

## 2. Numbers and text

Racket's numeric tower is Scheme's: exact integers of any size, exact rationals, inexact reals (IEEE doubles, "flonums"), complex numbers, plus single-flonums and extflonums on some platforms. Arithmetic on exact numbers is exact; `(/ 1 3)` is `1/3`. A *fixnum* is a small exact integer stored without allocation, "60–62 bits plus a sign bit" on 64-bit machines; flonums are boxed unless the compiler can unbox them (Guide §19.8). **(sketch)**

```racket
(+ 1/3 2/3)        ; 1        exact
(expt 2 100)       ; 1267650600228229401496703205376
(+ 0.1 0.2)        ; 0.30000000000000004
(exact->inexact 1/3)
```

Strings are sequences of Unicode code points (Racket 9.2 uses Unicode 17.0 for character operations); byte strings are separate. There are no implicit coercions between strings and numbers.

---

## 3. Contracts

### 3.1 Contracts at module boundaries

A contract is a run-time specification attached to a value when it crosses a boundary, normally a module's `provide`. **(real, Guide §7.1)**

```racket
#lang racket
(provide (contract-out [amount (and/c number? positive?)]))
(define amount 150)
```

Flat contracts are predicates, checked once. Function contracts cannot be checked once (a predicate on functions is undecidable), so the contract *wraps* the function and checks each call: arguments against the domain, results against the range (Findler and Felleisen, *Contracts for Higher-Order Functions*, ICFP 2002, §1).

### 3.2 Blame

Each wrapper carries two parties. If an argument violates the domain, the *caller* is blamed; if a result violates the range, the *function's provider* is; for a function passed as an argument, the roles swap, which is how blame stays correct for higher-order code (the paper's `wrap` "has the positive and negative blame positions reversed as befits the domain checking"). A real message, from Typed Racket's interface to an untyped module. **(real, TR Guide §6.3.1)**

```text
increment: broke its own contract
  promised: exact-integer?
  produced: "this is broken"
  in: (-> any/c exact-integer?)
  contract from: (interface for increment)
  blaming: (interface for increment)
   (assuming the contract is correct)
```

"(assuming the contract is correct)" is deliberate: contracts can themselves be wrong, which is why dependent contracts have an "indy" variant that can blame the contract itself.

### 3.3 Dependent contracts

`->i` names arguments so later parts of the contract can depend on earlier values; "indy" means the contract is treated as an independent party. **(real, Guide §7.3.6)**

```racket
(provide
 (contract-out
  [withdraw (->i ([acc account?]
                  [amt (acc) (and/c amount/c (<=/c (balance acc)))])
                 [result (acc amt)
                         (and/c account?
                                (lambda (res)
                                  (>= (balance res)
                                      (- (balance acc) amt))))])]))
```

This is a refinement type checked at run time: `amt` is refined by `acc`'s balance, and the result by both.

### 3.4 Parametric and existential contracts

`parametric->/c` enforces parametricity dynamically by sealing values of a type variable so the function cannot inspect them; `#:∃` in `contract-out` makes a representation abstract. **(real, Guide §7.6)**

```racket
(provide
 (contract-out
  #:∃ queue
  [empty queue]
  [enq (-> integer? queue queue)]
  [next (-> queue integer?)]
  [deq (-> queue queue)]
  [empty? (-> queue boolean?)]))
```

A client that calls `car` on a queue now gets an error instead of seeing the list underneath.

### 3.5 Structures, data structures and laziness

`struct/c`, `listof`, `vectorof`, `hash/c`, `box/c` check data; for mutable data the contract must wrap (an *impersonator* or *chaperone*: a proxy that intercepts reads and writes, where a chaperone may only check and an impersonator may also replace values). `struct/dc` supports lazy dependent field contracts. Racket CS implements chaperones and impersonators in its own library layer (ICFP 2019, Fig. 3).

### 3.6 Contracts are values

A contract is a first-class value with a name (`contract-name`), combinators (`and/c`, `or/c`, `->*`, `case->`), and a generator API for random testing (`contract-random-generate`, `contract-exercise`; Reference "Random generation"). That makes contracts double as test-data generators ([verification](verification.md#2-contracts-as-run-time-evidence)).

---

## 4. Typed Racket

### 4.1 What it is

`#lang typed/racket` is a separate language implemented as a library: its `#%module-begin` expands the whole module, type-checks the fully expanded core forms, then optimizes (*Languages as Libraries*, PLDI 2011). Types are checked statically; typed and untyped modules interoperate through contracts (§6).

```racket
#lang typed/racket            ; (real, racket-lang.org front page)
(define-type SrN (U String Number))
(: tog ((Listof SrN) -> String))
(define (tog l)
  (apply string-append (filter string? l)))
```

### 4.2 Occurrence typing

A predicate's type carries *propositions*: what is learned if it returns true and if it returns false. Conditionals narrow variables accordingly; this is the design TypeScript's narrowing descends from. **(real, TR Guide §5.1–5.2)**

```racket
(: flexible-length (-> (U String (Listof Any)) Integer))
(define (flexible-length str-or-lst)
  (if (string? str-or-lst)
      (string-length str-or-lst)
      (length str-or-lst)))

> string?
- : (-> Any Boolean : String)
```

User predicates declare their propositions; without one, narrowing fails with a real error. **(real, TR Guide §5.2.1)**

```text
> (define (main lst)
    (cond
      [(listof-string? lst) (first lst)]
      [else "not a list of strings"]))
eval:5:0: Type Checker: Polymorphic function `first' could
not be applied to arguments:
...
Arguments: (Listof Any)
Expected result: String
```

The fix is `(: listof-string? (-> (Listof Any) Boolean : (Listof String)))`. One-sided propositions say only what success implies: `(: legal-id? (Any -> Boolean : #:+ Symbol))`. Occurrence typing works through `cond`, `when`, `match` (they expand to `if`), through immutable struct fields and through `let` aliases, but not for variables that are ever `set!` (TR Guide §5.3–5.6).

| Feature | Typed Racket | TypeScript |
| --- | --- | --- |
| Narrowing on built-in predicates | Yes (`string?`) | Yes (`typeof`) |
| User-defined guards | `(-> Any Boolean : T)`, also `#:+`/`#:-` one-sided | `x is T`; one-sided via `asserts`/inferred predicates |
| Narrowing through aliases and fields | `let`-aliasing, immutable struct fields, `car`/`cdr` paths | Aliased conditions (4.4), property access paths |
| Mutated variables | Not narrowed | Narrowed until assignment |
| Soundness at run time | Yes, through contracts at boundaries | No (erased) |

### 4.3 Unions, subtyping, recursive and polymorphic types

Types form a subtyping hierarchy (`Integer <: Real`); unions are untagged and flattened; `∩` is intersection; recursive types must be *contractive* (the recursion must be under a constructor such as `Pairof`). **(real, TR Guide §4.5)**

```racket
(define-type BinaryTree (U Number (Pair BinaryTree BinaryTree)))
```

Polymorphism uses `All`, with dotted variadic type variables for functions like `map` (`(All (a b ...) ...)`). Invariant constructors get *type generalization*: `(box 0)` has type `(Boxof Integer)`, not `(Boxof Zero)` (TR Guide §8.5).

### 4.4 Literal and singleton types

Booleans, symbols and keywords have singleton types by default; numbers, strings and quoted values have them when written as types. **(real, TR Reference §1.2 and type grammar)**

```racket
> #t
- : True
> '#:foo
- : '#:foo
> 0
- : Integer [more precisely: Zero]
;; type grammar: "v where v is a number, boolean or string, is the singleton type containing only that value"
;;               "(quote val) ... is the singleton type containing only that value"
```

There are no operations over literal types (no template literal types, no type-level arithmetic): singletons are members of unions and targets of narrowing.

### 4.5 Refinements and dependent function types (experimental)

Typed Racket's reference lists under "Experimental Features" a `Refine` type with propositions over a small symbolic language (type tests, `car`/`cdr`/`vector-length` paths, linear integer comparisons) and an integrated linear integer arithmetic solver enabled by `#lang typed/racket #:with-refinements`. Dependent function types name their arguments. **(real, TR Reference §15.1–15.2)**

```racket
> (: safe-ref1 (All (A) (-> ([v : (Vectorof A)]
                             [n : (v) (Refine [i : Natural]
                                              (< i (vector-length v)))])
                            A)))
> (define (safe-ref1 v n) (unsafe-vector-ref v n))
> (safe-ref1 (vector "not safe!") 1)
eval:10:0: Type Checker: Polymorphic function `safe-ref1'
could not be applied to arguments:
Argument y₀ (position 2):
  Expected: (Refine (z₀ : Nonnegative-Integer) (< z₀
(vector-length x₀)))
  Given:    (Refine (z₀ : One) (= 1 z₀))
```

A precondition form gives a clearer message: `unable to prove precondition: (<= 2 (vector-length a))`. With refinements on, `(if (< 5 4) (+ "Luke," "I am your father") "that's impossible!")` type-checks, because the solver proves the branch dead. This is the closest Racket comes to the dependent and refinement types in [design.md §6.1](../../design.md#61-refinements-and-dependent-types); it is labelled experimental and the proposition language is linear integer arithmetic only.

### 4.6 Classes with row polymorphism

Typed Racket types the class system, and a class type with `#:row-var` is row-polymorphic: a mixin can accept any class with at least certain members and pass the rest through (TR Reference "Typed Classes"). This is the only row polymorphism in the distribution.

### 4.7 What Typed Racket does not do

No mapped or conditional types, no type-level functions, no type classes, no generic interfaces ("Typed Racket currently does not support generic interfaces", TR Guide §8.4), no checking of compile-time code (§8.6), and some types cannot become contracts at all. **(real, TR Guide §8.3)**

```text
> (define-predicate p? (All (A) (Listof A)))
Type Checker: Error in macro expansion -- Type
(All (A) (Listof A)) could not be converted to a predicate:
cannot generate contract for non-function polymorphic type
```

---

## 5. Rhombus: static information

Rhombus annotations (`x :: Posn`) are checked at run time like contracts, and *also* produce static information that macros propagate, so `p.x` compiles to a direct field access; `use_static` turns any dynamic lookup into a compile-time error. **(real, Rhombus Guide §2.4)**

```rhombus
class Posn(x :: Int, y :: Int)
> Posn(1, "2")
Posn: value does not satisfy annotation
  value: "2"
  annotation: Int
use_static
> (1).x
x: no such field or method (based on static information)
```

Details in [rhombus](rhombus.md#6-static-information). It is "a new point on the spectrum of contracts to types" (Rhombus 1.0 FAQ).

---

## 6. Typed/untyped boundaries: Deep, Shallow, Optional

### 6.1 Three enforcement strategies

Typed Racket compiles each import from untyped code (`require/typed`) to a contract, and every export to untyped code likewise. Since 2022 a module chooses how strongly. **(real, TR Guide §6.3)**

| Language | Enforcement | What untyped misbehavior produces |
| --- | --- | --- |
| `typed/racket` (Deep) | Higher-order contracts on every boundary value | `increment: broke its own contract ... blaming: (interface for increment)` |
| `typed/racket/shallow` | Constant-time *shape checks* (does the value match the type's top constructor?) at boundaries and at uses inside typed code | `shape-check: value does not match expected type ... value: "this is broken" type: Integer` |
| `typed/racket/optional` | None | No error; behaves like untyped Racket |

Guidance in the Guide: Deep for tightly connected typed modules; "avoid them when untyped, higher-order values frequently cross boundaries into typed code. Expensive boundary types include `Vectorof`, `->`, and `Object`"; Shallow for small typed modules that talk to untyped code often; Optional when you do not want enforcement. `cast` is a contract too: `(cast 3 String)` fails with `broke its own contract ... promised: string?` (TR Reference §2.8).

### 6.2 The measured cost

*Is Sound Gradual Typing Dead?* (Takikawa et al., POPL 2016) measured every typed/untyped configuration of 12 Racket programs (2^n configurations for n modules). "Almost all partially typed configurations exhibit slowdowns of up to 105x" in `suffixtree`, and the conclusion was that "the cost of enforcing soundness is overwhelming" with the implementation technology of the time. Greenman's *Deep and Shallow Types for Gradual Languages* (PLDI 2022) reports that letting each module pick Deep or Shallow brings "the median worst-case overhead ... from several orders of magnitude down to 3x relative to untyped", and "40% of all configurations run fastest with a mix of deep and shallow types" where an exhaustive search was feasible. The numbers are from the papers' benchmark suite (GTP); they are not general guarantees.

### 6.3 What the boundary buys

Deep types let the compiler optimize typed code because "the program will not segfault due to an unchecked assumption" (TR Guide §6.3.1), and the blame message names the guilty module. *Languages as Libraries* reports Typed Racket's optimizer giving "a 33% speedup on the fft benchmark and a 123% speedup on pseudoknot" (PLDI 2011 §7; numbers from that paper's 2011 implementation).

---

## 7. Soundness and known holes

| Issue | Status |
| --- | --- |
| Racket itself | Safe: every primitive checks tags; unsafety only through `racket/unsafe/ops`, `ffi/unsafe` and `(#%declare #:unsafe)` |
| Typed Racket Deep | Sound "complete monitoring" at boundaries (PLDI 2022 §3); bugs in base-type environments are soundness holes, e.g. Racket 9.2 fixed `asin`/`acos` types that allowed "unsound results" when the result is complex ([9.2 notes](https://blog.racket-lang.org/2026/05/racket-v9-2.html)) |
| Typed Racket Shallow | Type soundness in the first-order sense only: "Shallow types are only enforced in their immediate, local context" (TR Guide §6.3.2) |
| Typed Racket Optional | Not sound; types do not enable optimization |
| `define-new-subtype` | A purely static distinction; `make-predicate` cannot tell the subtype from its base (TR Reference §15) |
| Compile-time code | Not type-checked (TR Guide §8.6) |
| Parallel threads | Expose the machine memory model; Chez fences guarantee no ill-formed objects are observed ([effects](effects.md#8-threads-and-parallelism)) |

---

## 8. Ownership and linearity in the types

None. Racket has no affine or linear types, no borrow checker and no uniqueness types; memory is managed by a tracing GC ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)). Resource discipline is dynamic: custodians, `dynamic-wind`, will executors ([effects](effects.md#7-custodians-hierarchical-resource-management)).

---

## Options this suggests

| Option | From | Cost |
| --- | --- | --- |
| Occurrence typing with propositions on predicate types, including user-declared and one-sided propositions | §4.2 | Mutated variables lose narrowing |
| Blame as the error model at every trust boundary (`extern`, FFI, deserialized values) | §3.2 | Wrappers cost allocation and indirection on higher-order values |
| A choice of boundary enforcement per module (Deep/Shallow/Optional) | §6 | Three semantics to explain; Shallow's guarantees are local |
| Dependent contracts as the run-time fallback for refinements the prover could not discharge | §3.3 | Checks may run on every call |
| Existential (`#:∃`) and parametric contracts for representation hiding across untrusted boundaries | §3.4 | Sealing costs and opaque errors |
| Contracts as values with generators, reused for property testing | §3.6 | Generators are partial |

## Sources

All fetched 2026-12-20.

- Racket Guide: [7 Contracts](https://docs.racket-lang.org/guide/contracts.html) and all subsections (boundaries, simple functions, general functions incl. `->i`, first examples, structures, exists, examples, building new contracts, gotchas), read in full; [5 Programmer-Defined Datatypes](https://docs.racket-lang.org/guide/define-struct.html); [8.4 Serialization](https://docs.racket-lang.org/guide/serialization.html); [19 Performance](https://docs.racket-lang.org/guide/performance.html).
- Racket Reference: [Pairs](https://docs.racket-lang.org/reference/pairs.html), [Mutable pairs](https://docs.racket-lang.org/reference/mpairs.html), [Strings](https://docs.racket-lang.org/reference/strings.html), [Vectors](https://docs.racket-lang.org/reference/vectors.html) (intros); [8 Contracts](https://docs.racket-lang.org/reference/contracts.html) (function contracts, data-structure contracts, parametric contracts, building combinators: skimmed); [1.1.5 Objects and Imperative Update](https://docs.racket-lang.org/reference/eval-model.html).
- Typed Racket Guide, all 9 pages read: [index](https://docs.racket-lang.org/ts-guide/index.html), quick, beginning, more, types, [occurrence typing](https://docs.racket-lang.org/ts-guide/occurrence-typing.html), [typed-untyped interaction](https://docs.racket-lang.org/ts-guide/typed-untyped-interaction.html), optimization, [caveats](https://docs.racket-lang.org/ts-guide/caveats.html).
- Typed Racket Reference: [type reference](https://docs.racket-lang.org/ts-reference/type-ref.html) (singletons, `∩`, recursive types), [special forms](https://docs.racket-lang.org/ts-reference/special-forms.html) (`cast`, `make-predicate`), [Typed Classes](https://docs.racket-lang.org/ts-reference/Typed_Classes.html) (row variables), [Experimental Features](https://docs.racket-lang.org/ts-reference/Experimental_Features.html) (read in full), behavior of types (skimmed).
- Findler and Felleisen, *Contracts for Higher-Order Functions*, ICFP 2002, [PDF](https://www2.ccs.neu.edu/racket/pubs/icfp2002-ff.pdf): abstract, §1–2 and the `wrap` definition read; λCON proofs skimmed.
- Takikawa et al., *Is Sound Gradual Typing Dead?*, POPL 2016, [PDF](https://www2.ccs.neu.edu/racket/pubs/popl16-tfgnvf.pdf): abstract, §2 definitions, §4 results tables (extracted), §5 read.
- Greenman, *Deep and Shallow Types for Gradual Languages*, PLDI 2022, [PDF](https://users.cs.utah.edu/~blg/publications/apples-to-apples/g-pldi-2022.pdf): abstract, contributions and §5 summary read.
- Tobin-Hochstadt et al., *Languages as Libraries*, PLDI 2011, [PDF](https://www2.ccs.neu.edu/racket/pubs/pldi11-thacff.pdf): §2, §6, §7 read.
- Rhombus Guide [§2.4 Annotations](https://docs.racket-lang.org/rhombus-guide/annotation.html); [Rhombus v1.0 announcement](https://blog.racket-lang.org/) (FAQ).
- [Racket v9.2 release notes](https://blog.racket-lang.org/2026/05/racket-v9-2.html).

Not read: Felleisen et al.'s follow-up *How to Evaluate the Performance of Gradual Type Systems* (JFP 2019) and the *Corpse Reviver* static contract verification work; the numbers above come only from the two papers named.
