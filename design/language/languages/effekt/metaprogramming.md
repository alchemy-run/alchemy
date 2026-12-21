# Effekt: metaprogramming

Effekt has almost no metaprogramming: no macros, no quotation or staging in the source language, no compile-time evaluation, no type-level computation, and no runtime reflection on the native backend. This page records the few mechanisms that do something metaprogramming-like, because two of them are unusual and relevant: **string interpolation is an effect** (a template becomes a stream of `write` and `splice[A]` operations, and the handler decides what the template means and which splices it accepts), and the compiler **derives** `show` and a structural `repr` for every data type, from which a library can build generic printers and encoders. Name-based implicit parameters deliver source positions and call identities. Extern templates splice target-language code. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Compiler `main` at `7a76a63`, release v0.89.0.

---

## Type-level computation

None. Type constructors are applied, never computed; there are no type families, match types, conditional or mapped types. Type aliases (`type T = …`) and effect aliases (`effect E = {…}`) are the only type-level definitions.

## Derived structural types

None. A record's fields cannot be enumerated at the type level, and no type is derived from another (`Partial<T>`, `Pick`, codata of a data type). The derived `repr` below is a value-level description, not a type.

## Compile-time execution

None. There is no `comptime`, no constant evaluation visible to users, and no build-time code generation from Effekt code. The optimizer evaluates and inlines aggressively inside the compiler (Core normalizer, monomorphization), but that is not a user facility.

## Macros, quoting, staging

None in the language. Staging exists inside the compiler's history: the ICFP 2020 paper "Compiling Effect Handlers in Capability-Passing Style" used a type-directed translation that "inserts staging annotations" to guarantee "no abstractions or applications related to effect handlers occur in the translated program". That was an implementation technique, never exposed.

## String interpolation as effects

A string template `pre"…${e}…"` desugars into a block of `write` and `splice` operations, handled by the function named by the prefix (`s` by default). **(real, stdlib `effekt.effekt`)**

```effekt
// The Effekt compiler translates the string interpolation
//
//     "foo ${42} bar ${43}"
//
// to the following stream of `write`s and `splice[Int]`s:
//
//     do write("foo "); do splice(42); do write(" bar "); do splice(43)
//
// The stream is wrapped into a handler function, which defaults to `stringbuffer::s`
//
//    s { ... }
//
// but can be specified by prefixing the string interpolation `custom"..."`.

effect write(s: String): Unit

effect splice[A](x: A): Unit
```

So a custom interpolator is an ordinary function taking a block that uses `write` and `splice[T]`, and **the splice type is checked**: a template whose handler only accepts `splice[Expr]` rejects an `Int` splice. A pretty-printer for lambda terms. **(real, `examples/pos/string_interpolation.effekt`)**

```effekt
type Expr {
  Var(id: String)
  Abs(param: String, body: Expr)
  App(fn: Expr, arg: Expr)
}

def pretty { prog: () => Unit / {write, splice[Expr]} }: String = {
  with stringBuffer
  with splicing[Expr] {
    case Var(id) =>
      do write(id)
    case App(Abs(param, body), arg) =>
      do write(pretty"(${Abs(param, body)}) ${arg}")
    case App(fn, arg) =>
      do write(pretty"${fn} ${arg}")
    case Abs(param, body) =>
      do write(s"\\ ${param} -> " ++ pretty"${body}")
  }
  prog()
}

def len { prog: () => Unit / write }: Int = {
  try {
    prog()
    0
  } with write { s =>
    s.length
  }
}

def main() = {
  …
  println(pretty"Fix point combinator: ${fixpoint}")
  println(show(len"hello, world"))
}
```

This is the mechanism a typed SQL or HTML template would use: `sql"SELECT * FROM t WHERE id = ${id}"` as a handler that turns `splice[Int]` into a bound parameter. What it cannot check is the literal text: `write` receives raw strings, so the template's grammar is the handler's run-time business. Namespaced interpolators work (`foo::bar"…"`, `examples/pos/qualified_string_splicers.effekt`). Since v0.60.0 the compiler warns on implicitly interpolated strings.

## Derivation: `show` and `repr`

The compiler writes a `repr` instance for every data, record and extern type, as source next to the declaration. **(real, compiler `DeriveRepr.scala`)**

```scala
/**
 * Derives an instance of `repr` for every data, record and extern type, written as source next to its declaration:
 *
 *   def default::Pair::repr[A, B](value: Pair[A, B]) { ?A::repr: A => Unit / repr } { ?B::repr: B => Unit / repr }: Unit / repr =
 *     value match {
 *       case Pair(fst, snd) => repr::constructor("Pair") { repr::field("fst") { repr(fst) }; repr::field("snd") { repr(snd) } }
 *     }
 *
 *   def default::Handle::repr(value: Handle): Unit / repr = repr::opaque("Handle")
 *
 * A field whose type mentions a box or an existential type parameter is represented as opaque.
 */
object DeriveRepr {
```

`repr` itself is an effect: a **streamed rose tree** of constructors, fields, tuples, lists, maps and leaves, so a consumer handles it to produce text, JSON, or anything else. **(real, stdlib `effekt.effekt`, abridged)**

```effekt
namespace repr {
  interface tree[L, K, R] {
    def leaf(value: L): R
    def node(kind: K) { children: => R }: R
  }
  type Leaf { Int(n: Int)  Double(d: Double)  Bool(b: Bool)  Byte(b: Byte)  Char(c: Char)  String(s: String)  Literal(text: String) }
  type Kind { Constructor(name: String)  Field(name: String)  Tuple()  List()  Opaque(name: String)  Assoc(name: String)  Entry() }
}

/// A `repr`esentation of a value: a `repr::tree`.
effect repr = repr::tree[repr::Leaf, repr::Kind, Unit]
```

The stdlib labels this section "Compile-time reflection". Its limits: field names and constructor names only, no types; boxes and existentials are opaque; instances are found by name through implicit parameters (`?A::repr`), placed in a `default::` scope (v0.87.0) so a user definition takes priority. Separately, the `Show` Core pass generates `show` for any type lacking one ("Effekt will generate a `show` function for types that do not have one", tour "Values"), and `default::println[A](value: A) { ?show: A => String }` uses it.

Compared with the six goals, this is derivation of a *value encoder* by the compiler, the shape needed for codecs and wire formats, but users cannot write their own derivers.

## Name-based implicits as compile-time information

Two implicit parameter names are filled by the compiler. **(real, tour "Name-based implicits")**

```effekt
def printSourcePos(?sourcePosition: SourcePosition): Unit =
  println(sourcePosition.show)

def here(?callId: Int): Int = callId
```

The tour then evaluates `here() == here()`; since each call site receives a distinct id, the expected result is `false` (the tour's REPL output was not run here).

The test library uses `?sourcePosition` on every assertion (`def assertTrue(condition: Bool, ?sourcePosition: SourcePosition)`), which is the poor-man's `__FILE__`/`__LINE__` without macros. `?callId` gives each call site an identity, a small piece of what stable call-site identities for deploy-time resources would need.

## Holes

`<>` is a typed hole that panics when reached; `<{ … }>` and natural-language holes `<" … ">` carry code and prose. The language server publishes each hole's expected type, inner type and scope bindings (`HoleInfo` in `Intelligence.scala`: "The body of the hole: a list of natural language and code"), exposed to editors through a custom LSP notification ([tooling](tooling.md#holes-for-editors-and-agents)). **(real, `examples/pos/issue1301.effekt`, abridged)**

```effekt
def g() = <{
  val x = 42 + <" here's a string ">
  println(x)
  <>
}>
```

## Extern templates (splicing target code)

`extern def` bodies are string templates in the target language with `${…}` splices of Effekt arguments, one per backend, with an optional Effekt `default`. **(real, tour "FFI")**

```effekt
extern def not(b: Bool) at {}: Bool =
  js "!${b}"
  llvm """
    %p = extractvalue %Pos ${b}, 0
    %q = xor i64 1, %p
    %adt_q = insertvalue %Pos zeroinitializer, i64 %q, 0
    ret %Pos %adt_q
  """
  default { primNot(b) }
```

This is unhygienic text splicing, the same idea as a quasi-quote with no checking of the quoted language; the extern's declared capture set is the only safety statement.

## Runtime type and code reflection

No runtime types. `genericShow` exists only where the host can inspect values. **(real, stdlib `effekt.effekt`)**

```effekt
/// Returns a textual representation of a value for debugging purposes.
/// The output is backend-specific, works only on JS and Chez backends.
extern def genericShow[R](value: R) at {}: String =
  js "$effekt.show(${value})"
  chez "(show_impl ${value})"
```

No code reflection: closures are opaque, there is no AST at run time, and nothing serializes code ([runtime](runtime.md#serialization-of-values-and-closures)).

## DSL support

DSLs are built from handlers and second-class blocks rather than syntax: `with` sugar flattens nested handlers, trailing blocks give control-structure syntax (`each(1, 11) { (n) {l} => … l.continue() }`), and interpolators give typed templates. The case studies show parsers, a pretty printer, automatic differentiation, probabilistic inference, a build system ("Build Systems à la Carte"), and "Naturalistic DSLs" that model linguistic effects. Choreographic programming is sketched on the website with locations as type parameters and communication as effects, with the caveat "the interface at the moment is not really safe".

## Scorecard against the six goals

| Goal | Effekt | Evidence |
| --- | --- | --- |
| Dependent types | Absent; only capture sets that mention block parameters | [type-system §8](type-system.md#8-dependent-and-refinement-types) |
| Mapped types | Absent | — |
| Runtime type reflection | Absent; `genericShow` on JS/Chez only | stdlib |
| Runtime code reflection | Absent | — |
| Literal types | Absent | — |
| Derived structural types | Absent; compiler-derived `repr` gives a structural *value* description | `DeriveRepr.scala` |

## Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Templates as effects: interpolation desugars to `write`/`splice[A]` and a user handler interprets it | Literal text is not checked; a typed grammar needs more |
| A compiler-derived, effect-streamed structural description of every data type (`repr`) as the base for codecs | Names only, no types; not extensible by users |
| `?sourcePosition` / `?callId` as implicit parameters | Names are magic; only two exist |

## Sources

All read 2026-12-20.

- Compiler at `7a76a63`: `effekt/shared/src/main/scala/effekt/DeriveRepr.scala`, `core/Show.scala` (head), `Intelligence.scala` (`HoleInfo`); stdlib `effekt.effekt` (splices, source positions, `repr`, `genericShow`, `default::show`); tests `examples/pos/string_interpolation.effekt`, `qualified_string_splicers.effekt`, `issue1301.effekt` (holes). <https://github.com/effekt-lang/effekt>
- Tour "Values", "FFI", "Name-based implicits", "Loops": <https://effekt-lang.org/tour>.
- Website case studies index and `_examples/choreo.md`: <https://effekt-lang.org/docs/casestudies>.
- Release notes v0.60, v0.68, v0.87: <https://github.com/effekt-lang/effekt/releases>.
- Schuster, Brachthäuser, Ostermann, *Compiling Effect Handlers in Capability-Passing Style*, ICFP 2020: abstract only.
