# TypeScript + effect: syntax

Describes TypeScript 7.0 (stable, 2026-07-08), which has the same surface syntax as 6.0, plus the forms 7.1 (RC 2026-12-04) adds; and effect 4.2.0 (installed at `node_modules/.pnpm/effect@4.2.0`).
Checked against the [TypeScript handbook](https://www.typescriptlang.org/docs/handbook/intro.html) and release notes, the scanner and parser of the installed compiler (`typescript@6.0.3/lib/typescript.js`: `textToKeywordObj`, `getBinaryOperatorPrecedence`, `parseType`), [ECMA-262](https://tc39.es/ecma262/) for the JavaScript grammar TypeScript extends, and effect's own source and `ai-docs/`.

TypeScript has no separate formal grammar: its syntax is ECMAScript's grammar plus type annotations, and the parser in the compiler is the reference. Blocks are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when composed from documented forms. Nothing was compiled.

Part I is TypeScript, the language. Part II is effect, a library: it has no syntax of its own, so its part documents the idioms (call shapes, class patterns, generators) that make up effect code, under the same section numbers.

---

## Part I: TypeScript

### 1. Lexical structure

```ts
// (sketch) comments
// line comment
/* block comment, does not nest */
/** JSDoc comment: read by the checker in .js files and by tools; tags like @param, @deprecated */
#!/usr/bin/env node            // hashbang: only as the very first line of a file

/// <reference types="node" />          // triple-slash directive: a comment the compiler reads
/// <reference path="./globals.d.ts" />
// @ts-expect-error                     // comment directives: suppress the next line's error
// @ts-ignore
// @ts-nocheck                          // at top of file
// @ts-check                            // in .js files
```

```ts
// (sketch) identifiers
const café = 1, $el = 2, _private = 3, \u0061bc = 4   // Unicode ID_Start/ID_Continue, $ and _; escapes allowed
class C { #secret = 0 }                               // #name: a private name, only inside a class body
```

Naming is convention only: `PascalCase` types and classes, `camelCase` values, `UPPER_CASE` constants.

Layout: whitespace is insignificant except that a line break can end a statement. Semicolons are optional through **automatic semicolon insertion** (ASI): a semicolon is inserted at a line break when the next token cannot continue the statement, and before `}` and end of file. ASI also forbids a line break in a few places ("restricted productions").

```ts
// (sketch) ASI hazards
return                 // ASI: `return;` — the object below is unreachable
  { ok: true }
const a = b
(c || d).run()         // no ASI: parsed as b(c || d).run()
x
++y                    // `++` cannot follow a line break as postfix: parsed as x; ++y;
type T = A
  extends B ? C : D    // a conditional type's `extends` must be on the same line (parser checks hasPrecedingLineBreak)
```

Keywords, from the compiler's keyword table (`textToKeywordObj`, TypeScript 6.0.3). Reserved words cannot be identifiers; strict-mode reserved words are reserved in all TypeScript (6.0 made strict mode unconditional); contextual keywords are keywords only in particular positions.

```text
reserved (always):
  break case catch class const continue debugger default delete do else enum export extends
  false finally for function if import in instanceof new null return super switch this throw
  true try typeof var void while with

reserved in strict mode (so always, in TypeScript 6+):
  implements interface let package private protected public static yield

contextual (keywords only in context; usable as identifiers elsewhere):
  abstract accessor any as assert asserts async await bigint boolean constructor declare defer
  from get global infer intrinsic is keyof module namespace never number object of out override
  readonly require satisfies set string symbol type undefined unique unknown using
```

`await` is reserved inside async functions and modules; `yield` inside generators. `arguments` and `eval` cannot be binding names in strict mode. `source` (in `import source`, 7.1) is contextual (unverified, secondary sources).

### 2. Literals

```ts
// (sketch) numbers: one IEEE-754 double type `number`, plus arbitrary-precision `bigint`
42  3.14  .5  5.  1e10  2.5e-3          // decimal
0x2A  0o52  0b101010                     // hex, octal, binary (case-insensitive prefixes)
1_000_000  0xFF_FF  0b1010_0001          // numeric separators (ES2021); not adjacent, not leading/trailing
123n  0x1Fn  1_000n                      // bigint literals: no decimal point or exponent
NaN  Infinity  -0                        // globals and a unary minus, not literal syntax
// 017                                   // legacy octal: an error in strict mode
```

```ts
// (sketch) strings
'single'  "double"                       // identical; no char type: a character is a length-1 string
"\n \r \t \b \f \v \0 \' \" \\"          // single-character escapes
"\x41 \u0041 \u{1F600}"                  // hex byte, 4-digit Unicode, code-point escape
"line one \
continued"                               // line continuation
`template ${expr} literal`               // template literal: interpolation, may span lines
`multi
line`
tag`a ${x} b`                            // tagged template: tag(["a ", " b"], x)
String.raw`C:\path\${no}`                // raw: escapes not processed (a library tag)
```

```ts
// (sketch) the rest
true  false                              // boolean
null  undefined                          // two "absent" values; `undefined` is a global, `void 0` produces it
/ab+c/gi   /\p{L}+/u   /[\p{L}--\p{N}]/v // regex: flags d g i m s u v y; TS 5.5+ checks regex syntax
[1, 2, 3]  [, , 3]  [...xs, 4]           // array literal, holes, spread
{ a: 1, "b-c": 2, [key]: 3, d, ...rest, m() {}, get g() { return 1 }, set s(v) {} }
                                         // object literal: shorthand, computed keys, spread, methods, accessors
(1, 2)                                   // comma expression, not a tuple: tuples are arrays typed as tuples
Symbol("id")  Symbol.for("app")          // symbols: a call, no literal syntax
```

There are no literal forms for maps, sets, ranges, chars, durations or atoms; they are constructor calls (`new Map([["a", 1]])`, `new Set([1])`). The Record & Tuple proposal (`#{}`/`#[]`) was withdrawn in 2025.

### 3. Bindings and declarations

```ts
// (sketch)
const a = 1                  // block-scoped, cannot be reassigned (the object it refers to can mutate)
let b = 2                    // block-scoped, reassignable; temporal dead zone before the declaration
var c = 3                    // function-scoped, hoisted; legacy
let d: number                // declared, not initialized; use before assignment is an error
let e!: number               // definite assignment assertion: "I'll assign it"
using f = getResource()      // disposed at block exit via [Symbol.dispose]() (TS 5.2, ES2027)
await using g = open()       // awaits [Symbol.asyncDispose]()
declare const h: string      // ambient: type only, no emitted code

const { x, y: renamed, z = 0, ...others } = point        // object destructuring, rename, default, rest
const [first, , third = 3, ...tail] = list                // array destructuring, skip, default, rest
const { a: { b: deep } } = nested                         // nested
let p = 1, q = 2; [p, q] = [q, p]                         // destructuring assignment (swap)
({ x, y } = point)                                        // object destructuring assignment needs parens
for (const [k, v] of map) {}                              // in loop heads
```

Scoping is lexical and block-based for `let`/`const`/`class`/`using`; an inner block may shadow an outer name. Function declarations are hoisted.

### 4. Functions

```ts
// (sketch) definition forms
function add(a: number, b: number): number { return a + b }          // declaration (hoisted)
const sub = function (a: number, b: number) { return a - b }          // function expression
const mul = (a: number, b: number) => a * b                           // arrow: lexical `this`, expression body
const neg = (a: number) => { return -a }                               // arrow with block body
const obj = () => ({ ok: true })                                       // returning an object literal needs parens
async function load(): Promise<string> { return await fetchText() }   // async
function* count() { yield 1; yield* [2, 3] }                          // generator
async function* stream() { yield await next() }                       // async generator
const o = { method(x: number) { return x }, async am() {}, *gen() {} }// method shorthands
```

```ts
// (sketch) parameters
function f(
  req: string,
  opt?: number,                 // optional: type includes undefined
  def = 10,                     // default (type inferred: number)
  { a, b = 2 }: { a: number; b?: number } = { a: 1 },   // destructured with default
  ...rest: string[]             // rest (variadic)
) {}
function g(this: HTMLElement, e: Event) {}              // `this` parameter: typed, erased
function h(cb: (err: Error | null, v?: string) => void) {}
```

There are no named arguments (pass an object), no implicit parameters, and no partial application syntax (use `.bind` or a closure).

```ts
// (sketch) overloads: signatures, then one implementation
function len(x: string): number
function len(x: unknown[]): number
function len(x: string | unknown[]) { return x.length }

// generic functions, const type parameters, constraints, defaults
function first<T>(xs: readonly T[]): T | undefined { return xs[0] }
function keys<const T extends readonly string[]>(xs: T): T { return xs }
function make<T extends object = {}>(): T { return {} as T }
const id = <T,>(x: T) => x                    // trailing comma disambiguates from JSX in .tsx

// type predicates and assertion functions
function isString(x: unknown): x is string { return typeof x === "string" }
function assertDefined<T>(x: T): asserts x is NonNullable<T> { if (x == null) throw new Error() }
function assert(c: unknown): asserts c {}

// instantiation expressions (4.7)
const makeStrings = first<string>               // a function value with T fixed
```

Operators are not functions and cannot be overloaded or defined. Pipelines have no syntax (the `|>` proposal is Stage 2; effect provides `pipe`, Part II). Recursion is ordinary; there is no guaranteed tail-call optimization except in JavaScriptCore.

### 5. Types

```ts
// (sketch) annotations and primitive types
let n: number; let s: string; let b: boolean; let big: bigint; let sym: symbol
let u: undefined; let nl: null; let v: void          // void: "no useful return value"
let a: any                                           // opts out of checking, both directions
let k: unknown                                       // top type: must narrow before use
let nv: never                                        // bottom type: no values
let o: object                                        // any non-primitive
let e: {}                                            // any non-nullish value
declare const us: unique symbol                      // a symbol type unique to one declaration
```

```ts
// (sketch) object types, tuples, arrays, functions
type Point = { x: number; y: number; readonly id: string; label?: string }    // object type literal
type Dict = { [key: string]: number }                // index signature
type Tpl = { [k: `data-${string}`]: string }         // template-literal index signature (4.4)
type Arr = number[]; type Arr2 = Array<number>; type RO = readonly number[]
type Pair = [string, number]                         // tuple
type Labeled = [name: string, age?: number, ...rest: boolean[]]   // labeled, optional, rest elements
type Var<T extends unknown[]> = [first: string, ...T]              // variadic tuple (4.0)
type Fn = (a: number, b?: string) => boolean         // function type
type Ctor = new (x: string) => Point                 // constructor type
type ACtor = abstract new () => object               // abstract constructor type (4.2)
type Callable = { (x: number): string; prop: number; new (s: string): Point }  // call/construct signatures
type Method = { m(x: number): void; get g(): string; set g(v: string) }        // method and accessor members
```

```ts
// (sketch) unions, intersections, literal types, optionals
type Id = string | number                            // union
type Named = { name: string } & { age: number }      // intersection
type Dir = "up" | "down"; type Bit = 0 | 1; type T = true; type Big = 10n   // literal types
type Maybe<T> = T | undefined                        // optional = union with undefined; no Option type
type Ev = `on${Capitalize<"click" | "focus">}`       // template literal type: "onClick" | "onFocus"
```

```ts
// (sketch) aliases, interfaces, generics, constraints
type Alias<T> = { value: T }                         // alias: transparent, a name for a type
interface Box<T = string> extends Base { value: T }  // interface: extends, merges with same-named interfaces
type Constrained<T extends { id: string }> = T["id"]
interface Producer<out T> { make(): T }              // variance annotations (4.7): out, in, in out
interface Consumer<in T> { take(x: T): void }
```

Newtypes do not exist; brands simulate them (`type UserId = string & { readonly __brand: "UserId" }`). There are no kinds or higher-kinded type parameters: a type parameter cannot itself take parameters.

```ts
// (sketch) type operators (type-level expressions)
type K = keyof Point                                 // "x" | "y" | "id" | "label"
type V = typeof someValue                            // the type of a value
type X = Point["x"]                                  // indexed access
type E = string[][number]                            // element type
type M<T> = { readonly [P in keyof T]?: T[P] }       // mapped type
type Mut<T> = { -readonly [P in keyof T]-?: T[P] }   // remove modifiers with -
type G<T> = { [P in keyof T as `get${Capitalize<P & string>}`]: () => T[P] }   // key remapping (4.1)
type C<T> = T extends string ? "s" : "other"         // conditional type (distributes over naked T)
type R<F> = F extends (...a: any[]) => infer Ret ? Ret : never                 // infer
type N<S> = S extends `${infer D extends number}` ? D : never                  // infer with constraint (4.7/4.8)
type Up = Uppercase<"a">                             // intrinsic string types: Uppercase Lowercase Capitalize Uncapitalize
type U = NoInfer<string>                             // block inference at a site (5.4)
type Self = { next: Self | null }                    // recursive types
type Th = { m(): this }                              // polymorphic this
let point = { x: 1 } satisfies { x: number }         // satisfies: check without widening (expression form)
const val = x as string; const val2 = <string>x      // assertions; angle form not allowed in .tsx
const sure = maybe!                                  // non-null assertion
```

Type-level precedence, from the parser (`parseType` → `parseUnionTypeOrHigher` → `parseIntersectionTypeOrHigher` → `parseTypeOperatorOrHigher` → `parsePostfixTypeOrHigher`), lowest to highest:

```text
A extends B ? C : D           conditional (extends must not follow a line break)
(...) => T,  new (...) => T   function / constructor types (must be parenthesized inside | or &)
A | B                         union        (a leading | is allowed: type T = | A | B)
A & B                         intersection (a leading & is allowed)
keyof T, unique symbol, readonly T[], infer X
T[], T[K]                     postfix array / indexed access
primary: names, literals, { }, [ ], ( ), typeof x, `template`, import("m").T
```

Utility types (`Partial`, `Required`, `Readonly`, `Pick`, `Omit`, `Record`, `Exclude`, `Extract`, `NonNullable`, `Parameters`, `ReturnType`, `ConstructorParameters`, `InstanceType`, `Awaited`, `ThisType`, `NoInfer`) are library aliases over these, not syntax.

### 6. Data type declarations

```ts
// (sketch) records and sums are object types; ADTs are discriminated unions
interface User { readonly id: string; name: string; email?: string }
type Shape =
  | { kind: "circle"; radius: number }
  | { kind: "square"; side: number }
```

```ts
// (sketch) enums: emit a run-time object (not allowed under --erasableSyntaxOnly, 5.8)
enum Color { Red, Green = 4, Blue }           // numeric: Red = 0, Blue = 5; reverse mapping Color[0] === "Red"
enum Level { Low = "low", High = "high" }     // string enum
const enum Flag { A = 1 << 0, B = 1 << 1 }    // inlined at use sites
declare enum Ambient { X }                    // ambient
```

```ts
// (sketch) classes
abstract class Animal {
  static count = 0                            // static field
  static { Animal.count = 1 }                 // static initialization block (4.4)
  readonly name: string                       // readonly field
  protected age = 0                           // TS access modifiers: public (default), protected, private
  #secret = "x"                               // ECMAScript private field (run-time private)
  declare kind: string                        // declared field: no emit, no initializer
  accessor tag = ""                           // auto-accessor (4.9): get/set pair over a private slot
  constructor(name: string, public readonly legs = 4) {   // parameter property: declares and assigns
    this.name = name
  }
  abstract speak(): string                    // abstract member
  get description() { return `${this.name}` } // accessor
  set description(v: string) {}               // getter and setter may have different types (5.1)
  static create(this: void) {}
  move(this: Animal, d = 1): this { return this }   // `this` type for fluent APIs
  has(o: unknown) { return #secret in (o as object) } // ergonomic brand check (4.5)
}
class Dog extends Animal implements Pet {
  override speak() { return "woof" }          // override (4.3; required with noImplicitOverride)
}
const Anon = class<T> { constructor(public v: T) {} }   // class expression, generic
```

```ts
// (sketch) interfaces, declaration merging, namespaces, modules as types
interface Pet { name: string }
interface Pet { age: number }                 // merges: Pet has name and age
namespace Geometry {                          // namespace: emits an object (not erasable)
  export const pi = 3.14
  export namespace Inner { export type P = number }
}
namespace Geometry.Shapes {}                  // dotted namespace
declare module "lib" { export function f(): void }         // ambient module
declare module "lib" { interface Options { extra: true } } // module augmentation
declare global { interface Window { app: App } }           // global augmentation
type Mod = typeof import("./mod.js")          // a module's type
```

There are no traits or type classes, no instances, no deriving: behaviour is attached by classes, interfaces (structural contracts) and functions. The legacy `module Foo {}` namespace spelling is an error since 6.0.

### 7. Patterns

TypeScript has no pattern matching expression (the `match` proposal is Stage 1). Patterns appear in destructuring, and type narrowing plays the role of pattern tests.

```ts
// (sketch) destructuring patterns
const { a, b: { c }, d = 1, ...rest } = obj       // record, nested, default, rest
const [x, , z = 0, ...more] = arr                 // array, hole, default, rest
function f({ id, tags: [firstTag] }: Post) {}     // in parameters
for (const { key, value } of entries) {}
try { run() } catch ({ message }) {}             // in catch clauses
```

```ts
// (sketch) narrowing forms that act as type tests
if (typeof v === "string") {}                     // typeof: "string" "number" "bigint" "boolean" "symbol" "undefined" "object" "function"
if (v instanceof Date) {}                         // instanceof
if ("swim" in animal) {}                          // in (also narrows unlisted keys since 4.9)
if (v === null) {}  if (v == null) {}             // equality (== null covers undefined)
if (v) {}                                         // truthiness
if (isFish(v)) {}                                 // user type guard
switch (shape.kind) { case "circle": break }      // discriminant
switch (true) { case typeof v === "string": break } // switch(true) narrowing (5.3)
if (#brand in o) {}                               // private-name brand check
```

There are no or-patterns, guards, as-patterns, ranges or view patterns.

### 8. Expressions and control flow

```ts
// (sketch)
if (a) { } else if (b) { } else { }
const r = cond ? x : y                           // conditional (ternary)
switch (v) {
  case 1:
  case 2: doIt(); break                          // fall-through unless break
  default: other()
}
for (let i = 0; i < n; i++) {}                   // C-style
for (const k in obj) {}                          // enumerable string keys
for (const v of iterable) {}                     // iteration protocol
for await (const chunk of asyncIterable) {}      // async iteration
while (c) {}
do {} while (c)
outer: for (const a of as) {
  for (const b of bs) { if (b) continue outer; if (a) break outer }   // labels
}
{ const scoped = 1 }                             // block
return; throw err; debugger                      // statements
const v2 = (doA(), doB())                        // comma: value of the last
void sideEffect()                                // evaluate, discard → undefined
a?.b?.[k]?.(arg)                                 // optional chaining (short-circuits to undefined)
x ?? fallback                                    // nullish coalescing
new.target; import.meta.url; super.m()           // meta-properties
```

There are no comprehensions (use `map`/`filter`/`flatMap`), no `let … in` expressions, no do-notation in the language (effect uses generators, Part II), and no expression blocks (`do {}` expressions are a Stage 1 proposal). `with` statements are an error in strict mode and so in TypeScript.

### 9. Operators

Expression operators, highest to lowest precedence. Binary levels are the compiler's (`getBinaryOperatorPrecedence`); TypeScript places `as` and `satisfies` at the relational level.

| Level | Operators | Assoc. |
| --- | --- | --- |
| Primary / member | `x.y`, `x?.y`, `x[y]`, `f()`, `new X()`, tagged template, `x!` (non-null), `f<T>` (instantiation) | left |
| `new` without args | `new X` | right |
| Postfix update | `x++`, `x--` | n/a |
| Unary | `!` `~` `+` `-` `++x` `--x` `typeof` `void` `delete` `await` `<T>x` (not in .tsx) | right |
| Exponentiation | `**` (unary operand must be parenthesized: `(-2) ** 2`) | right |
| Multiplicative | `*` `/` `%` | left |
| Additive | `+` `-` | left |
| Shift | `<<` `>>` `>>>` | left |
| Relational | `<` `>` `<=` `>=` `instanceof` `in` `as` `satisfies` | left |
| Equality | `==` `!=` `===` `!==` | left |
| Bitwise AND | `&` | left |
| Bitwise XOR | `^` | left |
| Bitwise OR | `\|` | left |
| Logical AND | `&&` | left |
| Logical OR / nullish | `\|\|`, `??` (same level; mixing `??` with `&&`/`\|\|` requires parentheses) | left |
| Conditional | `c ? a : b` | right |
| Assignment, arrow, yield | `=` `+=` `-=` `*=` `/=` `%=` `**=` `<<=` `>>=` `>>>=` `&=` `^=` `\|=` `&&=` `\|\|=` `??=`, `=>`, `yield`, `yield*` | right |
| Spread | `...x` | n/a |
| Comma | `,` | left |

User-defined operators and operator overloading do not exist.

### 10. Errors

```ts
// (sketch)
throw new Error("boom", { cause: inner })        // any value can be thrown; Error is convention
try {
  risky()
} catch (e) {                                    // e: unknown (useUnknownInCatchVariables, in strict)
  if (e instanceof TypeError) {}
} finally {
  cleanup()
}
try { risky() } catch { recover() }              // optional catch binding
class NotFound extends Error { override name = "NotFound" as const }
console.assert(x > 0)                            // assertions are library calls
function assertNever(x: never): never { throw new Error(String(x)) }
using res = acquire()                            // deterministic cleanup on any exit; errors chained in SuppressedError
```

Thrown types are not part of a function's type: there is no `throws` clause, no `?` operator and no `Result` type in the language. effect's typed errors fill this gap (Part II).

### 11. Effects, async and concurrency

```ts
// (sketch)
async function f() { const v = await p; return v }   // async/await over Promises
const all = await Promise.all([a(), b()])            // also allSettled, race, any
for await (const x of gen()) {}                      // async iteration
function* g(): Generator<number, string, boolean> {  // Generator<Yield, Return, Next>
  const sent: boolean = yield 1
  return "done"
}
const ac = new AbortController(); fetch(url, { signal: ac.signal }); ac.abort()   // cancellation is a host API
const w = new Worker("w.js"); w.postMessage(buf, [buf])   // threads: Workers with message passing (transfer list moves)
await using conn = await connect()                   // async resource scope
```

All of these are runtime APIs except `async`/`await`, `function*`/`yield`/`yield*`, `for await` and `using`. There are no effect declarations, handlers, channels or actors in the language; top-level `await` is allowed in modules.

### 12. Ownership and memory syntax

None. Every object is reached by a garbage-collected reference. The nearest forms are `readonly` (a view, not a capability), `using`/`await using` (resource release, not memory), and `ArrayBuffer.prototype.transfer()` (a run-time move). There are no pointers, lifetimes, borrows or unsafe blocks ([memory](memory.md)).

### 13. Modules and visibility

```ts
// (sketch) ES modules: a file with a top-level import/export is a module
import def from "./a.js"                          // default import
import { x, y as z } from "./a.js"                // named, renamed
import * as ns from "./a.js"                      // namespace
import def2, { w } from "./a.js"                  // combined
import "./side-effect.js"                         // side effects only
import type { T } from "./types.js"               // type-only (erased) (3.8)
import { type U, v } from "./m.js"                // inline type modifier (4.5)
import data from "./d.json" with { type: "json" } // import attributes (5.3; `assert` removed in 6.0)
import defer * as heavy from "./heavy.js"         // deferred evaluation, namespace only (5.9; --module esnext/preserve)
import source mod from "./m.wasm"                 // source phase import (7.1 RC, unverified: secondary sources)
const m = await import("./lazy.js")               // dynamic import

export const a = 1                                // named export
export default function main() {}                 // default export
export { a as b, c }                              // export list, renamed
export * from "./m.js"                            // re-export all
export * as util from "./util.js"                 // namespace re-export
export type { T } from "./types.js"               // type-only re-export
export type * from "./types.js"                   // (5.0)

import fs = require("fs")                         // CommonJS interop forms
export = someValue
```

Visibility: what a module does not `export` is private to it. Class members use `public`/`protected`/`private` (checked, erased) or `#name` (enforced at run time). Packages are npm packages; `package.json` `exports` decides what other packages may import. `namespace` (Section 6) is the legacy in-file grouping.

### 14. Metaprogramming syntax

```ts
// (sketch) TC39 decorators (5.0): classes and class elements only
@sealed
class Svc {
  @logged method() {}
  @bound @logged run() {}                    // applied bottom-up
  @observable accessor value = 0
  @inject field!: Dep
  @memo static compute() {}                   // decorators precede modifiers
}
export @dec class A {}                        // decorator after export…
@dec export class B {}                        // …or before (both allowed)
function logged<This, A extends any[], R>(
  target: (this: This, ...a: A) => R,
  ctx: ClassMethodDecoratorContext<This, (this: This, ...a: A) => R>,
) { return function (this: This, ...a: A) { return target.apply(this, a) } }
```

Legacy decorators (`experimentalDecorators`) also allow parameter decorators (`constructor(@inject(Db) db: Db)`) and, with `emitDecoratorMetadata`, emit `design:type` metadata. Decorator metadata (5.2) is read from `Class[Symbol.metadata]`.

```ts
// (sketch) other compile-time hooks
import { commit } from "./git.ts" with { type: "macro" }   // Bun macro: runs at bundle time (a Bun feature)
// tsconfig "plugins": language-service plugins; ts-patch "transform" entries add AST transformers (TS 6 only)
/** @deprecated use g */ function f() {}                    // JSDoc tags read by the checker/editor
```

The checker never runs user code. Type-level computation (Section 5's conditional, mapped and template-literal types) is the compile-time language; there are no macros, quotes, splices or compile-time blocks ([metaprogramming](metaprogramming.md#3-compile-time-code-execution)).

### 15. Specification and proof syntax

None. Contracts, invariants, refinements, ghost code and proofs do not exist. The nearest forms are assertion signatures (`asserts x is T`), type predicates (`x is T`), `satisfies`, and compile-time type tests written as types:

```ts
// (sketch) a type-level test idiom
type Expect<T extends true> = T
type Equal<A, B> = (<X>() => X extends A ? 1 : 2) extends (<X>() => X extends B ? 1 : 2) ? true : false
type _t = Expect<Equal<ReturnType<typeof f>, string>>      // fails to compile if not equal
```

### 16. Foreign interface

```ts
// (sketch) TypeScript's FFI is "declare the shape of JavaScript that already exists"
declare function legacy(x: number): string          // ambient function
declare const VERSION: string
declare class Widget { constructor(el: Element) }
declare module "untyped-lib" { const x: any; export default x }
declare module "*.css" { const classes: Record<string, string>; export default classes }   // wildcard module
// lib.d.ts / @types/* packages / .d.ts files carry these declarations
const wasm = await WebAssembly.instantiate(bytes, { env: { log: (n: number) => console.log(n) } })   // Wasm: a runtime API
```

`.d.ts` files contain only declarations. In 7.1 (RC), ambient wildcard modules may carry import attributes (`type: "text"`, `"bytes"`), per secondary sources (unverified).

### 17. Language-specific forms

#### JSX / TSX

```tsx
// (sketch) .tsx files; tsconfig "jsx": "react-jsx" | "preserve" | "react" | "react-native"; "jsxImportSource": "react"
const el = <div className="card" id={id} {...rest}>Hello {name}</div>   // intrinsic element, expression, spread
const frag = <><Header /><Body items={items} /></>                     // fragment, components (capitalized)
const ns = <svg:rect width={1} />                                       // namespaced name
const member = <UI.Button onClick={() => go()} disabled />              // member expression, boolean shorthand
const generic = <List<string> items={["a"]} render={(s) => <li>{s}</li>} />   // explicit type argument
/** @jsxImportSource preact */                                          // per-file pragma
declare namespace JSX {
  interface IntrinsicElements { "my-el": { size?: number } }            // lowercase tag lookup
  interface ElementChildrenAttribute { children: {} }                   // which prop holds children
  interface Element {}                                                  // the type of every JSX expression
  interface ElementAttributesProperty { props: {} }                     // class component props
  type LibraryManagedAttributes<C, P> = P                               // defaults/propTypes adjustment
  interface IntrinsicAttributes { key?: string }
}
```

In `.tsx`, `<T>x` assertions are not allowed (use `as`), and a generic arrow needs `<T,>` or `<T extends unknown>`.

#### Satisfies, `as const`, `const` type parameters

```ts
// (sketch)
const routes = { home: "/", user: "/u/:id" } as const satisfies Record<string, `/${string}`>
declare function tuple<const T extends readonly unknown[]>(...xs: T): T
```

#### Erasable-syntax mode

Under `--erasableSyntaxOnly` (5.8), forms that emit code are errors: `enum`, non-ambient `namespace`, parameter properties, `import x = require`, `export =`, angle-bracket assertions. This is the subset Node's built-in type stripping runs.

### 18. A complete file

```ts
// (sketch) inventory.ts
import type { Clock } from "./clock.js"
import { readFile } from "node:fs/promises"

export type Sku = string & { readonly __brand: "Sku" }
export const Sku = (s: string): Sku => {
  if (!/^[A-Z]{3}-\d{4}$/.test(s)) throw new RangeError(`bad sku ${s}`)
  return s as Sku
}

export type Event =
  | { kind: "received"; sku: Sku; qty: number }
  | { kind: "shipped"; sku: Sku; qty: number; orderId: string }
  | { kind: "adjusted"; sku: Sku; delta: number; reason?: string }

type Handlers<E extends { kind: string }, R> = { [K in E["kind"]]: (e: Extract<E, { kind: K }>) => R }

const delta: Handlers<Event, number> = {
  received: ({ qty }) => qty,
  shipped: ({ qty }) => -qty,
  adjusted: ({ delta }) => delta,
}

export class Inventory implements Disposable {
  readonly #stock = new Map<Sku, number>()
  #log: Event[] = []
  constructor(private readonly clock: Clock) {}

  apply(e: Event): this {
    const next = (this.#stock.get(e.sku) ?? 0) + delta[e.kind](e as never)
    if (next < 0) throw new Error(`stock for ${e.sku} would be ${next}`)
    this.#stock.set(e.sku, next)
    this.#log.push(e)
    return this
  }

  get size() { return this.#stock.size }

  report(): ReadonlyArray<readonly [Sku, number]> {
    return [...this.#stock].sort(([a], [b]) => a.localeCompare(b))
  }

  [Symbol.dispose]() { this.#log = [] }
}

export async function load(path: string, clock: Clock): Promise<Inventory> {
  const raw: unknown = JSON.parse(await readFile(path, "utf8"))
  if (!Array.isArray(raw)) throw new TypeError("expected an array")
  using scratch = new Inventory(clock)                    // disposed on every exit
  const inv = new Inventory(clock)
  for (const e of raw as Event[]) {
    switch (e.kind) {
      case "received":
      case "shipped":
      case "adjusted":
        inv.apply({ ...e, sku: Sku(e.sku) })
        break
      default: {
        const _exhaustive: never = e
        throw new Error(`unknown event ${JSON.stringify(_exhaustive)}`)
      }
    }
  }
  return inv
}
```

### 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `module Foo {}` for namespaces | Error since 6.0; use `namespace` (`declare module "x"` unchanged) |
| `import … assert { type: "json" }` | Error since 6.0; use `with` (5.3) |
| `/// <reference no-default-lib="true"/>`, `amd-module` | Unsupported since 6.0 |
| Sloppy-mode code (`static`, `private` as identifiers) | Rejected since 6.0: strict mode is always assumed |
| `import defer * as m` | 5.9, `--module esnext`/`preserve` only |
| `--erasableSyntaxOnly` subset | 5.8 |
| Regex literal syntax checking | 5.5 |
| `using`, `await using` | 5.2; ES2027 (Stage 4) |
| TC39 decorators, `const` type params, `export type *` | 5.0 |
| `satisfies`, `accessor` | 4.9 |
| `in`/`out` variance, `infer X extends C`, instantiation expressions | 4.7 |
| `import source x from` | 7.1 RC (unverified, secondary sources) |
| Proposals not in TypeScript | pipeline `\|>` (Stage 2), pattern `match` (Stage 1), `do` expressions (Stage 1), type annotations in JS (Stage 1), Records & Tuples (withdrawn 2025) |

TypeScript 7.0 (the Go port) changed no syntax; it removed the options 6.0 deprecated (`--outFile`, `target: es5`, `--moduleResolution node10`/`classic`, AMD/UMD/System modules, `--baseUrl` as a lookup root).

---

## Part II: effect v4 idioms

effect is ordinary TypeScript. Its "syntax" is a set of call shapes and class patterns. Imports below are `import { Effect, Layer, … } from "effect"` unless shown.

### 1. Lexical structure

No lexical additions. Conventions: services are keyed by a string that should include the package and path (`"myapp/db/Database"`, from `ai-docs`); error and data classes carry a `_tag` string literal; modules are imported as namespaces.

### 2. Literals

```ts
// (sketch) constructors that stand in for literals
Effect.succeed(1); Effect.fail(new Oops()); Effect.void                 // effect values
Option.some(1); Option.none()
Result.succeed(1); Result.fail("e")                                     // v4's Result (v3 Either)
Duration.seconds(5); "5 seconds" as Duration.Input; "250 millis"        // durations accept strings
Chunk.make(1, 2); HashMap.make(["a", 1]); HashSet.make(1, 2)           // persistent collections
BigDecimal.make(105n, 2); DateTime.now; DateTime.nowUnsafe()            // decimals, time (now is an Effect)
Redacted.make("secret")                                                 // String(x) === "<redacted>"
```

### 3. Bindings and declarations

```ts
// (real) effect v4 docs, Using Generators
const program = Effect.gen(function* () {
  const a = yield* getA              // bind: run an effect, take its value
  const b = yield* getB(a)
  return a + b                       // the effect's success value
})
```

`yield*` is the only binding form; `const`/`let` work as usual inside the generator. The older `Do`-record form:

```ts
// (real) effect v4 docs, Do simulation (abridged)
Effect.Do.pipe(
  Effect.bind("start", () => now),
  Effect.bind("result", () => self),
  Effect.let("elapsed", ({ start }) => Date.now() - start),
  Effect.map(({ result }) => result),
)
```

### 4. Functions

```ts
// (real) effect ai-docs, 01_basics/02_effect-fn.ts (abridged)
export const effectFunction = Effect.fn("effectFunction")(
  function* (n: number): Effect.fn.Return<string, SomeError> {   // optional return annotation
    yield* Effect.logInfo("Received number:", n)
    return yield* new SomeError({ message: "Failed to read the file" })
  },
  Effect.catch((error) => Effect.logError(`An error occurred: ${error}`)),   // trailing pipeline steps
)
```

```ts
// (sketch) function forms
const traced = Effect.fn("name")(function* (x: number) { return x })    // named span
const anon = Effect.fn(function* (x: number) { return x })              // no span name
const fast = Effect.fnUntraced(function* (x: number) { return x })      // no span: hot paths
const plain = (x: number) => Effect.succeed(x)                          // ordinary function returning an effect

// pipe: data-last composition (Pipeable method or free function)
eff.pipe(Effect.map((n) => n + 1), Effect.tap(Effect.log))
pipe(eff, Effect.map((n) => n + 1))                                    // import { pipe } from "effect"
flow(f, g)                                                              // function composition

// dual: every operator is callable data-first or data-last
Effect.map(eff, (n) => n + 1)
Effect.map((n: number) => n + 1)(eff)
```

effect's guidelines say to write `Effect.map((x) => fn(x))`, not `Effect.map(fn)`, because tacit calls can erase generics of overloaded functions. This repo forbids `(x) => Effect.gen(...)` in favour of `Effect.fn`.

### 5. Types

```ts
// (sketch) the main type shapes
Effect.Effect<A, E = never, R = never>       // success, typed failure, requirements
Layer.Layer<ROut, E = never, RIn = never>    // builds ROut from RIn
Stream.Stream<A, E = never, R = never>
Schedule.Schedule<Output, Input = unknown, Error = never, Env = never>
Exit.Exit<A, E>; Cause.Cause<E>; Option.Option<A>; Result.Result<A, E>
Scope.Scope; Fiber.Fiber<A, E>; Ref.Ref<A>; Queue.Queue<A>; Deferred.Deferred<A, E>
Context.Context<Services>

type S = Effect.Success<typeof program>      // extractors
type E = Effect.Error<typeof program>
type R = Effect.Services<typeof program>

type P = typeof Person.Type                  // Schema views
type W = typeof Person.Encoded
interface Person extends Schema.Schema.Type<typeof Person> {}   // the docs' faster-to-check form

type UserId = number & Brand.Brand<"UserId"> // brands
```

### 6. Data type declarations

```ts
// (real) effect ai-docs, 01_effect/03_services/01_service.ts (abridged)
export class Database extends Context.Service<Database, {
  query(sql: string): Effect.Effect<Array<unknown>, DatabaseError>
}>()("myapp/db/Database") {}
```

```ts
// (sketch) the other declaration patterns
const Db = Context.Service<{ query: (s: string) => string }>("Db")      // function-style key
const Flag = Context.Reference<boolean>("app/Flag", { defaultValue: () => false })   // service with a default

class Cache extends Context.Service<Cache>()("app/Cache", {            // service carrying its constructor
  make: Effect.gen(function* () { return { lookup: (k: string) => Effect.succeed(k) } as const }),
}) {}

class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}       // tagged error
class Bad extends Schema.TaggedError<Bad>()("Bad", { field: Schema.String }) {}       // schema-backed error
class Point extends Data.Class<{ x: number; y: number }> {}                          // structural equality
class Person extends Data.TaggedClass("Person")<{ name: string }> {}
class User extends Schema.Class<User>("app/User")({ id: Schema.Int, name: Schema.NonEmptyString }) {
  get upper() { return this.name.toUpperCase() }                     // methods allowed
}
class Evt extends Schema.TaggedClass<Evt>()("Evt", { at: Schema.Date }) {}

type RemoteData = Data.TaggedEnum<{                                    // sum type with constructors
  Loading: {}
  Success: { readonly data: string }
  Failure: { readonly reason: string }
}>
const { $is, $match, Loading, Success, Failure } = Data.taggedEnum<RemoteData>()

const Shape = Schema.Union([                                           // schema sum type
  Schema.TaggedStruct("Circle", { radius: Schema.Finite }),
  Schema.TaggedStruct("Square", { side: Schema.Finite }),
])
const Role = Schema.Literals(["admin", "member"])
const Tags = Schema.Array(Schema.String); const Env = Schema.Record(Schema.String, Schema.String)
const Opt = Schema.Struct({ a: Schema.optionalKey(Schema.String), b: Schema.optional(Schema.Number) })
```

v4 renamed v3's `Context.Tag`/`Context.GenericTag` to `Context.Service` and dropped `Effect.Service`; the installed source has neither old name.

### 7. Patterns

```ts
// (real) effect v4 docs, Pattern Matching (abridged)
const match = Match.type<string | number>().pipe(
  Match.when(Match.number, (n) => `number: ${n}`),
  Match.when(Match.string, (s) => `string: ${s}`),
  Match.exhaustive,                          // type error until every case is handled
)
Match.type<{ age: number }>().pipe(
  Match.when({ age: (age) => age > 18 }, (u) => `Age: ${u.age}`),   // object pattern with predicate
  Match.when({ age: 18 }, () => "You can vote"),                     // literal field pattern
  Match.orElse((u) => `${u.age} is too young`),
)
Match.value(event).pipe(Match.tag("fetch", "success", () => "Ok!"), Match.orElse(() => "?"))
Match.valueTags(event, { fetch: () => 1, success: () => 2 })        // (sketch) record of handlers by _tag
$match(remote, { Loading: () => "…", Success: ({ data }) => data, Failure: ({ reason }) => reason })
Option.match(opt, { onNone: () => 0, onSome: (n) => n })
```

`Match.withReturnType<T>()` must come first in the pipeline.

### 8. Expressions and control flow

```ts
// (sketch) inside Effect.gen, ordinary if/for/while/switch/try work
Effect.gen(function* () {
  for (const id of ids) yield* process(id)
  if (yield* isEnabled) return yield* run
  return yield* Effect.fail(new Disabled())      // `return yield*` keeps narrowing correct after a failure
})

// combinators
Effect.forEach(items, f, { concurrency: 4 })     // map over a collection
Effect.all([a, b, c])                            // tuple; also records: Effect.all({ a, b })
Effect.when(eff, isEnabled)                      // run if an Effect<boolean> is true → Effect<Option<A>>
eff.pipe(Effect.repeat(Schedule.spaced("1 second")))
Effect.forever(tick)
Effect.suspend(() => cond ? a : b)               // unify branch types, re-evaluate per run
Option.gen(function* () { return (yield* maybeName).toUpperCase() })   // the same do-notation for Option
Result.gen(function* () { return yield* parsed })
```

### 9. Operators

No operators. `pipe` (up to 20 functions, typed by overloads) is the composition form; `dual` lets every operator be used data-first or inside `pipe`.

### 10. Errors

```ts
// (sketch)
Effect.fail(new NotFound({ id }))                  // typed failure (in E)
yield* new NotFound({ id })                        // yieldable error: same thing inside gen
Effect.die(new Error("bug"))                       // defect (not in E)
Effect.try({ try: () => JSON.parse(s), catch: (e) => new ParseError({ cause: e }) })
Effect.tryPromise({ try: () => fetch(u), catch: () => new NetworkError() })
Effect.promise(() => p)                            // rejection is a defect

eff.pipe(Effect.catchTag("NotFound", (e) => Effect.succeed(fallback)))
eff.pipe(Effect.catchTags({ NotFound: () => a, Declined: () => b }))
eff.pipe(Effect.catch((e) => recover(e)))          // every typed error (v3 catchAll)
eff.pipe(Effect.catchCause((cause) => …))          // failures, defects and interrupts (v3 catchAllCause)
eff.pipe(Effect.catchDefect(…), Effect.catchIf(pred, …), Effect.catchReason("ApiError", "RateLimit", …))
eff.pipe(Effect.mapError((e) => new Wrapped({ e })), Effect.orDie, Effect.orElseSucceed(() => 0))
eff.pipe(Effect.result)                            // Effect<Result<A, E>>; also Effect.exit, Effect.option
eff.pipe(Effect.retry({ times: 3, schedule: Schedule.exponential("100 millis") }))
eff.pipe(Effect.timeout("2 seconds"))              // adds TimeoutError
eff.pipe(Effect.ensuring(cleanup), Effect.onExit((exit) => log(exit)), Effect.onError(…))   // finally forms
```

### 11. Effects, async and concurrency

```ts
// (sketch)
Effect.runPromise(eff); Effect.runSync(eff); Effect.runFork(eff); Effect.runPromiseExit(eff)
NodeRuntime.runMain(program)                       // @effect/platform-node: SIGINT-aware entry point
Effect.callback<Buffer, Error>((resume) => { … resume(Effect.succeed(data)) })   // v3 Effect.async

const fiber = yield* Effect.forkChild(task)        // supervised child (v3 fork)
yield* Effect.forkDetach(daemon); yield* Effect.forkScoped(t); yield* Effect.forkIn(t, scope)
yield* Fiber.join(fiber); yield* Fiber.await(fiber); yield* Fiber.interrupt(fiber)
Effect.race(a, b); Effect.raceAll([a, b]); Effect.raceFirst(a, b)
Effect.all(tasks, { concurrency: "unbounded" }); Effect.zip(a, b, { concurrent: true })
Effect.uninterruptible(eff); Effect.onInterrupt(() => Console.log("cleanup"))

Effect.scoped(Effect.gen(function* () {            // resource scope
  const h = yield* Effect.acquireRelease(open, (h, exit) => h.close)
  yield* Effect.addFinalizer((exit) => Console.log(exit._tag))
}))
Effect.acquireUseRelease(open, use, close)

const ref = yield* Ref.make(0); yield* Ref.update(ref, (n) => n + 1)
const q = yield* Queue.bounded<number>(16); yield* Queue.offer(q, 1); yield* Queue.take(q)
const d = yield* Deferred.make<number>(); yield* Deferred.succeed(d, 1)
yield* Effect.tx(Effect.gen(function* () { yield* TxRef.set(r1, 10) }))   // STM transaction
```

### 12. Ownership and memory syntax

None beyond Part I. `Scope` in `R` and `acquireRelease` release resources; `RcRef`/`RcMap` and Layer memo entries are run-time reference counts ([memory](memory.md#layers-are-reference-counted)).

### 13. Modules and visibility

```ts
// (sketch)
import { Effect, Layer, Schema } from "effect"          // named imports from the barrel
import * as Effect from "effect/Effect"                 // namespace import per module (this repo's lint prefers it)
import * as HttpClient from "effect/http/HttpClient"    // sub-areas live under effect/<area>/ (src/http/HttpClient.ts)
import { NodeRuntime } from "@effect/platform-node"
```

Services: the string key is the identity, so two classes with one key are one service. Layers are exported as top-level `<Service>Live` constants in this repo (static Layers on the class defeat tree shaking).

### 14. Metaprogramming syntax

```ts
// (sketch) Schema as reified types, annotations as interpreter hooks
const Username = Schema.String.check(Schema.isMinLength(3), Schema.isPattern(/^[a-z0-9_]+$/u))
  .annotate({ identifier: "Username", description: "lowercase handle" })
Schema.toJsonSchemaDocument(Username)
Schema.toCodecJson(Event)                              // canonical JSON codec
Arbitrary.schema(Username)                             // generator for property tests
Schema.toEquivalence(Person)
Schema.declare((u: unknown): u is File => u instanceof File, { identifier: "File" })   // opaque type
Schema.decodeTo(Schema.Boolean, SchemaTransformation.transform({ decode: (s) => s === "on", encode: (b) => (b ? "on" : "off") }))
import "effect/schema/SchemaJITCompiler/enable"        // JIT compiler via new Function
const lens = Optic.id<Person>().key("name")            // optics derived from types
```

### 15. Specification and proof syntax

No proofs. The nearest forms are run-time: Schema checks (`Schema.isGreaterThan(0)`), `Brand.make(predicate)` (throws), `Match.exhaustive` (a compile-time totality check), and property tests:

```ts
// (real) effect ai-docs, 09_testing/10_effect-tests.ts (abridged)
it.effect.prop("reversing twice is identity", [Schema.String], ([value]) =>
  Effect.gen(function* () {
    assert.strictEqual(value.split("").reverse().reverse().join(""), value)
  }))
```

### 16. Foreign interface

`Effect.promise`, `Effect.tryPromise`, `Effect.callback` (callback APIs, with an `AbortSignal`), `Effect.sync`/`Effect.try`, and `ManagedRuntime.make(layer).runPromise(eff)` to call effect from non-effect code.

### 17. Language-specific forms

```ts
// (sketch) schedules, streams, config, observability
Schedule.exponential("250 millis").pipe(Schedule.upTo({ times: 5 }))
Schedule.max([Schedule.exponential("250 millis"), Schedule.spaced("1 second")])
Stream.make(1, 2, 3).pipe(Stream.mapEffect(fetchUrl, { concurrency: 2 }), Stream.runCollect)
Stream.paginate(0, (cursor) => fetchPage(cursor))
const AppConfig = Config.all({ host: Config.NonEmptyString("HOST"), port: Config.Port("PORT").pipe(Config.withDefault(8080)) })
Effect.log("msg").pipe(Effect.annotateLogs("k", "v"), Effect.withSpan("span"))
Workflow.make("Greet", { payload: { name: Schema.String }, success: Schema.String, idempotencyKey: ({ name }) => name })   // effect/workflow (unstable)
```

### 18. A complete file

```ts
// (sketch) orders.ts, effect v4
import { Context, Effect, Layer, Schedule, Schema } from "effect"

export class Order extends Schema.Class<Order>("shop/Order")({
  id: Schema.String,
  cents: Schema.Int.check(Schema.isGreaterThan(0)),
  status: Schema.Literals(["open", "paid", "cancelled"]),
}) {}

export class OrderNotFound extends Schema.TaggedError<OrderNotFound>()("OrderNotFound", { id: Schema.String }) {}
export class PaymentFailed extends Schema.TaggedError<PaymentFailed>()("PaymentFailed", { retryable: Schema.Boolean }) {}

export class Orders extends Context.Service<Orders, {
  readonly get: (id: string) => Effect.Effect<Order, OrderNotFound>
  readonly save: (o: Order) => Effect.Effect<void>
}>()("shop/Orders") {}

export class Gateway extends Context.Service<Gateway, {
  readonly charge: (cents: number) => Effect.Effect<string, PaymentFailed>
}>()("shop/Gateway") {}

export const pay = Effect.fn("pay")(function* (id: string) {
  const orders = yield* Orders
  const gateway = yield* Gateway
  const order = yield* orders.get(id)
  if (order.status !== "open") return { id, receipt: undefined, skipped: order.status } as const
  const receipt = yield* gateway.charge(order.cents).pipe(
    Effect.retry({ times: 3, schedule: Schedule.exponential("100 millis"), while: (e) => e.retryable }),
  )
  yield* orders.save(new Order({ ...order, status: "paid" }))
  yield* Effect.logInfo("paid", id)
  return { id, receipt, skipped: undefined } as const
})
// (id: string) => Effect<{...}, OrderNotFound | PaymentFailed, Orders | Gateway>

export const OrdersMemory = Layer.effect(Orders, Effect.gen(function* () {
  const store = new Map<string, Order>()
  return {
    get: (id) => Effect.suspend(() => {
      const o = store.get(id)
      return o ? Effect.succeed(o) : Effect.fail(new OrderNotFound({ id }))
    }),
    save: (o) => Effect.sync(() => void store.set(o.id, o)),
  }
}))

export const payAll = (ids: ReadonlyArray<string>) =>
  Effect.forEach(ids, (id) => pay(id).pipe(
    Effect.catchTag("OrderNotFound", () => Effect.succeed({ id, receipt: undefined, skipped: "missing" as const })),
  ), { concurrency: 4 })
// Effect<Array<…>, PaymentFailed, Orders | Gateway>
```

### 19. Syntax that changed recently or is unstable

| v3 | v4 |
| --- | --- |
| `Context.Tag`, `Context.GenericTag`, `Effect.Tag`, `Effect.Service` | `Context.Service` (class or function form), `Context.Reference` |
| `Either` (`Left`/`Right`) | `Result` (`Success`/`Failure`) |
| `Effect.catchAll`, `catchAllCause` | `Effect.catch`, `catchCause` |
| `Effect.async` | `Effect.callback` |
| `Effect.fork` | `Effect.forkChild` (plus `forkDetach`, `forkScoped`, `forkIn`) |
| Streams of `Chunk` | Streams of `NonEmptyReadonlyArray` |
| `@effect/schema` | `effect/Schema` with `.check(...)` filters and `decodeTo` transformations |

Each v3 name in the left column is absent from `effect@4.2.0/src/Effect.ts` or `Context.ts`; the mapping comes from the v4 docs and source. `effect/workflow` and `effect/cluster` are `@stability unstable`; `Arbitrary` property testing is unstable.

---

## Sources

- TypeScript handbook and reference (Everyday Types, Narrowing, Object Types, Classes, Modules, Generics, Creating Types from Types, JSX, Decorators, Enums, Namespaces, Declaration Merging, Triple-Slash Directives, Utility Types), from <https://www.typescriptlang.org/docs/>; see [assessment](assessment.md#sources) for the read list.
- Release notes: [5.9](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-9.html) (`import defer`, fetched 2026-12-20), [6.0](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html) (deprecations, fetched 2026-12-20), and 3.7–5.8 for the version of each form.
- TypeScript 7.1 RC: secondary write-ups only ([daily.dev](https://daily.dev/posts/announcing-typescript-7-1-rc-r165pk5z0), [vinish.dev](https://vinish.dev/typescript-7-1-rc-released-content-mappers-new-api), [codeworlds](https://www.codeworlds.com/en/collections/news/typescript-7-1-rc-import-attributes-content-mappers-2026-12-04)); the official post was not read, so `import source` and ambient import attributes are marked unverified.
- Compiler source, `node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/lib/typescript.js`: `textToKeywordObj` and the `SyntaxKind` reserved/strict/contextual ranges (keyword lists), `getBinaryOperatorPrecedence` and `OperatorPrecedence` (operator table), `parseType`, `parseUnionTypeOrHigher`, `parseIntersectionTypeOrHigher`, `parseTypeOperatorOrHigher` (type precedence).
- [ECMA-262](https://tc39.es/ecma262/) for literals, ASI, `using`; MDN for operator precedence below the binary levels.
- effect source, `node_modules/.pnpm/effect@4.2.0/node_modules/effect/`: `src/Effect.ts` (export names: `fn`, `fnUntraced`, `catch`, `catchTags`, `callback`, `forkChild`, `let`, absence of `catchAll`/`async`/`fork`/`either`), `src/Context.ts` (`Service`, `Reference`), `src/Layer.ts` (`succeed`, `effect`, `mergeAll`, `provide`), `src/Schema.ts` (`Class`, `TaggedClass`, `TaggedError`, `Struct`, `Union`, `Literals`, `optionalKey`, `SchemaError`), `src/Match.ts`, `src/Ref.ts`, `src/Schedule.ts`; `ai-docs/src/01_effect/{01_basics,02_schema,03_services,04_errors}`, `ai-docs/src/09_testing/10_effect-tests.ts`.
- effect v4 guides at <https://effect.website/docs/v4/> as summarized on [effects](effects.md#sources) and [metaprogramming](metaprogramming.md#sources).

Not verified: every **(sketch)** block (nothing was compiled); the 7.1 RC forms (`import source`, attributes on ambient wildcard modules); the precise `Match.valueTags` call shape; the `effect/http/HttpClient` subpath is inferred from `src/http/HttpClient.ts`, not from `package.json` exports.
