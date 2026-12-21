# Wing: syntax

Describes Wing as implemented by `winglang` 0.85.51 (npm, 2026-08-31) and repository `main` at `bedcb17` (2026-10-07), the latest code as of 2026-12-20.
Checked against the tree-sitter grammar [`packages/@winglang/tree-sitter-wing/grammar.js`](https://github.com/winglang/wing/blob/main/packages/@winglang/tree-sitter-wing/grammar.js), the parser [`wingc/src/parser.rs`](https://github.com/winglang/wing/blob/main/packages/@winglang/wingc/src/parser.rs) and the [Language Reference](https://www.winglang.io/docs/api/language-reference) (`docs/api/05-language-reference.md`; the website copy matches the repository). Where the reference and the grammar disagree, the grammar and parser win and the difference is stated.

Blocks are **(real)** (copied from the reference, the "Wing by example" pages or `tests/valid/*.test.w`; path given) or **(sketch)** (composed here from documented forms, not compiled). Nothing was built or run. For what the phase rules mean and why, see [phases](phases.md); for the tour, [overview](overview.md).

---

## 1. Lexical structure

### Comments

```wing
// line comment
/* block comment,
   may span lines (no nesting) */
/// doc comment: attaches to the next class, struct, interface, enum, field or method,
/// and feeds hover text, `wing docs` and (since #7190) struct schema descriptions
```

**(real)** grammar: `comment` is `//` followed by a non-`/` character, or `/* … */`; `doc` is `///` to end of line. Doc comments are used in `tests/valid/class.test.w` (`/// Class documentation`).

### Identifiers and naming

```text
identifier: /([A-Za-z_$][A-Za-z_$0-9]*|[A-Z][A-Z0-9_]*)/      (real, grammar.js)
```

ASCII letters, digits, `_` and `$`; no Unicode identifiers. Conventions from reference §1.10 and §3.8 (not enforced): `PascalCase` for classes, structs, interfaces and enums; interfaces start with `I`; enum members `ALL_CAPS`; members `camelCase`. A member may not share the PascalCase spelling of its declaring type.

### Whitespace, semicolons and blocks

```wing
let x = 1;                  // every statement ends with `;`
if x > 0 { log("pos"); }    // braces are required; parentheses around conditions are optional
if (x > 0) { log("pos"); }  // also fine: any expression may be parenthesized
let f = () => { return 1; };  // a closure assigned with `let` still needs the trailing `;`
```

Wing is not indentation-sensitive. The grammar has external tokens `AUTOMATIC_SEMICOLON` and `AUTOMATIC_BLOCK` (adapted from tree-sitter-javascript's ASI scanner), but the parser reports each one as an error (`Expected ';'`, `Expected block`): they exist so the language server can recover from incomplete code, not to make semicolons optional (`parser.rs` `report_unhandled_errors`). Statements at the top level of a file are allowed only in entrypoints (`main.w`, `*.main.w`, `*.test.w`).

### Keywords

Keywords and fixed tokens in the grammar (**real**, collected from `grammar.js`):

```text
statements   bring as let var if else for in while break continue return throw
             try catch finally test lift super
declarations struct enum class interface extends impl new static extern
modifiers    pub protected internal inflight unphased
expressions  new as in nil true false await defer this
types        num str bool void any duration datetime regex bytes
             Array Set Map MutArray MutSet MutMap Promise Json MutJson
intrinsics   @type  (and any @name; only @dirname @filename @app @target are known)
```

Parsed but rejected by the parser as "not supported yet" (`UNIMPLEMENTED_GRAMMARS` in `parser.rs`): `any` (#434), `Promise` (#529), `internal` (#4156), `await` and `defer` expressions (#116). `unphased` parses and every use is rejected (#435).

Reserved words that cannot be used as identifiers (**real**, `RESERVED_WORDS` in `parser.rs`): the JavaScript reserved words

```text
abstract arguments await boolean break byte case catch char class const continue debugger
default delete do double else enum eval export extends false final finally float for function
goto if implements import in instanceof int interface is let long native new null package
private protected pub internal return short static super switch synchronized this throw throws
transient true try typeof var void volatile while with yield
```

plus the Wing-specific

```text
struct as nil test inflight preflight any num str duration datetime regex bytes bool
Json MutJson Map MutMap Set MutSet Array MutArray
```

plus the Node globals the emitted code uses: `require module process Object`. `preflight` is reserved but is not a keyword: preflight is the unmarked default.

---

## 2. Literals

### Numbers

```wing
let a = 42;              // num: every number is an IEEE-754 double
let b = 23.6;            // a decimal needs digits on both sides of `.`
let price = 0012.34;     // leading zeros allowed
let twentyThousand = 20_000;
let aBitMore = 20_000.000_1;
let neg = -5;            // unary minus, not part of the literal
```

**(real)** reference §1.1.1. Grammar: `_integer: /\d[\d_]*/`, `_decimal: /\d[\d_]*\.\d[\d_]*/`. There are no hex, octal or binary literals, no exponent notation (`1e3`), no numeric suffixes, and no separate integer type.

### Durations

```wing
let t1 = 500ms;    // milliseconds
let t2 = 2s;       // seconds
let t3 = 1m;       // minutes
let t4 = 3h;       // hours
let t5 = 0.5m;     // fractional values allowed (30 seconds)
let t6 = 1d;       // days
let t7 = 1mo;      // months  (= 2,628,000 s, about 30.4 days)
let t8 = 1y;       // years   (= 365 days)
```

**(sketch)**. The reference documents only `m`, `s`, `h`; the grammar and parser (`build_duration`) also accept `ms`, `d`, `mo`, `y`, which compile to `duration.fromSeconds(n)`. `duration` values expose `.milliseconds`, `.seconds`, `.minutes`, `.hours`, `.days`, `.months`, `.years`; `duration.fromHours(1)` and similar build them from numbers (`docs/by-example/37-duration.md`).

### Strings

```wing
let name = "World";
let s = "Hello, {name}!";            // interpolation: any expression in { }
let t = "sum: {1 + 2}, len: {s.length}";
let braces = "literal \{ brace";     // escape `{` with a backslash
let q = "say \"hi\"\n\ttabbed";      // \" \\ \n \t \r and the other single-char escapes
let oct = "\101";                    // octal escape, 1-3 digits
let hex = "\x41";                    // \xHH
let u1 = "A";                   // \uHHHH
let u2 = "\u{1F600}";                // \u{…}
let multi = "line one
line two";                           // every string form may span lines
let raw = #"a non { { {interpolated } } } strin{ g }";   // `#"…"`: no interpolation
```

**(sketch)**; `raw` is **(real)** from `tests/valid/expressions_string_interpolation.test.w`. Grammar: `string` is `"` + fragments + `_escape_sequence` + `template_substitution` (`{ expression }`) + `"`; `non_interpolated_string` is `#"` … `"` and still processes escapes. The reference documents only `"…"`; `#"…"` is grammar and tests only. Strings are UTF-16 JS strings. There is no character type and no regex literal (use `regex.compile("p([a-z]+)ch")`).

### Booleans, nil, void

```wing
let yes = true;
let no = false;
let nothing: num? = nil;   // `nil` inhabits only optional types
```

`void` is a return type only; there is no unit value to write.

### Collections

```wing
let arr  = [1, 2, 3];                    // Array<num>, inferred, immutable
let arrT = Array<str>["a", "b"];         // explicitly typed
let marr = MutArray<num>[1, 2, 3];       // mutable array
let empty = Array<num>[];

let m    = {"a" => 1, "b" => 2};         // Map<num>; keys are always str expressions
let mT   = Map<str>{"a" => "hi"};
let mm   = MutMap<num>{};                // mutable map

let st   = Set<num>[1, 2, 3];            // sets use [ ] with a Set type prefix
let mst  = MutSet<num>[1, 2, 3];
let trailing = [1, 2, 3,];               // trailing commas allowed everywhere commaSep is used
```

**(real)** reference §1.1.2 (first six forms). An unprefixed `{}` is ambiguous; the grammar resolves it as a `Json` map literal first, then a `Map` literal (`precedences` in `grammar.js`). There are no tuple, record or range values: `a..b` exists only in `for` (section 8).

### Json literals

```wing
let jsonString = Json "hello";
let jsonNumber = Json 123;
let jsonBool   = Json true;
let jsonArray  = Json [1, 2, 3];
let jsonObj    = Json { boom: 123 };
let jsonMut    = MutJson {
  hello: 123,
  world: [1, "cat", 3],          // heterogenous arrays allowed inside Json
  "boom boom": { hello: 1233 },  // string keys for non-identifier names
};
let implicit = { boom: 123, bam: [4, 5, 6] };   // `Json` may be omitted for object literals
let boom = 123;
let bam = [4, 5, 6];
let punned = { boom, bam };                     // punning: key = variable name
```

**(real)** reference §1.1.4.1. Grammar: `json_literal` is `Json`/`MutJson` followed by any expression, or a bare `json_map_literal` whose members are `ident`, `ident: expr` or `"string": expr`.

### Struct literals

```wing
struct MyData { someNum: num; someStr: str; opt: bool?; }

let d1 = MyData { someNum: 1, someStr: "s" };   // optional fields may be omitted
let someNum = 1;
let someStr = "string cheese";
let d2 = MyData { someNum, someStr };           // punning
```

**(real)** reference §3.1.

### Bytes, datetimes, regexes

No literal syntax; built by static functions.

```wing
let b1 = bytes.fromString("hello");
let b2 = bytes.fromBase64("aGVsbG8=");
let b3 = bytes.fromHex("68656c6c6f");
let b4 = bytes.fromRaw([104, 101, 108, 108, 111]);
let now = datetime.utcNow();
let t = datetime.fromIso("2023-02-09T06:20:17.573Z");
let r = regex.compile("p([a-z]+)ch");
```

**(sketch)** from reference §1.14 (`bytes`, since 2024-09, #7122), §1.1.6 and `docs/by-example/22-regex.md`. The reference also documents `mutbytes`; it is listed on the same page's roadmap (#7144) and is not in the grammar's builtin types, so treat it as unimplemented.

---

## 3. Bindings and declarations

```wing
let n = 10;                  // immutable binding, type inferred
let s: str = "hello";        // annotated
s = "world";                 // error: Variable is not reassignable
let var count = 0;           // reassignable
count = count + 1;
count += 5;                  // compound assignment: only += and -= exist
count -= 2;
let maybe: num? = nil;       // optional binding
```

**(real)** reference §3.5, §1.6. Grammar:

```text
variable_definition_statement: "let" ["var"] identifier [":" type] "=" expression ";"
variable_assignment_statement: lvalue ("=" | "+=" | "-=") expression ";"
```

Assignment is a statement, never an expression (`let x = y = 1` is invalid). The reference's §6.4 sentence "Arithmetic assignment operators are not supported" predates `+=`/`-=`, which the grammar and §1.6 both have. The lvalue may be a name, a member (`this.x`) or an index (`arr[0]`, `arr[1] += 3.5` on a `MutArray`).

There are no constants beyond `let`, no `const`, no destructuring of any kind, and no module-level `pub let`. Scoping is lexical, per block. Shadowing an outer name in an inner block is allowed; using a name in an inflight scope before a later declaration shadows it is an error (`Cannot access "y" because it is shadowed by another symbol with the same name`, `invalid.ts.snap`).

---

## 4. Functions

Wing has no named function declaration statement: functions are closures bound with `let`, or methods of classes.

### Closures

```wing
let add = (a: num, b: num): num => { return a + b; };   // preflight closure
let log2 = (a: num, b: num) => { log("{a + b}"); };     // return type optional on closures
let h = inflight (msg: str): void => { log(msg); };    // inflight closure
let noArgs = () => { return 1; };
```

**(real)** reference §3.6.1. Grammar: `closure: ["inflight" | "unphased"] parameter_list [":" type] "=>" block`. The body is always a block; there is no expression-bodied form (`x => x + 1` is not Wing). A closure defined inside an inflight scope is inflight without the keyword (`docs/by-example/14-functions.md`).

### Parameters

```wing
let f1 = (x: num, by: num?): num => { return x + (by ?? 1); };   // optional parameter
f1(88);
f1(88, 2);

let f2 = (arg1: num, var arg2: num) => {                          // reassignable parameter
  if arg2 > 100 { arg2 = 100; }
};

let f3 = (x: num, ...args: Array<num>) => {                       // variadic, must be Array<T>, last
  log("{x + args.length}");
};
f3(4, 8, 15, 16, 23, 42);

struct Options { prefix: str?; delim: str; }
let join = (a: Array<str>, opts: Options): str => {               // last param a struct:
  return (opts.prefix ?? "") + a.join(opts.delim);                //   callers may pass its fields
};
log(join(["hello", "world"], delim: ", "));                       //   as named arguments
```

**(real)** reference §1.7.1.4, §1.6, §3.6.3, `docs/by-example/12-structs.md`. Rules: non-optional parameters may not follow optional ones; keyword arguments are only "struct expansion" of a final struct parameter (order free, required fields must all be given); there are no default values (#3121), no named arguments for ordinary parameters, and no overloading (#3123). Closure parameter types may be omitted when an expected type is known (`api.get("/x", inflight (req) => {…})`); method parameter and return types may not.

### Returns, recursion, calls

```wing
let fact = (n: num): num => {
  if n == 0 { return 1; }
  return n * fact(n - 1);        // a closure may refer to its own binding
};
let f = (): void => { return; }; // bare return
log(fact(7));
```

**(real)** `docs/by-example/17-recursion.md`. There is no partial application, no pipeline operator, and operators are not functions. Functions are first-class values with types such as `(num): num` (section 5).

### Methods

```wing
class MyClass {
  myMethod() {}                       // return type defaults to void
  myMethod2(): void {}
  myMethod4(): str { return "hi!"; }
  static helper(x: num): num { return x; }
  inflight run(): void {}
}
```

**(real)** reference §2.4, §3.2.

---

## 5. Types

### Annotations and primitives

```wing
let n: num = 1;          // IEEE double
let s: str = "a";        // UTF-16 string
let b: bool = true;
let d: duration = 1m;
let t: datetime = datetime.utcNow();
let r: regex = regex.compile("x");
let by: bytes = bytes.fromString("x");
let j: Json = Json { a: 1 };
let mj: MutJson = MutJson {};
// void: return types only.  any: reserved, rejected (#434)
```

Grammar `builtin_type`: `num bool any str void duration datetime regex bytes`. `Json`/`MutJson` are separate container types.

### Containers

```wing
let a: Array<num> = [1];        let ma: MutArray<num> = MutArray<num>[];
let m: Map<str> = {"k" => "v"}; let mm: MutMap<str> = MutMap<str>{};
let st: Set<num> = Set<num>[];  let ms: MutSet<num> = MutSet<num>[];
```

Exactly one type argument; `Map<T>` keys are always `str`. `Mut*` and immutable versions are distinct types (assigning one to the other is an error) and both are covariant in the element type ([type-system](type-system.md#2-containers)). `Promise<T>` parses and is rejected (#529).

### Optionals

```wing
let x: num? = nil;
let f: ((str): num)? = nil;     // an optional function
let g: (str): num? = (s: str): num? => { return nil; };   // a function returning num?
let p: (num) = 1;               // any type may be parenthesized
```

**(real)** forms from reference §1.7. Grammar: `optional: type "?"`, `_parenthesized_type: "(" type ")"`.

### Function types

```wing
let cb1: (num): void = (x: num) => {};
let cb2: inflight (num, str): void = inflight (x: num, s: str) => {};
let hof: ((num): void): (str): void = (f: (num): void): (str): void => {
  return (s: str) => {};
};
```

Grammar: `function_type: ["inflight" | "unphased"] "(" type, … ")" ":" type`. The return type is required in a function type. Parameter names do not appear in the type (the type printer shows them, `preflight (n: num): num`, in error messages). A function's phase is part of its type, so `(num): num` and `inflight (num): num` are different types.

### Named and qualified types

```wing
let q: cloud.Queue = new cloud.Queue();      // module-qualified type
let h: std.IInflightHost? = nil;             // std is always in scope, also unqualified
```

Grammar `custom_type: identifier ("." identifier)*`.

### What does not exist

No user-declared generics (#104), type aliases, newtypes, unions, intersections, literal types, tuples, kinds or type-level operators. `unsafeCast(x)` is the only way to change a type (section 14). See [type-system §11](type-system.md#11-what-the-type-system-lacks).

---

## 6. Data type declarations

All of `struct`, `enum`, `interface` and top-level `class` may carry `pub` (exported from the file) and are allowed only at the top level of a file (classes may also be nested in methods and blocks).

### Structs

```wing
struct MyDataModel1 { field1: num; field2: str; }
struct MyDataModel2 { field3: num; field4: bool?; }
struct MyDataModel3 extends MyDataModel1, MyDataModel2 {   // multiple inheritance
  field5: str;
}
pub struct Exported { a: str; }
```

**(real)** reference §3.1. Fields are immutable and always public; no methods, no modifiers, no defaults. Field types are limited to primitives, structs, preflight classes and containers of those. Every struct has compiler-generated statics: `S.fromJson(j)`, `S.tryFromJson(j)`, `S.parseJson(s)`, `S.tryParseJson(s)`, `S.fromJson(j, unsafe: true)`, `S.schema()` ([metaprogramming §2](metaprogramming.md#2-derived-structural-types-struct--json-schema)).

### Enums

```wing
enum SomeEnum { ONE, TWO, THREE }
enum MyFoo {
  A,
  B,
  C,          // trailing comma allowed
}
let x = MyFoo.B;
```

**(real)** reference §3.8. C-style named constants only: no payloads, no explicit values, no methods (#977 for algebraic data types).

### Classes

```wing
class Foo {
  x: num;                       // private by default
  pub y: str;                   // visible everywhere
  protected z: bool;            // visible to subclasses
  var counter: num;             // reassignable field
  pub var name: str?;

  new(x: num) {                 // constructor; at most one per phase
    this.x = x;                 // every field must be initialized here
    this.y = "y";
    this.z = true;
    this.counter = 0;
    this.name = nil;            // optionals too
  }

  pub method(): num { return this.x; }
  protected helper() {}
  pub static create(): Foo { return new Foo(1); }
}

class Boo extends Foo impl IGreeter {   // single inheritance, many interfaces
  new() {
    super(1);                   // `this.` before `super(…)` is an error
  }
  pub greet(): str { return "hi"; }     // interface members must be `pub`
  pub method(): num {
    return super.method() + 1;  // super.method() call
  }
}
```

**(sketch)** from reference §1.5, §3.2. Class modifiers: `pub`, `internal` (rejected), `inflight`. Field modifiers: `pub`/`protected`/`internal`, `static` (rejected for fields, #1668), `inflight`, `var`. Method modifiers: `extern "<path>"`, `pub`/`protected`, `static`, `inflight`. Statics are called through the class name and are not inherited. Overrides may only widen access (`protected` → `pub`). The grammar accepts a field initializer (`x: num = 1;`), but the parser drops it: fields must still be assigned in `new` (`build_class_field`, unverified at run time).

### Preflight classes with inflight members, inflight classes

```wing
class Store {                       // top level: a preflight class (a construct)
  field1: num;                      // preflight field
  inflight field6: num;             // inflight field
  inflight var hits: num;           // reassignable inflight field
  new() { this.field1 = 1; }                        // preflight constructor
  inflight new() { this.field6 = 123; this.hits = 0; }   // inflight constructor, once per client
  foo1(arg: num): num { return arg; }               // preflight method
  inflight foo2(arg: num): num { return arg; }      // inflight method
  pub static inflight util(): str { return "x"; }   // static inflight method
}

inflight class Person {             // an inflight class: only usable in inflight code
  pub name: str;                    // members are implicitly inflight
  new(name: str) { this.name = name; }
}
```

**(sketch)** from reference §3.3 and `tests/valid/static_members.test.w`. A field and a method may not have the same name in two phases. See [phases §2](phases.md#2-phase-modifiers).

### Interfaces

```wing
interface IMyInterface1 {
  method1(x: num): str;             // preflight
  inflight method3(): void;         // inflight
}
inflight interface IMyInterface2 {  // every member inflight
  method2(): str;
}
interface I3 extends IMyInterface1, IMyInterface2 {}

class MyResource impl IMyInterface1, IMyInterface2 {
  pub method1(x: num): str { return "sample: {x}"; }
  pub inflight method3(): void { }
  pub inflight method2(): str { return "x"; }
}
```

**(real)** reference §3.4, abridged; `extends` from `tests/valid/interface.test.w`. Methods only (no fields), always public, return types required, no default implementations. An implementing method may drop trailing parameters (§1.7.1.4). Interfaces are nominal, except that any class with an inflight `handle` method satisfies a matching inflight function type or single-method interface.

### Construct instantiation

```wing
let a = new Foo(1);                            // default id = type name, default scope = this
let b = new Foo(2) as "custom-id";             // explicit construct id (any str expression)
let c = new Foo(3) as "id-{n}" in someScope;   // explicit id and parent scope
let q = new cloud.Queue(timeout: 2m);          // struct expansion of the props struct
```

**(real)** reference §3.3. Grammar: `new_expression: "new" type [argument_list] ["as" expr] ["in" expr]`. Two preflight objects of one type in one scope must have distinct ids. `as`/`in` mean nothing for inflight classes.

No deriving, traits, type classes, objects/singletons or modules-as-types.

---

## 7. Patterns

Wing has no pattern matching: no `match`/`switch`, no destructuring, no or-patterns, guards or type tests. The forms that bind names from a value are these:

```wing
if let address = person.address { log(address); }     // unwrap an optional
if let var z = maybeNum { z = z + 1; }                // unwrap into a reassignable binding
for item in items { log("{item}"); }                  // bind each element
catch e { log(e); }                                   // bind the error message (a str)
let d = MyData { someNum, someStr };                  // punning builds, it does not destructure
```

Type dispatch on `Json` is done with `tryAs*` and `if let … else if let`:

```wing
if let y = json_obj.tryAsBool() {
  assert(y == true || y == false);
} else if let y = json_obj.tryAsNum() {
  assert(y + 0 == y);
} else if let y = json_obj.tryAsStr() {
  assert(y.length >= 0);
} else {
  something_else = true;
}
```

**(real)** `tests/valid/optionals.test.w`. Reflection on types (`@type(T).asStruct()`) is the nearest thing to a type test, and is preflight-only (section 14).

---

## 8. Expressions and control flow

### if / else if / else

```wing
if x == 2 {
  log("x is 2");
} else if y != "sample" {
  log("y is not sample");
} else {
  log("x is 1 and y is sample");
}
```

**(real)** reference §2.5. `if` is a statement, not an expression; there is no ternary operator (§6.4) and no `if` expression. Braces are mandatory.

### if let

```wing
if let n = name {
  assert(n.first == "John");
} else if let m = other {          // else-if-let and plain else-if may be mixed
  log(m);
} else if x > 0 {
  log("x");
} else {
  log("none");
}
```

**(sketch)** from the grammar's `if_let_statement` and `tests/valid/optionals.test.w`. One binding per `if let`; no compound conditions (§1.7.3).

### for … in

```wing
for item in [1, 2, 3] { log("{item}"); }        // arrays
for item in Set<num>[1, 2, 3] { log("{item}"); }  // sets
for k in myMap.keys() { log(k); }               // maps via keys()/values()/entries()
for i in 0..100 { }                             // 0 to 99: end-exclusive
for i in 0..=2 { }                              // 0, 1, 2: end-inclusive
for i in 2..0 { }                               // 2, 1: descending when start > end
for i in 0..-2 { }                              // 0, -1
```

**(real)** forms from reference §2.6 and `tests/valid/for_loop.test.w`. Grammar: `for_in_loop: "for" identifier "in" (expression | start ".." ["="] end) block`. Ranges exist only here; `..=` is grammar-and-tests only (not in the reference). The loop variable is a fresh binding per iteration. There is no C-style `for`, no index variable form, no `loop`, no labels.

### while, break, continue

```wing
let var i = 0;
while i < 100 {
  i = i + 1;
  if i == 20 { break; }
  if i % 2 == 0 { continue; }
  log("{i}");
}
```

**(real)** `docs/by-example/07-while.md`. No `do … while`.

### Blocks, returns, misc

```wing
;                         // empty statement
return;                   // inside a function or method
return value;
```

A bare `{ … }` block is not a statement in the grammar (blocks belong to `if`, loops, `try`, `test`, `lift`, closures and members).

There are no comprehensions, no `with`/`let … in`, no do-notation and no pipelines. Statements, not expressions, carry control flow; blocks have no value.

### Optional expressions

```wing
let address: str = person.address ?? "Planet Earth";   // unwrap-or-default
let ip: str? = options.networking?.ipAddress;          // optional chaining with ?.
let y = x!;                                            // unwrap or throw
let defined = x != nil;                                // test for a value
```

**(real)** reference §1.7. The reference also documents a postfix test `x?` (`assert(david.address? == false)`), but no such production exists in the grammar at `bedcb17` (only `T?` in types, `?.`, `??` and `!`), and no test in `tests/valid` uses it; write `x != nil`. Roadmap, not implemented: `x ?? throw(…)` and `x ??= v` (#2103).

### Calls, members, indexing

```wing
obj.method(1, 2, key: "v");   // positional then keyword (struct-expansion) arguments
obj?.method();                // `?.` works on any member access
Foo.staticMethod();
arr[0];  arr[-1];             // negative indices count from the end; out of bounds throws
m["key"];                     // Map, Json (num or str index), str (num index)
arr[0] = 42;                  // index assignment on Mut* containers
```

**(real)** reference §1.1.7.

---

## 9. Operators

Complete table, tightest first (**real**, `PREC` and `binary_expression` in `grammar.js`):

| Precedence | Operator | Meaning | Assoc. |
| --- | --- | --- | --- |
| 180 | `x!` | unwrap optional or throw | right |
| 170 | `f(…)` | call | left |
| 160 | `.`  `?.` | member, optional member | — |
| 150 | `x[i]` | index | right |
| 140 | `**` | power | left |
| 120 | `-x`  `!x` | negation, logical not | — |
| 110 | `*`  `/`  `\`  `%` | multiply, divide, floor divide, modulo | left |
| 100 | `+`  `-` | add (also string concatenation), subtract | left |
| 80 | `??` | unwrap-or | right |
| 70 | `<`  `<=`  `>`  `>=` | comparison | left |
| 60 | `==`  `!=` | typed equality | left |
| 20 | `&&` | short-circuit and | left |
| 10 | `\|\|` | short-circuit or | left |

Statements only: `=`, `+=`, `-=`. Not operators: `?:`, `++`/`--` (the grammar parses `--x` so the compiler can reject it), bitwise `& | ^ << >> >>>` (commented out in the grammar), `in`, `instanceof`, `typeof`.

Two places where the reference's §6.4.4 table differs from the grammar: the reference puts `!` below the comparisons (the grammar binds it tighter, like JavaScript), and it omits `??`, which binds **tighter than comparisons**:

```wing
let x: num? = 4;
assert(x ?? 5 == 4);     // parses as (x ?? 5) == 4
```

**(real)** `tests/valid/optionals.test.w`. `==` refuses operands of different types at compile time (`1 == "1"` is an error); strings, numbers, collections, structs and `Json` compare by value, class instances and functions by reference (§6.1). There are no user-defined operators and no overloading.

---

## 10. Errors

```wing
throw "Username must be at least 3 characters long.";   // payload must be a str
throw("parenthesized also works");                        // just a parenthesized expression

try {
  let x: num? = 1;
  throw("hello exception");
} catch e {                    // e: str, the error's message; the variable is optional
  log(e);
} finally {
  log("done");
}

try { risky(); } catch { log("ignored"); }   // catch without a variable
try { risky(); } finally { cleanup(); }      // finally without catch
// catch (e) { }   error: Unexpected parentheses in catch block. Use 'catch e' instead of 'catch (e)'.

assert(x > 0);                 // throws "assertion failed: x > 0"; preflight failure fails compilation
let v = maybe!;                // throws if nil
let s = str.tryFromJson(j) ?? "invalid string";   // try* functions return optionals
```

**(real)** reference §1.9, §2.8, §1.1.4.5; the `catch (e)` error from `parser.rs`. At least one of `catch`/`finally` must follow `try`. `throw` compiles to `throw new Error(msg)`; non-Wing errors (SDK, `extern` JS) arrive as their message. There are no typed exceptions, no `Result`, no `?` propagation operator and no `defer` (reserved, #116). An uncaught preflight exception is a compile error; an uncaught inflight one is a runtime error. The `expect` module adds `expect.equal`, `expect.notNil`, `expect.nil`, `expect.ok` and similar.

---

## 11. Effects, async and concurrency

```wing
let handler = inflight (msg: str) => {
  let v = bucket.get("k");         // every inflight call is awaited implicitly
  bucket.put("k2", v);             // strictly after the previous line
};
// await expr;   defer expr;       parsed, then: "await_expression" is not supported yet (#116)
```

The phase modifier is the only effect-like syntax: `inflight` implies JavaScript `async` (§1.13). There is no effect declaration, handler, generator, `spawn`, channel, actor or cancellation syntax. Concurrency and lifecycle are library calls on resources:

```wing
bring cloud;
bring util;

let longTask = new cloud.Function(inflight () => {
  util.sleep(30s);
  log("done!");
});
new cloud.Function(inflight () => {
  longTask.invokeAsync("");        // fire and forget: returns while the task runs
  log("task started");
}) as "Invoke Me";

new cloud.Service(inflight () => { // start closure; the returned closure runs on stop
  log("Service started...");
  return () => { log("Service stopped..."); };
});

test "eventually" {
  util.waitUntil(inflight () => { return true; }, timeout: 10s, interval: 1s);
}
```

**(real)** first two blocks from `docs/by-example/14-async-functions.md`, `cloud.Service` from `docs/api/04-standard-library/cloud/service.md` (abridged); `waitUntil` **(sketch)**. See [effects](effects.md).

---

## 12. Ownership and memory syntax

None. Both phases run on V8's garbage collector; there are no references, pointers, lifetimes, moves, borrows, allocation forms or `unsafe` blocks. The only memory-adjacent syntax is mutability:

```wing
let var x = 1;            // reassignable binding
class C { var f: num; new() { this.f = 0; } }   // reassignable field
let a = MutArray<num>[];  // mutable container types: MutArray MutMap MutSet MutJson
let c = a.copy();         // Mut* → immutable copy;  arr.copyMut() the other way
let m = Json.deepCopyMut(j);  let i = MutJson.deepCopy(mj);
```

**(sketch)** from reference §1.1.4.6 and `std` array methods. See [memory](memory.md).

---

## 13. Modules and visibility

### bring

```wing
bring cloud;                                 // built-in module: cloud util http fs math expect sim aws ui
bring containers;                            // trusted winglib, after `npm i @winglibs/containers`
bring "cdktf" as cdktf;                      // any JSII package by name, aliased
bring "@cdktf/provider-aws" as aws;
bring "./my-module.w" as myModule;           // a Wing file, path relative to this file
bring "./my-module" as myModule;             // a directory: all its pub types, subdirs as namespaces
new myModule.submodule.MyClass();
```

**(real)** reference §4.1. Grammar: `import_statement: "bring" [identifier | string] ["as" identifier] ";"`. `bring` must precede all other code (comments allowed above). `std` is always in scope without `bring`.

### Files and visibility

| Form | Meaning |
| --- | --- |
| `main.w`, `*.main.w`, `*.test.w` | Entrypoints: may contain top-level statements; their top level is the app's root scope |
| any other `*.w` | Library file: declarations only; exports its `pub` classes, structs, interfaces, enums |
| `pub` | Member visible everywhere; top-level declaration exported |
| `protected` | Member visible to subclasses |
| (none) | Member private to the class (and closures/classes nested in it) |
| `internal` | Parsed, rejected (#4156) |

Constants and closures cannot be exported (#3606, #129). There are no packages or namespaces beyond files, directories and npm packages; a library is published with `wing pack`. See [tooling §5](tooling.md#5-libraries-and-packaging).

---

## 14. Metaprogramming syntax

No macros, quotes, splices, attributes, decorators or derive. What exists:

### Intrinsics

```wing
log(@dirname);                       // directory of this source file      (preflight only)
log(@filename);                      // path of this source file           (preflight only)
let root = @app;                     // root of the construct tree          (preflight only)
if @target == "tf-aws" { }           // platform target string              (any phase)
let t = @type(User);                 // std.reflect.Type                    (preflight only)
```

**(real)** forms from `ast.rs` (`IntrinsicKind`), `tests/valid/intrinsics.test.w` and `type_intrinsic.test.w`. Grammar: `intrinsic: /@[A-Za-z_$0-9]*/ [argument_list]`, `type_intrinsic: "@type" "(" type ")"`. Any other `@name` is `Unknown intrinsic: @name`. The reference's table also lists `@log()`, `@assert()`, `@unsafeCast()`, `@nodeof()` and `@lift()`; in the compiler these are still the plain globals below and the `lift` statement (2024-05 intrinsics RFC, not fully landed).

### Reflection

```wing
let generateJsonSchema = (structType: std.reflect.Type): str => {
  if let st = structType.asStruct() {
    for name in st.fields.keys() {
      let var field = st.fields[name].child;
      if let opt = field.asOptional() { field = opt.child; }
    }
    return "…";
  }
  throw "input must be a struct type";
};
log(generateJsonSchema(@type(User)));
```

**(real)** `docs/by-example/36-reflection.md`, abridged. Also `asClass()`, `asEnum()`, `asInterface()`, `.kind` (since #7151, 2024-09).

### Builtin globals that act on the program

```wing
log("x = {x}");                      // prints at compile time in preflight, at run time in inflight
assert(cond);                        // a failing preflight assert fails compilation
let b: cloud.Bucket = unsafeCast(x); // unchecked cast
let node = nodeof(bucket);           // std.Node: path, addr, children, tryFindChild(id), scope, root,
nodeof(bucket).title = "Uploads";    //   and Console metadata (title, icon, color, hidden)
```

**(sketch)** from `type_check.rs` `UtilityFunctions` (`log`, `assert`, `unsafeCast`, `nodeof`) and `docs/examples/basic-auth-api.md`.

Preflight itself is compile-time execution: any top-level code (loops over files read with `fs`, conditionals on `@target`) runs once at compile time and builds the construct tree. Platforms (`*.wplatform.js`) transform the synthesized output in JavaScript; they are not Wing syntax. See [metaprogramming](metaprogramming.md).

---

## 15. Specification and proof syntax

No contracts, invariants, refinements, theorems or ghost code. Tests are syntax:

```wing
bring cloud;
bring expect;
let b = new cloud.Bucket();

test "can add objects" {               // test "<name>" { inflight block }
  b.put("key", "value");
  assert(b.get("key") == "value");
  expect.equal(b.list().length, 1);
}
```

**(real)** reference §3.9, with an `expect` line added. Grammar: `test_statement: "test" string block`. A test body is an inflight closure; each test runs against a fresh copy of the app (`wing test`, `-t <platform>`, `--test-filter`). See [tooling §3](tooling.md#3-the-test-runner).

---

## 16. Foreign interface

### JSII libraries

```wing
bring "aws-cdk-lib" as awscdk;
let bucket = new awscdk.aws_s3.Bucket(
  blockPublicAccess: awscdk.aws_s3.BlockPublicAccess.BLOCK_ALL,
);
```

**(real)** reference §5.1.1. Constructs become preflight classes (their `scope`/`id` parameters become `in`/`as`); non-construct classes, structs and enums are phase-independent.

### extern

```wing
class JsExample {
  pub extern "./util.js" static isValidUrl(url: str): bool;           // preflight extern
  pub extern "./helpers.js" static inflight makeId(): str;           // inflight extern
  extern "./url_utils.ts" pub static inflight isValid(url: str): bool;   // modifiers in any order
}
assert(JsExample.isValidUrl("http://www.google.com"));
```

```ts
// util.ts: typed against the .extern.d.ts the compiler generates
import type extern from "./util.extern";
export const isValidUrl: extern["isValidUrl"] = (url) => URL.canParse(url);
```

**(real)** `docs/by-example/37-extern.md`, reference §5.2, `tests/valid/static_members.test.w`, abridged. Grammar: `extern_modifier: "extern" string` on a `method_definition` ending in `;`. Extern methods must be `static` (no `this`), map to the module export of the same name, may be CJS or ESM, JS or TS, and cannot use lifted resources. Wing assumes their signatures. JS type mapping: `num`→`number`, `Map<T>`→`{[key: string]: T}`, struct→`interface`, enum→string-based object (§5.2.1).

---

## 17. Language-specific forms: phases and lifting

The phase is the one central construct the sections above only touch. Full semantics: [phases](phases.md).

### Where `inflight` may appear

```wing
let h = inflight () => {};                     // closure
let t: inflight (str): void = h2;              // function type
inflight class Job {}                          // class
inflight interface IJob { run(): void; }       // interface
class R {
  inflight f: num;                             // field
  inflight new() { this.f = 0; }               // constructor
  inflight m() {}                              // method
  pub static inflight s() {}                   // static method
}
// unphased () => {}                           parsed; error: Unphased functions are not yet supported (#435)
```

Grammar: `phase_specifier: "unphased" | "inflight"`. Structs, enums and primitives are phase-independent and need no marker. Phase is inherited lexically: anything declared inside an inflight scope is inflight.

### Capturing (lifting) is implicit

```wing
let bucket = new cloud.Bucket();
let prefix = "files/";                 // data: copied into the bundle at synthesis
new cloud.Function(inflight () => {
  bucket.put("{prefix}a.txt", "x");    // resource: a client, lift-qualified with "put"
});
```

### Explicit lift blocks

```wing
lift { bucket1: [delete, put, list], bucket2: [put] } {
  let b1 = bucket1;
  b1.put("k2", "value2");
}
lift { bucket1: put } { … }            // a single op may omit the brackets
```

**(real)** `tests/valid/explicit_lift_qualification.test.w`, abridged; single-op form from the grammar. Grammar: `lift_statement: "lift" "{" (expression ":" (identifier | "[" identifier, … "]")), … "}" block`. Allowed only in inflight code; names must be preflight objects and ops must be their inflight members. Since 2024-05 (#6400); #7199 (2024-10) calls it deprecated, but the compiler at `bedcb17` accepts it.

### Resource hooks written in Wing

```wing
pub class Model {
  modelId: str;
  new(modelId: str) { this.modelId = modelId; }
  pub inflight invoke(body: Json): Json { return "success"; }

  pub onLift(host: std.IInflightHost, ops: Array<str>) {   // called once per host that lifts this
    if ops.contains("invoke") {
      if let lambda = aws.Function.from(host) {
        lambda.addPolicyStatements({
          actions: ["bedrock:InvokeModel"],
          effect: aws.Effect.ALLOW,
          resources: ["arn:aws:bedrock:*::foundation-model/{this.modelId}"],
        });
      }
    }
  }
}
```

**(real)** docs, abridged (see [phases §6.5](phases.md#65-onlift-from-operations-to-iam-and-environment)). `onLift` is an ordinary preflight method with a name the SDK recognises, not syntax.

### `this` at the top level

In an entrypoint, `this` is the root construct (typed `Construct`, #6049), the default scope for `new`.

---

## 18. A complete file

**(sketch)**, `main.w`, composed from documented forms (not compiled):

```wing
bring cloud;
bring http;
bring expect;

/// A short link stored in a bucket.
struct Link {
  slug: str;
  url: str;
  hits: num?;
}

enum Mode { PUBLIC, PRIVATE }

/// A link store: preflight provisions, inflight serves.
pub class Shortener {
  bucket: cloud.Bucket;
  counter: cloud.Counter;
  mode: Mode;

  new(mode: Mode) {
    this.bucket = new cloud.Bucket();
    this.counter = new cloud.Counter(initial: 1);
    this.mode = mode;
    nodeof(this).title = "Shortener";
  }

  pub inflight save(url: str): Link {
    let slug = "l{this.counter.inc()}";
    this.bucket.putJson(slug, Json { slug, url });   // Json literal with punned keys
    return Link { slug, url };
  }

  pub inflight resolve(slug: str): Link? {
    if let j = this.bucket.tryGetJson(slug) {
      return Link.fromJson(j);
    }
    return nil;
  }
}

let links = new Shortener(Mode.PUBLIC);
let api = new cloud.Api();

api.post("/links", inflight (req) => {
  let body = Json.parse(req.body ?? "\{}");
  if let url = body.tryGet("url")?.tryAsStr() {
    let link = links.save(url);
    return { status: 201, body: Json.stringify(link) };
  }
  return { status: 400, body: "url is required" };
});

api.get("/:slug", inflight (req) => {
  let slug = req.vars.get("slug");
  if let link = links.resolve(slug) {
    return { status: 302, headers: { "Location" => link.url } };
  }
  return { status: 404, body: "not found: {slug}" };
});

test "round trip" {
  let res = http.post("{api.url}/links", body: Json.stringify({ url: "https://example.com" }));
  expect.equal(res.status, 201);
  let saved = Link.parseJson(res.body);
  let var tries = 0;
  for i in 0..3 {
    tries += 1;
  }
  expect.equal(links.resolve(saved.slug)?.url, "https://example.com");
  assert(tries == 3);
}
```

Each route's Lambda gets only what it calls: `/links` lifts `links` with `save` (→ `counter.inc`, `bucket.putJson`), `/:slug` with `resolve` (→ `bucket.tryGetJson`). The method names `putJson`/`tryGetJson` on `cloud.Bucket` and the `"\{}"` escape are as documented in the SDK reference and §6.2.1; the program itself is unverified.

---

## 19. Syntax that changed recently or is unstable

| Form | Status at `bedcb17` | Since / tracking |
| --- | --- | --- |
| `lift { obj: [ops] } { … }` | Implemented; ops checked since 2026-09 | #6400 (2024-05); #7199 says "deprecated", contradicted by the compiler |
| `@type(T)` reflection | Implemented, preflight only | #7151 (2024-09) |
| `bytes` | Implemented | #7122 (2024-09) |
| `mutbytes` | Documented, not in the compiler | #7144 |
| `unphased` | Parsed, every use rejected | grammar #6879; feature #435 open since 2022 |
| `@log` `@assert` `@unsafeCast` `@nodeof` `@lift` | Documented in the reference; compiler reports `Unknown intrinsic` | Intrinsics RFC 2024-05 |
| Postfix `x?` | Documented; absent from the grammar | Use `x != nil` |
| `any`, `Promise<T>`, `await`, `defer`, `internal` | Parsed, rejected as "not supported yet" | #434, #529, #116, #4156 |
| Static fields | Parsed, rejected | #1668 |
| Field initializer `x: T = e;` | In the grammar, ignored by the parser | — |
| Duration suffixes `ms` `d` `mo` `y`, `..=`, `#"…"` | Implemented; not in the reference | grammar and `tests/valid` |
| Captured `MutArray` used inflight | Extra error explaining the implicit `Array` conversion | #7290 (2026-09) |
| Output format | Inflight bundles always ESM (`.mjs`), top-level await allowed in emitted code | 2026-09 fix sprint |
| Roadmap, not started | Generics (#104), ADTs (#977), default values (#3121), `?? throw` (#2103), overloading (#3123), `final` (#460), computed properties (#128), `Array.fromJson` (#1796) | — |

There are no feature flags or editions. The CLI version is the only version.

---

## Sources

Repository `https://github.com/winglang/wing`, `main` at `bedcb175ec26` (2026-10-07), shallow clone, read 2026-12-20:

- Grammar and parser: `packages/@winglang/tree-sitter-wing/grammar.js` (full), `src/scanner.c` (automatic semicolon and block tokens); `packages/@winglang/wingc/src/parser.rs` (`UNIMPLEMENTED_GRAMMARS`, `RESERVED_WORDS`, `build_duration`, `build_class_field`, `build_try_catch_statement`, intrinsics, `report_unhandled_errors`), `ast.rs` (`IntrinsicKind`), `type_check.rs` (`UtilityFunctions`, intrinsic phases)
- Reference: `docs/api/05-language-reference.md` (full); the [published copy](https://www.winglang.io/docs/api/language-reference) was checked to match on 2026-12-20
- Examples: `docs/by-example/05-for.md`, `06-ifelse.md`, `07-while.md`, `12-structs.md`, `14-functions.md`, `14-variadic-functions.md`, `14-async-functions.md`, `15-singletons.md`, `17-recursion.md`, `22-regex.md`, `32-testing.md`, `34-http-server.md`, `36-reflection.md`, `37-duration.md`, `37-extern.md`; `docs/examples/basic-auth-api.md`; `docs/api/04-standard-library/` (module list, `cloud/service.md`, `std/json.md`)
- Tests: `tests/valid/{for_loop,optionals,expressions_string_interpolation,class,interface,static_members,explicit_lift_qualification,intrinsics,bring_local_dir}.test.w`; `tools/hangar/__snapshots__/invalid.ts.snap`
- Pages in this folder: [phases](phases.md), [type-system](type-system.md), [metaprogramming](metaprogramming.md), [effects](effects.md), [memory](memory.md), [tooling](tooling.md)

Not verified (nothing compiled or run): every **(sketch)** block, in particular section 18; whether a class-field initializer is silently dropped or reported; the exact runtime behaviour of descending ranges beyond what `for_loop.test.w` asserts (`cloud.Bucket.putJson(key, Json)` and `tryGetJson(key): Json?` were checked in `sdk/src/cloud/bucket.ts`).
