# Koka: metaprogramming

Koka has almost no metaprogramming, by design: no macros, no quotation, no compile-time evaluation, no type-level functions and no reflection. Its "minimal but general" principle replaces those features with ordinary functions: trailing lambdas and the `with` statement make control structures (`while`, `finally`, handlers) library code, effect handlers make embedded languages (parsers, iterators, probabilistic programs), and implicit parameters do the job type classes do elsewhere. What the compiler derives for you is small and fixed (accessors, copy functions, constructor tests); richer derivations (`show`, `==`, `cmp`, `map`) are **editor code actions** that write source text. Back to [overview](overview.md).

Repository read at `d370c01` (2026-12-19, 3.3.0-dev); latest release v3.2.9. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## 1. Type-level computation

There is none by intent: no type functions, no type families, no conditional types. Types are first-order applications of type constructors, rows and quantifiers ([type-system](type-system.md#10-dependent-and-refinement-types)).

There is one accidental Turing-complete mechanism: implicit-parameter resolution, which searches for functions whose types match. The test suite encodes a three-state busy beaver in it, with type constructors as tape symbols and overloaded functions as transitions. **(real, `test/overload/busy-beaver.kk`, abridged)**

```koka
type sym0
type sym1
type cons<a,b>    // tape with head `a` and tail `b`
type inf          // all states also match on `inf` and produce `cons<sym0,inf>` to simulate infinite tape
type state-a
type state-b
type state-c

abstract type config<s,a,c>
  Start

// stateA: if head==0 then write 1, shift the tape right, and continue in state B
fun a/b/trans( st : config<state-a,cons<x,l>,cons<sym0,r>>,
               ?trans : (config<state-b,l,cons<x,cons<sym1,r>>>) -> () ) : ()
  ()
```

Leijen and Whiting state the consequence: "general type checking undecidable where we can encode a Turing machine on the type level", and Koka caps the search ("the size of the types of implicit parameters must decrease within 4 recursive elaborations"). Nobody uses this as a programming technique; it is a limit.

## 2. Derived structural types

The compiler derives a fixed set of functions for every data type, from `src/Kind/Infer.hs`: field accessors ("Automatically generated. Retrieves the `x` constructor field"), constructor testers (`is-cons`, `is-nil`, "Tests for the `Cons` constructor"), and a copy function whose parameters are optional, which is record update. **(real, expected `--showfcore` output `test/parc/parc22.kk.out`, abridged)**

```koka
div type hello
  World(i : int)
```

```koka
// Automatically generated@ Retrieves the `i` constructor field of the `:hello` type@
pub fun hello/i : (^ hello : parc/parc22/hello) -> int
pub fun hello/@copy : (@this : parc/parc22/hello, i : ? int) -> parc/parc22/hello
```

No new *types* are ever derived: there is no `Partial<T>`, no "record without a field", no codec type, no projection. Types cannot be computed from other types.

### Derivation as an editor action

The language server offers code actions that *generate source code* for a selected type: "Generate show function", "Generate (==) function", "Generate cmp (comparison) function", "Generate order2 (fip comparison) function", "Generate a map function", "Generate an overloaded function" (`src/Main/langserver/LanguageServer/Handler/CodeAction.hs`). The generated text carries a comment like "// Automatically generated. // Shows a string representation of the `T` type (ignores function fields)." Because overloading is by name, the generated `T/show` is immediately picked up by implicit parameters (`?show`) at every call site. This is derivation without a deriving mechanism: the output is ordinary, editable code, and it goes stale when the type changes.

## 3. Compile-time execution

None. No `comptime`, no `const fn`, no evaluation of user code by the compiler. The only compile-time computation the user influences is the optimiser: `inline`/`noinline` modifiers, specialisation of higher-order functions ([runtime](runtime.md#specialisation-turns-higher-order-code-into-loops)), and the removal of `assert` in optimised builds. Build configuration is chosen with `--buildcfg` definitions and conditional imports. **(real, stdlib `std/async/async.kk`)**

```koka
import async/api/evloop
  [host=libc|jsnode]    async/api/uv/evloop
  [host=jsweb|wasmweb]  async/api/web/evloop
```

Top-level definitions named `test…` and `example…` can be run from the editor; definitions named `wrong/…` may contain type errors, reported as warnings (v3.2.3), which lets documentation carry counterexamples.

## 4. Macros, quoting and staging

None. There is no macro system, no quotation of code, and no staging. The surface syntax is fixed by a Bison grammar that "functions as _the_ specification" (spec). What covers the usual macro use cases:

| Usual macro use | Koka mechanism |
| --- | --- |
| New control structures | Functions taking blocks: `while { c } { body }`, `repeat(n) { … }`, `for(1,10) fn(i) …` |
| Resource scopes, `defer` | `with finally { … }` |
| Monadic `do` notation | Direct style plus effect handlers; no monads in user code |
| Deriving instances | LSP code actions ([§2](#derivation-as-an-editor-action)) |
| Source locations in diagnostics | Phantom implicits `?kk-file`, `?kk-line` |
| Conditional compilation | Conditional imports, `--buildcfg` |
| FFI glue | `extern` declarations with per-backend inline templates (`#1`, `##1`) |

**(real, book "Minimal but General" and "With Finally")**

```koka
fun hello-ten()
  var i := 0
  while { i < 10 }          // `while` is a library function: while( fn(){ i < 10 }, fn(){ ... } )
    println("hello")
    i := i + 1

fun test-finally()
  with finally{ println("exiting..") }
  println("entering..")
  throw("oops") + 42
```

## 5. DSL support

Embedded DSLs are built from handlers. A parser is an effect with one operation plus a non-determinism effect; the grammar is direct-style code. **(real, `samples/handlers/scoped.kk`, abridged)**

```koka
effect nondet
  ctl flip() : bool
  ctl fail() : a

effect fun symbol(s : string) : string

fun parse(input : string, action : () -> <nondet,symbol|e> a) : <nondet|e> a
  var cs := input
  handle action
    return(x)
      if cs.is-empty then x else fail()
    fun symbol(s)
      match cs.starts-with(s)
        Nothing    -> fail()
        Just(rest) -> { cs := rest.string; s }

fun expr() : <div,nondet,symbol> int
  choice {
    val i :int = term()
    symbol("+")
    val j = term()
    i+j
  }
  { term() }
```

The same pattern gives generators (`yield`), backtracking search, async/await, probabilistic programming (the `test/bayes` suite), and state. The stdlib's `std/text/parse` is a parser library in this style: `pub alias parser<e,a> = () -> <parse|e> a`, with `final ctl fail` and a `ctl pick() : bool` handled by depth-first backtracking. Dot syntax (`x.f(y)`), trailing lambdas, `with`, operators with user fixity (`infixl 70 (*)`), and underscore eta-expansion (`[1].map(1 + _)`) give DSLs a light surface without syntax extension. There is no typed HTML/JSX, no SQL DSL, and no string interpolation.

## 6. Overloading as a metaprogramming substitute

Because a fully qualified program "has an _untyped dynamic semantics_" (`samples/learn/qualifiers.kk`), name resolution is the only type-directed code selection. Implicit parameters chain resolutions: `eq(([1],"a"),([1],"a"))` elaborates to `tuple/eq(_,_,?a/eq=list/eq(_,_,int/eq),?b/eq=default/compare/eq(_,_,string/compare))` (`samples/learn/implicits.kk`). This is the closest Koka gets to "compute code from types", and it is resolved entirely at compile time. Details are on [type-system](type-system.md#implicit-parameters).

## 7. Runtime type and code reflection

None. Types are erased after compilation; Core is not available at run time; closures are opaque C structs or JS functions. The only run-time names are handler tags (strings such as `"exn/core/std"` in `htag`, used to look up evidence for open rows) and `?kk-file-line` strings. `unsafe-ptr-eq` exposes object identity and is documented as unsafe. The compiler can print Core (`--showcore`, `--showfcore`), C (`--showc`), JS (`--showjs`) and HTML documentation (`--html`), but that is tooling, not reflection.

## 8. Scorecard

Against the goals in the brief: "the best of dependent types, mapped types, runtime type and code reflection, literal types and derived structural types".

| Goal | Koka | Why |
| --- | --- | --- |
| Dependent types | None | No value-indexed types, no type-level functions; phantom indices and rank-2 quantification only |
| Mapped types | None | No type computed from another type's fields; record update is a generated copy function |
| Runtime type reflection | None | Types erased; only handler tag strings survive |
| Runtime code reflection | None | Core and source unavailable at run time; no quotation |
| Literal types | None | Literals have their base types; enums are nominal constructors |
| Derived structural types | Weak | Accessors, testers and copy functions are derived; `show`/`==`/`cmp`/`map` are generated as source by the editor, not by the compiler; no derived types |

## 9. Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Control structures as ordinary functions (`{}` suspends, `with` captures the rest of the block) | No new syntax, but every block is a closure the optimiser must remove |
| Effect handlers as the DSL mechanism (parsers, generators, search) | DSL performance depends on how well handlers compile |
| Derivation as an LSP code action that writes reviewable source | Generated code drifts from the type; no guarantee it stays in sync |
| Phantom implicits for compiler-supplied context (source location, side conditions) | A special case in resolution |

## 10. Ideas to leave (options)

| Koka choice | Trade-off |
| --- | --- |
| No compile-time evaluation, macros or quotes | Anything generated (codecs, IAM policies, typed DOM) must be written by hand or by an external tool |
| No reflection | No generic serialisation, no closure shipping, no runtime inspection of programs |
| Type-level computation only by accident (implicit search) | Undecidability without the expressiveness |

## 11. Questions it raises

1. **[§6.4 Derivation](../../design.md#64-derivation).** Koka's LSP code actions are the cheapest possible derivation story. Should a derivation be compiler output (always in sync, invisible) or editor output (visible, editable, can drift), and can a content-addressed store keep generated code in sync by hashing the type it was derived from?
2. **[§8.3 Reflection](../../design.md#83-reflection).** Koka shows a language can be productive with zero reflection by leaning on handlers. Which of the new language's goals (IAM from effect rows, closure shipping, typed DOM) genuinely require runtime reflection rather than compile-time elaboration?
3. **[Open question 15](../../design.md#open-question-15-native-constructs-or-libraries).** Koka puts every control structure in libraries via `with` and blocks. Does that make built-in `resource`/`aggregate` syntax unnecessary, or do those need compile-time elaboration that `with` cannot express?

## Sources

All read 2026-12-20.

- Koka repository `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2`: <https://github.com/koka-lang/koka>
  - Book sources `doc/spec/why.kk.md`, `tour.kk.md`, `spec.kk.md`
  - `src/Kind/Infer.hs` (generated accessors and testers), `src/Main/langserver/LanguageServer/Handler/CodeAction.hs` (code actions), `src/Compile/Options.hs` (`--show*`, `--html`, `--buildcfg`)
  - `samples/learn/qualifiers.kk`, `implicits.kk`; `samples/handlers/scoped.kk`, `parser.kk`; `lib/std/async/async.kk`; `lib/std/core/hnd.kk` (`htag`), `unsafe.kk`, `debug.kk`
  - `test/overload/busy-beaver.kk`, `test/parc/parc22.kk.out`
  - `support/vscode/koka.language-koka/whatsnew.md`
- Leijen, Whiting, *Syntactic Implicit Parameters with Static Overloading*, MSR-TR-2025-56 v5: <https://www.microsoft.com/en-us/research/wp-content/uploads/2025/11/implicits-tr-v5.pdf>
