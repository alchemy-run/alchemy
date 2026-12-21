# Hylo: syntax

Describes the surface syntax accepted by the current compiler `hylo-new` at `main` commit `4bce8fa` (2026-12-20, after release v0.0.11), plus forms that only the retired compiler `hylo-lang/hylo` (commit `2b7acb1`, 2026-12-15) or the documents accept.
Checked against `hylo-new`'s hand-written parser, whose doc comments carry its EBNF ([Lexer.swift](https://github.com/hylo-lang/hylo-new/blob/main/Sources/FrontEnd/Parser/Lexer.swift), [Token.swift](https://github.com/hylo-lang/hylo-new/blob/main/Sources/FrontEnd/Parser/Token.swift), [Parser.swift](https://github.com/hylo-lang/hylo-new/blob/main/Sources/FrontEnd/Parser/Parser.swift), [PrecedenceGroup](https://github.com/hylo-lang/hylo-new/tree/main/Sources/FrontEnd)), its test suite, the [specification](https://hylo-lang.org/docs/reference/specification/) (last changed 2024-07-19, self-described "quite outdated") and the [language tour](https://hylo-lang.org/docs/user/language-tour/) (site commit `6bc7ffc`, 2026-12-10).

Every block carries a label. Status: **Implemented** (accepted by `hylo-new`; "to typing" means its tests stop at type checking), **Implemented (old)** (only in the old compiler), **Specified** (tour, spec or papers; no compiler), **Planned**. Provenance: **(real)** copied or lightly abridged from the named source, **(sketch)** composed for this page from documented forms, never compiled. Nothing was compiled or run. Where the three sources disagree, this page gives `hylo-new`'s form first and the others in [§19](#19-syntax-that-changed-recently-or-is-unstable).

## 1. Lexical structure

### Comments

**(sketch; Implemented, `hylo-new` Lexer.swift)**

```hylo
// line comment, to end of line
/* block comment /* blocks nest */ still in the comment */
/// Doc comment: a convention only; the lexer treats it as `//`.
/// - Requires: `n >= 0`.        (contract fields are prose, read by no tool)
/// - Complexity: O(n).
```

An unterminated block comment is a lexical error (`negative/unmatched-comment-delimiter.hylo`).

### Identifiers and naming

**(sketch; Implemented, `positive/keyword-identifiers.hylo`)**

```hylo
let snake_case_value = 1          // values, functions, labels: snake_case by convention
struct UpperCamelType {}          // types and traits: UpperCamelCase
let _scratch = 0                  // head: a letter or `_`; tail: letters, digits, `_`
fun `sink`() sink -> Void {}      // backquotes turn a keyword into an identifier
let x = s.sink()                  // after `.`, keywords are accepted as member names
```

`hylo-new` accepts any Unicode letter as an identifier head (`Character.isLetter`); the spec restricts heads to Unicode categories Lu, Ll, Lt, Lm, Lo, Nl.

### Layout and whitespace

Hylo is not indentation-sensitive, but whitespace is part of the grammar. **(sketch; Implemented, rules read from Parser.swift and negative tests)**

```hylo
let a = 1 ; let b = 2      // statements are separated by a newline or `;`
// return return           // error: consecutive statements on the same line must be separated by ';'

let c = a + b              // an infix operator needs whitespace on BOTH sides...
let d = -a                 // ...a prefix operator needs NONE before its operand
&x = 1                     // `=` of an assignment needs whitespace on both sides
modify(&x)                 // `&` is attached to its operand
f(x)   v[i]   A<Int>       // `(`, `[`, `<` of a call / subscript / type application follow with no space
return x                   // the returned value must be on the same line as `return`
yield &x                   // no newline between `yield` and its operand
@inline(always)            // no space between `@` and the annotation name, nor before `(`
```

### Keywords

**(real, `hylo-new` [Token.swift](https://github.com/hylo-lang/hylo-new/blob/main/Sources/FrontEnd/Parser/Token.swift) and Lexer.swift; Implemented)**

```text
reserved (hylo-new):
  auto break case continue else enum extension false fun given if import infix init
  inout let match module postfix prefix public return set sink static struct subscript
  trait true type var where while yield

contextual (hylo-new; ordinary identifiers elsewhere):
  is          conformance bound and given declaration:  T is P,  given A is P
  refines     trait refinement:                          trait Q refines P
  memberwise  memberwise initializer:                    memberwise init
  lazy        lazily evaluated parameter:                other: lazy Bool
  indirect    member modifier inside a type body (parsed; no test)
  as as! as*  lexed as one conversion token
  Self, Builtin, Never, Void   ordinary names with special meaning
```

**(real, [specification §Identifiers](https://hylo-lang.org/docs/reference/specification/); Specified)** The spec reserves a different set:

```text
Any Self Never as as! any async await break catch conformance continue deinit do else extension
false for fun if import in indirect infix init inout let match namespace nil operator postfix
prefix property public return set sink some static subscript trait true try type typealias var
where while yield yielded
contextual: mutating size any in
```

The old compiler additionally reserved `internal`, `private`, `remote`, `spawn` (Implemented (old), its `Lexer.swift`).

### Pound keywords

`hylo-new` lexes `#name` as a "pound literal" token, but its parser has no rule that uses it. `#if os(macOS) ... #elseif ... #else ... #endif` worked in the old compiler ([§14](#14-metaprogramming-syntax)).

## 2. Literals

### Numbers

**(sketch; Implemented, Lexer.swift grammar and `integer-literal.hylo`, `float-literal.hylo`)**

```hylo
let a = 42              // decimal; default type Int (64-bit)
let b = 1_000_000       // `_` anywhere except the first digit
let c = 0xff_ff         // hexadecimal
let d = 0o755           // octal
let e = 0b1010          // binary
let f = -7              // a leading `-` followed by a digit is part of the literal
let g = 3.14            // float; default type Float64 (the parser joins `3` `.` `14`)
let h = 1e10            // exponent form is a float
let i = 2.5e-3
let j = 10 as Int16     // no suffixes: the type comes from `as`...
let k: UInt8 = 255      // ...or from an annotation
```

```text
integer-literal ::= '-'? ('0x' hex-digits | '0o' oct-digits | '0b' bin-digits | dec-digits)
floating-point-literal ::= '-'? dec ('e' | 'E') ('+' | '-')? dec-digits      (fractions: parser)
```

Non-decimal literals cannot have an exponent. There are no hexadecimal floats, big-integer, decimal or rational literals.

### Booleans, unit, never

**(sketch; Implemented)**

```hylo
let t = true
let f = false
let u = ()              // the empty tuple; its type is `Void`, also written `{}`
fun stop() -> Never { Builtin.trap() }
```

`nil` is a primary expression in the spec only (Specified); `Optional` uses `.none`.

### Strings and characters

`hylo-new` lexes `"..."` (backslash escapes) and parses it as a string-literal expression, but has no `String` type, so no program using one type-checks. Everything below is **Specified (tour / spec)**; single-line strings were **Implemented (old)**.

```hylo
let s = "Hello, World!"                 // simple string, one line
let t = """
  C'est un trou de verdure
  où chante une rivière
  """                                   // multiline; the closing line's indentation is stripped
print("Hello, ${name}!")                // interpolation: tour only, no grammar in the spec
let c = 'a'                             // Unicode scalar literal: spec only
let n = '\n'                            // escapes: \0 \t \n \r \' \" \u<hex>
```

### Tuples

**(sketch; Implemented, `chained-tuples.hylo`, `remote-binding.hylo`)**

```hylo
let p = (1, 2.0)              // tuple value: parentheses
let q = ((42, 1.0), 2.3, 3)   // nested
let r = (5,)                  // a one-element tuple needs the trailing comma
let x = q.0.1                 // members by position, chained
type Pair = {Int, Float64}    // tuple TYPE: braces
```

Labelled tuples (`(b: 42)`, type `{x: Int, y: Int}`) were **Implemented (old)**; `hylo-new`'s tuple-literal and tuple-type rules take unlabelled element lists.

### Buffers, arrays, maps, ranges

```hylo
// (sketch; Implemented, buffer-literal.hylo, conversion.hylo)
let xs = (1, 2, 3) as Int32[3]        // hylo-new: a tuple converted to a fixed-size buffer
var ys: Int[3] = (42, -23, 1337) as Int[3]

// (real, tour / spec; Implemented (old), Specified in hylo-new)
let triangle = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)]   // buffer literal, type {Float64, Float64}[3]
let d: Float64[] = [1, 2]                             // element type from context
let m = [1: "a", 2: "b"]                              // map literal: Map<Int, String> (spec only)
let empty: Map<Float64, String> = [:]                 // empty map (spec only)
let half = numbers[2 ..< 4]                           // half-open range; slice of a collection
for let i in 1... { }                                 // closed and open-ended ranges: `...`
```

In `hylo-new`, `[` at the start of an expression begins an arrow (function) type, not a literal, and the lexer has no `..<` token (`.` and `...` are punctuation), so range expressions do not parse (reading of Lexer.swift; unverified by a test). There are no set, regex, byte-string, duration or symbol literals.

### Wildcard

**(sketch; Implemented, `partial-type-substitution.hylo`, `enum-inference.hylo`)**

```hylo
let a2 = A<_>.two(())          // `_` as an expression: "infer this"
check<Void>(f<A, _>(()))       // partial explicit type arguments
let f4 = fun[](a: sink _) { a } // inferred parameter type with a fixed convention
```

## 3. Bindings and declarations

**(sketch; Implemented, `stored-binding.hylo`, `remote-binding.hylo`, tour: bindings)**

```hylo
let gravity = 9.81          // immutable; if the initializer is a place, a projection, not a copy
var length = 1              // mutable; sinks (consumes) its initializer
&length = 2                 // assignment marks the target with `&`
inout x = &point.0          // mutable projection of a part; point is inaccessible while x lives
sink let owned = make()     // immutable, but owns its value (can be moved out)
set out = storage           // a binding to uninitialized storage that must be initialized
var w: Float64              // declared, initialized later
&w = 2.3
let ((px, _), r) = circle   // destructuring with a tuple pattern; `_` discards
sink let ((a, _), b) = p    // destructuring that takes ownership of the parts
let s: Int32 = 1            // annotation
_ = compute()               // discard statement: required for an unused non-Void value
```

| Form | Meaning | Status |
| --- | --- | --- |
| `let` | immutable access; lifetime ends after last use | Implemented |
| `var` | mutable, owns its value | Implemented |
| `inout` | mutable projection of another binding or part | Implemented |
| `sink let` | immutable, owning | Implemented |
| `set` | initializes uninitialized storage | Implemented (binding introducer) |
| global `let s = (123, S())` | lazily initialized at first use, never deinitialized; globals must be `let` | Implemented (`global-binding.hylo`) |
| `static let bar = ()` | a global in a type's namespace; not allowed in generic types or extensions | Implemented (diagnostics in `illegal-stored-properties.hylo`) |
| `let x? = opt else { return }` | conditional binding statement | Implemented (old) |
| `var x = 0` reused in an inner scope | shadowing | unverified |

The spec's reading: "Each form can be understood as though the binding were a parameter to a continuation formed by the code through the binding's last use" (P2676R0).

## 4. Functions

### Declarations and parameters

**(sketch; Implemented, tour: functions and methods, `argument-labels.hylo`, `Bool.hylo`)**

```hylo
fun norm(v: Vector2) -> Float64 { (v.0 * v.0 + v.1 * v.1).square_root() }  // single expression: implicit return
fun scale(v: Vector2, by factor: Vector2) -> Vector2 { ... }   // `by` is the label, `factor` the name
fun one(_ x: A) {}                       // `_`: unlabelled argument
fun round(n: Float64, _ digits: Int = 3) -> Float64 { ... } // default, evaluated at each call site
fun log() {}                             // return type omitted: Void
fun infix&& (other: lazy Bool) -> Bool { ... }   // `lazy`: argument evaluated only if used
public fun main() -> Int32 { 0 }         // entry point: public, no parameters, Void or Int32
fun f() {
  if c { return 1 }                      // multi-statement bodies need `return` on every path
  return 2
}
```

A function's full name includes its labels: `scale(_:by:)`, `round(_:digits:)`. A call names them: `scale(extent, by: half)`.

### Parameter conventions

**(real, tour; Implemented)**

```hylo
fun offset_let(v: let Vector2, by delta: let Vector2) -> Vector2 { ... }   // let: default, read-only
fun offset_inout(target: inout Vector2, by delta: Vector2) { ... }         // inout: exclusive mutation
fun offset_sink(base: sink Vector2, by delta: Vector2) -> Vector2 { ... }  // sink: takes ownership
fun init_vector(target: set Vector2, _ x: sink Float64, _ y: sink Float64) { &target = (x, y) }  // set

offset_inout(&v, by: (1, 1))     // inout and set arguments are marked `&`
let w = offset_sink(v, by: d)    // v is consumed
```

`auto` marks a parameter of a bundle whose convention follows the variant in use ([§17](#bundles-one-name-several-conventions)). The tour's older spelling is `yielded`.

### Receivers, static members, initializers

**(sketch; Implemented, tour: methods, `static-function.hylo`, `new-expression.hylo`, `illegal-sink-let.hylo`)**

```hylo
struct Vector2 {
  public var x: Float64
  public var y: Float64
  public memberwise init                                  // init(x:y:) synthesized
  public init(angle: Float64) { &self.x = ... ; &self.y = ... }   // `self` is a `set` receiver
  public fun length() -> Float64 { ... }                  // receiver `let` by default
  public fun offset_inout(by d: Vector2) inout { &x += d.x }      // receiver convention after `)`
  public fun into_x() sink -> Float64 { self.x }          // consumes the receiver
  public fun deinit() sink {}                             // explicit deinitializer
  public static fun zero() -> Vector2 { Vector2(x: 0.0, y: 0.0) }
}

let v = Vector2(x: 1.0, y: 2.0)   // initializer call
let z = Vector2.zero()            // static call
let y: Vector2 = .zero()          // implicit qualification from the expected type
let s = S.new(())                 // `.new` names the initializer explicitly
&w.offset_inout(by: v)            // inout receiver is marked with `&`
let f = Vector2.offset_let(self: v1, by: unit_x)   // method through its type: explicit self (tour)
```

### Generic and context parameters

**(sketch; Implemented, `adjunct-conformance.hylo`, `equality.hylo`, `higher-kinded.hylo`, `local-given.hylo`)**

```hylo
fun g<T is P>(_ x: T) { x.f() }                          // context bound
fun h<T is P & Q<Int>, U>(x: T, y: U) {}                 // several bounds; generic trait
fun f<T where T is P>() {}                               // where clause
fun e<T, U where T == U, T.X == U.X>() {}                // type equalities
fun d<where B is P>() {}                                 // constraint with no type parameter
fun log<where let logger: Logger>(item: Int) {}          // a named given (implicit) parameter
fun k<T :: * -> *, U>(x: T<U>) -> T<A<U>> { ... }        // higher-kinded parameter
f<S1>()        g<S1, _>()        B<A>.f()                // explicit / partial type arguments
```

```text
context-clause ::= '<' generic-parameters where-clause? '>'
generic-parameter ::= identifier kind-ascription? ('is' bound ('&' bound)*)?
kind-expression ::= '*' | '(' kind-expression ')' | kind-expression ('->' kind-expression)*
```

Integer value parameters `<value n: Int>` (old) / `@value n: Int` (spec) are Implemented (old). Variadic type parameters `T...` are Specified.

### Lambdas and captures

**(sketch; Implemented to typing in `hylo-new` (no code generation), `lambda-inference.hylo`, `invalid-captures.hylo`; real tour examples Specified)**

```hylo
let f0 = fun[](a: Void) { a }                  // `[]`: no captures; signature written out
let f1 = fun(n) { n + offset }                 // no list: captures inferred (`let` capture of offset)
let f2: [](sink Void) -> Void = fun[](a) { a } // parameter convention from the expected type
var counter = fun[var i = 0]() inout -> Int {  // explicit `sink` capture; mutating closure
  defer { &i += 1 }                            // `defer`: tour only
  return i.copy()
}
print(&counter())                              // calling a mutating closure is marked `&`
let f3 = fun[inout b = &a, ...]() { b.m() }    // `...` after explicit captures: also infer the rest
fun global[...]() {}                           // named functions may have capture lists too
let r = round(_:digits:)                       // a function value by its full name
```

```text
lambda ::= 'fun' capture-list? parameter-list access-effect? ('->' expression)? callable-body
capture-list ::= '[' binding-declaration (',' binding-declaration)* (',' '...'?)? ']'
```

There is no partial application, no pipeline operator, and no operator sections; `Int.infix+=` names an operator as a function value (tour).

## 5. Types

**(sketch; Implemented unless marked, `typealiases.hylo`, `lambda-inference.hylo`, `higher-kinded.hylo`, `illegal-remote-type.hylo`)**

```hylo
let a: Int = 1                       // annotation after `:`
// built-ins: Int Int8 Int16 Int32 Int64 UInt UInt8 UInt16 UInt32 UInt64 Float32 Float64 Bool Void Never
// machine types: Builtin.i1 Builtin.i8 ... Builtin.i64 Builtin.word Builtin.float32 Builtin.float64 Builtin.ptr
type Point = {Float64, Float64}      // tuple type; {} is Void
type Grid = Float64[3][3]            // fixed-size buffer T[n] (tour also writes Buffer<T, n>)
type Op = [](let Int, let Int) -> Int          // arrow type: [environment](params) effect -> result
type Stateful<E> = [E]() inout -> Int         // environment type E in the brackets; `inout` receiver
type Pair<T> = {T, T}                // generic alias
Optional<Int>   Pointer<UInt8>   Metatype<T>   // library generics
Self                                 // the conforming / enclosing type
fun take(x: sink Int) {}             // a "remote type": access effect + type, in parameter position
// let bad: sink let Int             // error: type expression may have at most one access effect
```

| Type form | Syntax | Status |
| --- | --- | --- |
| Struct, enum, alias names, generic application | `A`, `A<Int>`, `A.B.C` | Implemented |
| Tuple | `{Int, Bool}` | Implemented; labelled `{x: Int}` Implemented (old) |
| Buffer | `T[n]` | Implemented (typing, conversions; element subscripting limited) |
| Arrow | `[E](let A) inout -> B`, `[]` empty environment | Implemented (types); `thin` environment Specified |
| Remote (access-qualified) | `let T`, `inout T`, `sink T`, `set T`, `auto T` | Implemented |
| Kinds | `T :: *`, `T :: * -> *` | Implemented |
| Union | `A | B`, `Union<A, B>` | Implemented (old) |
| Existential | `any P`, `any P & Q where ...`, `Any` | Implemented (old) |
| Opaque | `some P`, `some _` | Specified |
| Indirect | `indirect T` | Specified |
| Stored projection | `[let T]`, `[inout T]`, `remote let T` | Implemented (old) (local bindings only) |
| Async | `async T` | Specified (spec only) |
| Conformance lens | `T::P` | Specified (spec only) |
| Literal, refinement, dependent types | none | none |
| Newtypes | none; wrap in a `struct` | none |

Function types record each parameter's convention and the receiver effect: `[Void](let T) let -> Void` is how `hylo-new` prints a plain function's type.

## 6. Data type declarations

### Structs

**(sketch; Implemented, `adjunct-conformance.hylo`, `synthesized-copyable-struct.hylo`, `illegal-sink-let.hylo`, `typealiases.hylo`)**

```hylo
public struct Matrix3 is Deinitializable & Copyable & Movable {   // conformances after `is`, joined by `&`
  public var components: Float64[3][3]   // `var`: mutable through a mutable binding
  let id: Int                            // `let`: immutable after initialization (transitively)
  public memberwise init                 // synthesized init(components:id:)
  struct Row {}                          // nested type (only in the primary declaration)
  public static let zero = 0             // static stored property (non-generic types only)
}
struct S2<T> is P & Q<T> {               // generic struct; conformance to a generic trait
  public fun f() {}
  public fun g(x: T) {}
}
```

Declaring a conformance to `Movable`, `Copyable` or `Deinitializable` with no body asks the compiler to synthesize it (Implemented, v0.0.10); `Equatable` synthesis was Implemented (old). There are no classes, no inheritance, no objects with identity.

### Enums

**(real, `hylo-new` StandardLibrary `Optional.hylo`, `enum-constructor.hylo`; Implemented)**

```hylo
public enum Optional<T> {
  case some(wrapped: T)         // payload parameters are labelled and implicitly `sink`
  case none
}

enum E is Deinitializable {
  case a
  case b(x: Int)
  case c(x: Bool)
}
let e: E = .a                   // implicit qualification
let o = Optional<Int>.some(wrapped: 1)
```

```text
enum-case-declaration ::= 'case' identifier
                        | 'case' identifier '(' parameter-list? ')' ('=' expression)?
```

`enum E(Raw) { case a = expr }` (a representation type and explicit case values) parses in `hylo-new`; no test exercises it (unverified semantics). A case with a payload cannot have `= expr`, a payload cannot carry an access effect, and enums cannot have stored properties (all real errors in `illegal-enum-case.hylo`, `illegal-stored-properties.hylo`). Recursive enums need `indirect` (Specified).

### Traits

**(real, `hylo-new` StandardLibrary `Comparable.hylo`, `Movable.hylo`, tests `nested-given-1.hylo`, `bundle-requirement.hylo`, `adjunct-conformance.hylo`; Implemented)**

```hylo
public trait Comparable refines Equatable {        // refinement (not subtyping)
  fun infix< (other: Self) -> Bool                 // requirement
  fun infix<= (other: Self) -> Bool { !(other < self) }   // requirement with a default
}

trait Collection<Element> {                        // generic trait (extra parameters after Self)
  type Position is Regular                         // associated type (old form shows a bound)
  fun start() -> Position
  subscript(p: Position) -> Element                // subscript requirement
}

trait Movable {
  fun take_value(from source: sink Self) auto {    // bundle requirement: these variants must exist
    set
    inout
  }
}

trait R { given Void is P }                        // nested given requirement
```

Constraints on trait parameters are rejected: "constraints on trait parameters are not supported yet" (Parser.swift). A trait is not a type.

### Givens (conformances) and extensions

**(sketch; Implemented, `generic-given.hylo`, `context-bound.hylo`, `refinement.hylo`, `extension.hylo`, `local-given.hylo`, `Movable.hylo`)**

```hylo
given A is Equatable {                               // a conformance
  public fun infix== (other: A) -> Bool { self.m == other.m }
}
given w1: Void is P {}                               // a named conformance (a value)
given <T> => B<T> is P { fun g() {} }                // generic conformance
given <T is P> => A<T> is P { fun f() { self.x.f() } } // conditional conformance
given <where A is P> => B is P {}                    // condition without a type parameter
public given Bool is Copyable {}                     // body omitted: requirements found elsewhere
given Int = 42                                       // a given value; `let` may be left implicit
given let logger = Logger(terminator: ", ")          // a named given value

extension <T> C<T> { fun g() {} }                    // extension of a generic type
extension <T is P> T { public fun f() {} }           // extension of every type conforming to P
extension A.B { type C = A }                         // extension of a nested type
extension T : Movable { public fun swap(other: inout Self) inout { ... } }  // trait extension sugar
```

```text
given-declaration ::= 'given' binding-declaration
                    | 'given' (identifier ':')? (context-clause '=>')? expression 'is' expression type-body?
extension-declaration ::= 'extension' context-clause? expression type-body
                        | 'extension' identifier ':' expression type-body
```

Extensions cannot add stored properties or nested types. Members found through an extension win over equally sized witnesses from a given (`overload-priority.hylo`).

### Old-compiler declaration forms

**(real, old compiler StandardLibrary; Implemented (old))**

```hylo
public type Hasher { var hash: Int }                 // `type` instead of `struct`
conformance Array: Copyable where Element: Copyable { ... }   // instead of `given ... is ...`
public typealias Optional<T> = Union<T, None<T>>     // `typealias` instead of `type X =`
public namespace Runtime { ... }                     // namespaces (none in hylo-new)
public property degrees: Double { inout { ... } set(newValue) { ... } }  // computed property
public operator infix<< : shift                      // operator declaration with precedence group
```

## 7. Patterns

**(sketch; Implemented to typing, `pattern-matching.hylo` (merged 2026-12-20), `remote-binding.hylo`, `stored-binding.hylo`)**

```hylo
match x {
  case .one { ... }                       // implicitly qualified case, no payload
  case .two(sink let a) { ... }           // extractor; binding pattern takes ownership of the payload
  case .three(y: let a) { ... }           // labelled payload; `let` projects it
  case A.two(x: inout a) { ... }          // explicitly qualified; mutable projection of the payload
  case _ { ... }                          // wildcard
}
match ((), ()) {
  case (noop(), ()) {}                    // expression pattern: compared with `==`-style matching
  case (_, y + y) {}                      // any expression is a pattern
  case (_, _) {}                          // tuple pattern of wildcards
}
let ((x, _), y) = p                       // tuple pattern in a binding
```

```text
pattern ::= binding-pattern | extractor-pattern | tuple-pattern | '_' | expression
binding-pattern ::= ('let' | 'var' | 'inout' | 'set' | 'sink' 'let') subpattern (':' expression)?
```

An identifier directly inside a binding pattern always introduces a variable; elsewhere a name followed by `(` and patterns is an extractor unless every element is an expression (then it is a call). Exhaustiveness checking is not documented (unverified).

**(real, old compiler tests `MatchExpr.hylo`, `OptionPattern.hylo`; Implemented (old))** Type-narrowing and optional patterns:

```hylo
match a {                    // a: Any
  let x: Float64 {}          // matches iff the dynamic type is Float64
  let y {}
}
if let y? = x { use(y) }     // `?` unwraps an Optional in a condition
if let y: {b: _} = x { }     // narrow a union
```

There are no or-patterns, as-patterns, range patterns or view patterns. The spec allows `case ... where expr` guards (Specified).

## 8. Expressions and control flow

### `if` is an expression

**(real, `ternary.hylo`, `control-flow.hylo`; Implemented)**

```hylo
_ = if true { x } else { x }                              // value of the taken branch
_ = if true { .zero() } else { Builtin.trap() } as Int     // expected type flows into both branches
if c0 {
  sink let x = 20
  return x
} else if c1 { ... } else { ... }
if a, b, let v = e { ... }        // condition list: items separated by `,`; bindings allowed (parsed)
```

There is no `?:` operator; `if` expressions take its place. A missing `else` is an empty block, so an `if` used as a value needs both branches (`incompatible-if-branches.hylo`).

### `match`

**(real, `pattern-matching.hylo`; Implemented to typing)**

```hylo
let y = match x {
  case .one { B(u: ()) }
  case .two(sink let a) { B(u: a) }
  case .three(y: sink let a) { B(u: a) }
}
```

### Loops

**(real, `loop-break.hylo`, `loop-continue.hylo`, `while-project.hylo`; Implemented)**

```hylo
while x < 5 {
  &x += 1 ; break
}
while x < 5 {
  &x += 1
  if x == 3 { continue }
}
while id[work] { &work = false }       // any Bool expression, including a projection
```

**(real, old compiler `For.hylo`, `DoWhile.hylo`; Implemented (old))**

```hylo
for let x in a { }                     // non-consuming loop over a collection
for let x: Int in a where x > 0 { }    // narrowing pattern plus a filter
for sink let i in 0 ..< 10 { }         // consuming loop over an iterator
for inout x in &xs { &x *= 2 }         // mutating loop (spec, Specified)
do {
  let x = false
} while x                              // the condition sees bindings from the body
```

`break` and `continue` apply to the innermost loop; there are no labels. There are no comprehensions.

### Statements, blocks, early exit

**(sketch; Implemented)**

```hylo
return            // Void return; also inserted for an empty function body
return v          // value on the same line
yield &x          // subscripts only; exactly one yield on every path
_ = e             // discard
&lhs = rhs        // assignment (a statement, not an expression)
defer { ... }     // tour only (Specified)
```

Braces appear only as bodies of declarations, conditionals, loops, `match` cases and bundle variants; a bare `{ ... }` in statement position parses as a tuple *type* in `hylo-new`. There is no `with`/`let ... in`, no do-notation and no pipeline.

## 9. Operators

Precedence is fixed by the operator's spelling, from loosest to tightest. **(real, `hylo-new` `PrecedenceGroup`; Implemented)**

| Group | Operators | Associativity |
| --- | --- | --- |
| assignment | any operator ending in `=` not listed below: `+=` `-=` `*=` `/=` `%=` `&=` `|=` `<<=` ... | left |
| disjunction | `|` `||` | left |
| conjunction | `^` `&` `&&` | left |
| comparison | `==` `!=` `<` `<=` `>` `>=` | left |
| fallback | `??` `!!` | right |
| range | `..<` `...` | left |
| addition | `+` `-`, and any unrecognized operator | left |
| multiplication | `*` `/` `%` | left |
| shift | `<<` `>>` | left |
| exponentiation | `**` | right |

```text
An operator whose first character is `&` takes the group of the rest: `&+` is addition, `&<<` is shift.
Conversions bind tighter than any infix operator:  x as T,  x as! T,  p as* (inout T)
Prefix operators bind tightest and must touch their operand:  !b  -x  ~n
Operator characters:  < > = + - * / % & | ! ? ^ ~
```

Note `&` and `^` bind *looser* than comparison: `n & m != 0` parses as `n & (m != 0)`.

**(sketch; Implemented, `Bool.hylo`, `Comparable.hylo`, `c-ffi-calls.package`)** User-defined operators are methods named by notation plus spelling:

```hylo
public fun infix&& (other: lazy Bool) -> Bool { ... }
public fun prefix! () -> Bool { ... }
fun infix+ (other: Point) -> Point
fun infix+= (other: Self) inout              // compound assignment mutates the receiver: `&a += b`
let f = Int.infix+=                          // operator as a function value (tour)
```

`postfix` notation is reserved and parsed. Declaring a new operator with its own precedence (`operator infix<< : shift`) was Implemented (old) and is in the spec; `hylo-new` has no operator declaration.

| Conversion | Meaning | Status |
| --- | --- | --- |
| `e as T` | upcast, or fix a literal's type | Implemented |
| `e as! T` | downcast; traps on failure | Implemented (old) |
| `e as* (inout T)` | reinterpret a `Builtin.ptr` as an access to `T` (unsafe) | Implemented |
| `e as _` | convert to the inferred type | Implemented (old) |

## 10. Errors

**(real, `hylo-new` StandardLibrary `Assert.hylo`; Implemented)**

```hylo
public fun fatal_error() -> Never { Builtin.trap() }
public fun precondition(condition: Bool) -> Void { if !condition { Builtin.trap() } }
```

**(real, tour: concurrency; Specified)**

```hylo
fun read_data(from c: FileContext) throws -> Buffer {
  var result = Buffer()
  while c.needs_more_data() {
    do {
      &result.append(try c.read_data())
    } catch {
      c.interrupted()
      throw CancelledError()
    }
  }
  return result
}
```

| Mechanism | Status |
| --- | --- |
| `precondition`, `fatal_error`, `Builtin.trap()`; overflow and division by zero trap | Implemented |
| `Optional<T>` (`.some(wrapped:)`, `.none`) | Implemented |
| `throws`, `try`, `throw`, `do { } catch { }` | Specified (tour); `try`/`catch`/`do` lexed by the old compiler, never implemented |
| `?`-style propagation, `Result` sugar, typed errors | none |
| `defer` | Specified (tour) |
| Assertions other than `precondition` | none |

## 11. Effects, async and concurrency

There is no effect system beyond access effects on parameters and receivers ([§4](#parameter-conventions)). Subscripts are the only coroutines that compile ([§17](#subscripts-and-properties)).

**(real, tour: concurrency; Specified)**

```hylo
var handle = spawn(do_greet)               // fork: runs on a stackful coroutine
let y = handle.await()                     // join; may resume on another OS thread
let h2 = spawn(bulk: 19, greet)            // greet(0) ... greet(18)
let file = (spawn(scheduler: io_scheduler, read_from_file)).await()
let handle = spawn(fun(s: StopToken) {     // cooperative cancellation
  for i in 1... { if s.stop_requested() { break } }
})
sink(handle)                               // dropping the handle requests a stop
let v = try handle.await()                 // a stopped task throws CancelledError
```

**(real, spec §Async expressions; Specified, contradicts the tour)**

```text
async-expr ::= 'async' capture-list? expr | 'async' capture-list? '->' type-expr brace-stmt
await-expr ::= 'await' expr          // `await e` is sugar for `e.await()`
async-type-expr ::= 'async' type-expr
```

The old compiler had `spawn_(fun() { ... })` and `escaping_spawn_` returning `Future`/`EscapingFuture`, with results fixed to `Int` (Implemented (old), prototype). There are no channels, actors, generators or resource-scope blocks.

## 12. Ownership and memory syntax

**(sketch; Implemented, tour, `Pointer.hylo`, `builtins.hylo`, `explicit-deinit.hylo`, `Movable.hylo`)**

```hylo
fun f(a: let T, b: inout T, c: sink T, d: set T)   // the four conventions
modify(&x)                    // `&`: mutation or initialization at the use site (not "address of")
let y = x.copy()              // the only way to copy (Copyable)
x.deinit()                    // explicit destruction (Deinitializable); `inout` may re-initialize after
sink let a = b                // move into an owning immutable binding
inout p = &v.0                // mutable projection of a part
&x.take_value@set(from: y)    // `name@effect` selects one variant of a bundle
struct File is Movable {}     // conformances decide movable / copyable / droppable
```

**(sketch; Implemented, unsafe library and builtins)**

```hylo
let p = Pointer<UInt8>(value: Builtin.alloca_i8(2.value))  // raw typed pointer
let r = p.unsafe[]                                         // `let` projection of the pointee
&q.unsafe[] = 7                                            // `inout` projection of the pointee
inout v = a as* (inout Int64)                              // builtin pointer reinterpretation
let addr = Builtin.address(of: x)
Builtin.assume_uninitialized(x)                            // tell the checker x was consumed by hand
```

| Not in Hylo | Note |
| --- | --- |
| Lifetime annotations, reference types, `&T` types | none by design |
| `unsafe` blocks or expressions | `unsafe e` is Specified; libraries name unsafe APIs `unsafe_*` |
| Remote parts in structs `var base: remote let Base` | Specified; local `[let x]` Implemented (old) |
| Custom allocators | Planned |
| `@implicitcopy` scope | Specified |

## 13. Modules and visibility

**(real, tour: modules, lightly abridged; `import`, `public`, `module`, `@exposed` Implemented (`undefined-module.hylo`, `internal-given.package`); `String` Specified)**

```hylo
// Sources/Hello/Hello.hylo
import Greetings                 // a module is a directory (or set of files) compiled together
public fun main() { greet("World") }

// Sources/Greetings/Greetings.hylo
public fun greet(name: String) { ... }   // visible to other modules
module fun helper() {}                    // visible to other files of the same module (hylo-new)
fun local() {}                            // no modifier: private to its scope / file
@exposed fun double(x: Int32) -> Int32 { x + 2 }  // IR shipped for cross-module inlining
```

| Modifier | Scope | Status |
| --- | --- | --- |
| `public` | beyond the module | Implemented |
| `module` | up to the module boundary | Implemented (`hylo-new`); the tour's prose calls it `internal` (old) |
| none | the enclosing scope; the tour says "fileprivate" for top-level declarations | Implemented (exact rule unverified) |
| `private`, `internal` | old compiler keywords | Implemented (old) |
| `public import M` | access modifiers are accepted on `import` (Parser.swift) | parsed; semantics unverified |

The standard library is imported implicitly; `Builtin` is a compiler-provided namespace usable in the standard library and tests. There are no packages or namespaces in `hylo-new`, and no package manager (Planned).

## 14. Metaprogramming syntax

**(sketch; Implemented, Parser.swift annotation validation, standard library)**

```hylo
@inline(always) fun f() {}         // or @inline(never)
@exposed fun g() {}                // ship IR in the module archive
@_symbol("Bool") public struct Bool { ... }   // bind a library declaration to a compiler-known name
@extern_c_indirect("eq_int_indirect") fun eq(x: Int, y: Int) -> Bool   // FFI (§16)
```

```text
annotation ::= '@' identifier ('(' annotation-argument (',' annotation-argument)* ')')?
annotation-argument ::= string-literal | identifier | integer-literal
```

Annotations are allowed on functions, subscripts, initializers, types and bundle variants; not on bindings, enum cases, extensions or givens.

**(real, old compiler `ConditionalCompilation.hylo`; Implemented (old))**

```hylo
#if os(macOS)
  let a = 5
#elseif os(Linux)
  let a = 7
#else
  error()
#endif
```

Old-only attributes: `@ffi("name")`, `@external("name")`; Specified: `@implicitcopy`. Compiler-synthesized code is requested by declaring a conformance without a body or writing `memberwise init`. There are no macros, quotes, splices, compile-time blocks or reflection syntax; `type(of: f)` appears in the tour (Specified) and `Metatype<T>.size()` is a library call.

## 15. Specification and proof syntax

None. Contracts are prose in doc comments and run-time checks. **(real, `hylo-new` StandardLibrary `Equatable.hylo` / `Pointer.hylo`; Implemented as comments)**

```hylo
/// Returns `true` iff `self` is equal to `other`.
/// - Reflexivity: `a == a` is `true`.
fun infix== (other: Self) -> Bool

/// - Requires: while this projection is active, no other projection that includes the pointee
///   is active.
inout { yield &(self.value as* (inout Pointee)) }
```

There is no `requires`/`ensures`, invariant, refinement, lemma, tactic or ghost syntax; the borrow checker's ghost instructions exist only in the IR. Tests are ordinary programs with a harness header such as `//! exit-status:23` or `//! stage:typing no-std` (compiler test suite convention, not language syntax).

## 16. Foreign interface

**(real, `hylo-new` [ABI.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/ABI.md) and `positive/c-ffi-calls.package`; Implemented)**

```hylo
@extern_c_indirect("eq_int_indirect")
fun eq(x: Int, y: Int) -> Bool                       // no body: implemented in C

struct Point is Deinitializable {
  var bytes_0_7: Int                                 // layout mirrored by hand
  var bytes_8_15: Int
  @extern_c_indirect("Point_init_indirect")
  public init(_ x: Int, _ y: Int)
  @extern_c_indirect("Point_add_indirect")
  fun infix+(other: Point) -> Point
}
```

```c
void eq_int_indirect(intptr_t const* x, intptr_t* y, char* result) { *result = *x == *y; }
```

Every argument and the result are passed by pointer, so the C side is a shim. The annotation takes exactly one non-empty string. Old compiler: `@ffi("symbol")` and `@external("symbol")` (Implemented (old)). Clang-based header import is Planned; C++ interop is Planned with only a design note.

## 17. Language-specific forms

### Subscripts and properties

**(real, tour: subscripts and `hylo-new` tests; Implemented unless marked)**

```hylo
subscript min(x: Int, y: Int) -> Int {          // free subscript; `-> T` is required
  if x > y { yield y } else { yield x }
}
precondition(min[one, two] == 1)                // called with brackets

subscript id(x: inout Int32) inout -> Int32 { yield &x }   // mutable projection
inout p = &id[&a]                               // bind the projection
&id[&a] = 0                                     // or use it directly

subscript id(x: sink Int32) sink -> Int32 { yield &x }     // `sink` subscript: caller consumes the result

public struct Matrix3 {
  public var components: Float64[3][3]
  public subscript(_ row: Int, _ col: Int) -> Float64 { components[row][col] }  // anonymous member subscript: m[1, 1]
  public subscript row(index: Int) -> Float64[3] { components[index] }          // named (call form unverified)
}

public subscript summon<T where let w : T>(x: Metatype<T>) -> T { w }   // standard library: summon[Int]
```

A single-expression subscript body is an implicit `yield`. Real errors: "subscript cannot project more than once", "subscript must yield before returning". `property name: T { let {..} inout {..} set {..} }` (a parameterless subscript) is Implemented (old); its tour section is commented out.

### Bundles: one name, several conventions

**(real, `member-bundle.hylo`, `bundle-application-1.hylo`; Implemented)**

```hylo
public fun f(x: inout B) auto -> B {   // `auto` after the parameters makes this a bundle
  let   { (A(), B()) }                 // variants, one per receiver convention
  inout { B() }
}

subscript f(x: auto Void) auto -> Int {
  let { yield 0 }
  inout { yield &0 }
}
subscript min(x: auto Int, y: auto Int) auto -> Int {   // tour; `set` gets `new_value`
  inout { if y > x { &x } else { &y } }
  set   { if y > x { &x = new_value } else { &y = new_value } }
}
min[&x, &y] = 3                        // assignment through a bundle picks `set`
```

```text
function-bundle-head ::= ('fun' | 'subscript') function-identifier parameter-clauses 'auto' ('->' expression)?
bundle-body ::= '{' variant (';'? variant)* '}'        variant ::= annotation* access-effect callable-body?
```

Operators cannot name bundles. Selecting a variant explicitly: `x.take_value@set(from: y)` (Implemented), `Vector2.scaled(by:).let` (spec, Specified).

### Implicit resolution

**(real, `Prelude.hylo`, `nested-given-1.hylo`; Implemented)**

```hylo
use(summon[P<T>])           // obtain a conformance witness from the context
given Int = 42
print(summon[Int])          // any value can be a given (doc example; print is Specified)
```

### Builtins

**(real, `positive/builtins.hylo`; Implemented, standard library and tests only)**

```hylo
Builtin.add_i64(a.value, b.value)              // LLVM-level arithmetic, wraps
Builtin.sadd_with_overflow_i64(a, b)           // returns (result, overflowed)
Builtin.icmp_eq_ptr(p, q)   Builtin.fcmp_olt_float64(x, y)
Builtin.zeroinitializer_ptr()   Builtin.trap()   Builtin.address(of: x)
```

## 18. A complete file

**(sketch in `hylo-new` syntax; not compiled. Bundles, givens, projections, `while` and conventions are Implemented; `match` is Implemented to typing)**

```hylo
/// A bounded counter that refuses to overflow.
public struct Counter is Movable & Copyable & Deinitializable {
  module var value: Int32
  let limit: Int32
  public memberwise init

  /// Increments in place, or returns a fresh counter when the receiver is not reused.
  public fun incremented() auto -> Counter {
    let   { Counter(value: value + 1, limit: limit.copy()) }
    inout {
      precondition(value < limit)
      &value += 1
    }
  }

  /// Projects the stored value for reading or writing, checking the limit on the way out.
  public subscript current() auto -> Int32 {
    let   { value }
    inout {
      yield &value
      precondition(value <= limit)
    }
  }
}

public trait Describe {
  fun code() -> Int32
}

public enum Level is Deinitializable {
  case low
  case high(by: Int32)
}

public given Level is Describe {
  public fun code() -> Int32 {
    match self {
      case .low { 0 }
      case .high(by: let n) { n.copy() }
    }
  }
}

/// Generic over any Describe; the witness is an implicit parameter.
fun sum_codes<T is Describe>(_ a: T, _ b: T) -> Int32 { a.code() + b.code() }

/// Initializes uninitialized storage.
fun make_counter(_ out: set Counter, limit: sink Int32) {
  &out = Counter(value: 0, limit: limit)
}

public fun main() -> Int32 {
  var c: Counter
  make_counter(&c, limit: 10)

  var i = 0 as Int32
  while i < 3 {
    &c.incremented()                 // inout variant
    &i += 1
  }
  &c.current[] = 5                   // write through the projection; the check runs afterwards

  let lv = Level.high(by: 2)
  let total = sum_codes(lv, Level.low)
  let d = c.incremented()            // last use of c: the synthesized sink variant
  return d.value + total             // 6 + 2 == 8
}
```

## 19. Syntax that changed recently or is unstable

| Construct | `hylo-new` (current) | Old compiler / spec / tour | Since |
| --- | --- | --- | --- |
| Product type | `struct S { ... }` | `type S { ... }` | rewrite (2024–2026) |
| Conformance | `given A is P { ... }`, `struct S is P & Q` | `conformance A: P { ... }`, `type S: P, Q` | rewrite |
| Generic bound | `<T is P>`, `where T is P` | `<T: P>`, `where T: P` | rewrite |
| Refinement | `trait Q refines P` | `trait Q: P` | rewrite |
| Alias | `type X = T` | `typealias X = T` | rewrite |
| Subscript result | `subscript s() -> T` | `subscript s(): T` | rewrite |
| Bundle | `fun f() auto -> T { let {..} inout {..} }` | tour: `fun f() -> T { let {..} inout {..} }`; tour parameters `yielded T` | rewrite |
| Optional | `enum Optional<T> { case some(wrapped: T); case none }` | `Union<T, None<T>>` | rewrite |
| Unions, existentials, `as!` | removed / not yet | `A | B`, `any P`, `as!` | rewrite |
| Module visibility | `module` | `internal` | rewrite |
| Buffer literal | `(1, 2) as Int[2]` | `[1, 2]` | rewrite |
| `for`, `do`-`while`, ranges, `#if` | not parsed | Implemented (old) | pending |
| `match` | `match e { case p { } }` | spec: `match e { binding-decl where e { } }`; old: `let x: T { }` | 2026-12-20 (PR #744) |
| Enum declarations and payloads | `enum` | old: none | 2026 |
| Synthesized `Movable`/`Copyable`/`Deinitializable` | declare the conformance | `Regular` trait removed (PR #638) | v0.0.10 |
| Concurrency | none | tour: `spawn`/`await()` methods, no colouring; spec: `async`/`await` keywords | design open |
| Errors | none | tour: `throws`/`try`/`do`-`catch` | Specified |
| Strings, interpolation, multiline strings | lexed only | tour | pending `String` |
| `property` | none | old compiler; tour section commented out | pending |
| `@implicitcopy`, `unsafe e`, `defer` | none | tour / spec | Specified |

The spec states it will be updated "once the new frontend is merged to the main compiler"; until then, the parser in `hylo-new` is the most reliable grammar. There are no feature flags; every `hylo-new` release is `0.0.x` with no stability policy.

## Sources

All read 2026-12-20 from shallow read-only clones (nothing built or run).

- `hylo-new` at `4bce8fa` (2026-12-20): `Sources/FrontEnd/Parser/{Lexer,Token,Parser}.swift` (read in full), `PrecedenceGroup`, `DeclarationModifier`, `AccessEffect`, `OperatorNotation`; `StandardLibrary/Sources/Core/*.hylo`; `Tests/CompilerTests/positive/*` (about 40 files read) and `negative/*` with `.diagnostics.expected`; `Docs/ABI.md`, `Docs/SubscriptDecomposition.md`, `Docs/State-of-Generics.md`, `Docs/Misc.md`. [Repository](https://github.com/hylo-lang/hylo-new).
- Old compiler `hylo-lang/hylo` at `2b7acb1` (2026-12-15): `Sources/FrontEnd/Parse/Lexer.swift` (keywords), StandardLibrary (`Core/Operators.hylo`, `Runtime.hylo`, `Hasher.hylo`, `Optional.hylo`, `Concurrency/Spawn.hylo`), tests `For.hylo`, `DoWhile.hylo`, `MatchExpr.hylo`, `OptionPattern.hylo`, `ConditionalBinding.hylo`, `RemoteExpr.hylo`, `TypeExpressionSugars.hylo`, `CastDown.hylo`, `ConditionalCompilation.hylo`. [Repository](https://github.com/hylo-lang/hylo).
- [Specification](https://hylo-lang.org/docs/reference/specification/) ([repository](https://github.com/hylo-lang/specification), `6f4c645`, 2024-07-19): lexical conventions, declarations, statements, expressions, type expressions, patterns.
- [Language tour](https://hylo-lang.org/docs/user/language-tour/) (site sources `6bc7ffc`, 2026-12-10): hello world, modules, bindings, basic types, functions and methods, subscripts, concurrency; [introduction](https://hylo-lang.org/introduction/).
- Folder pages: [memory](memory.md), [type-system](type-system.md), [effects](effects.md), [metaprogramming](metaprogramming.md), [runtime](runtime.md), [verification](verification.md), [tooling](tooling.md), [assessment](assessment.md).
