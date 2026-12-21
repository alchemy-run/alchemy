# Wing: type system

Back to [overview](overview.md).

Wing's type system is a small, nominal, object-oriented one designed for JavaScript interop through JSII. It has `num` (an IEEE double), `str`, `bool`, `duration`, `datetime`, `regex` and `bytes`; six builtin containers in immutable and mutable pairs (`Array`/`MutArray`, `Map`/`MutMap`, `Set`/`MutSet`); `Json`/`MutJson` for untyped data; structs (immutable records with multiple inheritance), classes, interfaces and C-style enums; and optionals (`T?`, `nil`, `if let`, `??`, `?.`). Users cannot declare generic types or functions, there are no union, literal or algebraic data types, and `any` is reserved but not implemented. The two distinctive parts are **immutability by default** (non-reassignable `let`, immutable collections, a lifted `MutArray` becoming `Array`) and **phase in types**: every function type carries `inflight` or preflight, and every class and member has a phase. Both are enforced only by the checker; the emitted JavaScript freezes nothing.

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17` or its docs, path given) or **(sketch)** (written here, not compiled).

---

## 1. Primitives

**(real)** `docs/api/05-language-reference.md` §1.1.1:

```wing
let x = 1;                  // x is a num
let v = 23.6;               // v is a num
let y = "Hello";            // y is a str
let z = true;               // z is a bool
let q: num? = nil;          // q is an optional num
let twentyThousand = 20_000;
```

| Type | Representation | Notes |
| --- | --- | --- |
| `num` | JS `number` (double) | No integer type; `\` is floor division, `**` power |
| `str` | JS `string`, UTF-16 | Interpolation `"{expr}"`; indexing by `num` |
| `bool` | JS `boolean` | |
| `void` | `undefined` | Return type only |
| `nil` | `null` | Only inhabits optionals |
| `duration` | SDK class | Literals `1m`, `2s`, `3h`, `0.5m`; `.seconds`, `.minutes` |
| `datetime` | SDK class over `Date` | `Datetime.utcNow()`, `fromIso`, components |
| `regex` | SDK class | |
| `bytes` / `mutbytes` | `Uint8Array` | Added 2024-09 (#7122) |
| `any` | — | In the grammar; the parser reports it as unimplemented (#434). Appears only in imported JSII/extern signatures |

Equality is typed: "`1 == "1"` is not allowed in Wing, and will result in a compile-time error." Strings, numbers, collections, structs and `Json` compare by value; classes, interfaces and functions by reference (§6.1).

---

## 2. Containers

**(real)** §1.1.2:

```wing
let y = [1, 2, 3];               // immutable array, Array<num> is inferred
let ym = MutArray<num>[1, 2, 3]; // mutable array
let x = {"a" => 1, "b" => 2};    // immutable map, Map<num> is inferred
let xm = MutMap<num>{};          // mutable map
let z = Set<num>[1, 2, 3];       // immutable set
let zm = MutSet<num>[1, 2, 3];   // mutable set
```

`Map` keys are always `str`. Collections compare by value, and "the mutability of a collection does not affect its equality" (`MutArray<num>[1,2,3] == Array<num>[1,2,3]`). Indexing `arr[42]` throws at run time; negative indices count from the end.

The mutable and immutable versions are unrelated types for assignment, and both are **covariant** in their element type.

**(real)** `tests/invalid/mut_container_types.test.w` and `immutable_container_types.test.w` with snapshot errors:

```wing
let arr3: MutArray<num> = [1, 2, 3];
// error: Expected type to be "MutArray<num>", but got "Array<num>" instead
let m2: Map<str> = MutMap<str> {};
// error: Expected type to be "Map<str>", but got "MutMap<str>" instead
let m1 = Map<str>{"a" => "hi"};
m1.set("a", "bye");
// error: Member "set" does not exist in "Map"
```

**(real)** `packages/@winglang/wingc/src/type_check.rs` (`is_subtype_of`, abridged):

```rust
(Self::MutArray(l0), Self::MutArray(r0)) => {
	// An Array type is a subtype of another Array type if the value type is a subtype of the other value type
	l.is_subtype_of(r)
}
```

Covariant mutable arrays are unsound in the textbook way (write a supertype element through the supertype view); Wing has little subtyping among data types (struct inheritance, class inheritance, optionals), so the hole is narrow, but it exists. No issue about it was found.

---

## 3. `Json` and `MutJson`

`Json` is a primitive for untyped JSON values; every element of a `Json` is `Json`. It is immutable; `MutJson` is the mutable version. Native values convert into `Json` implicitly; the reverse needs `fromJson`, which validates at run time.

**(real)** §1.1.4:

```wing
let jsonObj = Json { boom: 123 };
let boom: Json = jsonObj.get("boom");
let myStr = str.fromJson(jsonString);
str.fromJson(jsonNumber);        // RUNTIME ERROR: unable to parse number `123` as a string.
let s = str.tryFromJson(myJson) ?? "invalid string";
let x = num.fromJson(trustMe, unsafe: true);   // skip validation
```

**(real)** `tests/invalid/json.test.w` with snapshot errors:

```wing
let foreverJson = Json {a: "hello"};
foreverJson.set("a", "world!");
// error: Member "set" does not exist in "Json"
let bkt = new cloud.Bucket();
let jArr = Json [bkt];
// Expected "Json" elements to be Json Value (https://www.json.org/json-en.html), but got "Bucket" which is not Json Value
```

A `Json` literal that is statically known can be assigned to a struct "with no runtime cost" (`let j2: J2 = { a: 2 }`); a `Json` from I/O cannot ("cannot assign `Json` to `str`"). `Json.values()` and `Json.entries()` return arrays *inside* `Json` "because at the moment we cannot represent heterogenous arrays in Wing", which shows what the missing union types cost. `Array<T>.fromJson` is on the roadmap (#1796).

---

## 4. Structs, classes, interfaces, enums

### Structs

A struct is an immutable record ("bags of immutable data"), declared at the top level, with structural literals, field punning, multiple inheritance, and a schema derived for `fromJson` ([metaprogramming.md](metaprogramming.md#2-derived-structural-types-struct--json-schema)).

**(real)** §3.1:

```wing
struct MyDataModel1 { field1: num; field2: str; }
struct MyDataModel2 { field3: num; field4: bool?; }
struct MyDataModel3 extends MyDataModel1, MyDataModel2 { field5: str; }

let s3 = MyDataModel2 { field3: 1 };          // optional field omitted
let someNum = 1; let someStr = "string cheese";
let myData = MyData {someNum, someStr};       // punning
```

"Structs can only have fields of primitive types, preflight classes, and other structs" and collections of those. Equality is by type and fields (`cat1 != dog` is a compile error because `Cat` and `Dog` are different types). When the last parameter of a function is a struct, callers may pass its fields as named arguments: `f(1, 2, field1: 3, field2: 4)` ("struct expansion"), which is how every SDK constructor takes options (`new cloud.Queue(timeout: 2m)`).

### Classes

Classes are single-inheritance, nominal, with `pub`/`protected`/private-by-default members, a constructor named `new`, no overloading, mandatory field initialization, and statics accessed through the class name. Classes have a phase ([section 7](#7-phase-is-part-of-the-type)).

**(real)** §3.2:

```wing
class Foo {
  x: num;
  new() { this.x = 0; }
  pub method() { }
}
class Boo extends Foo {
  new() {
    // this.x = 10; // compile error
    super();
    this.x = 10; // OK
  }
}
```

### Interfaces

Interfaces have methods only (no fields), are nominal, and are implemented with `impl`. The single exception to nominal typing is closures: any class with an inflight `handle` method is a subtype of a single-method interface whose method is `handle`, and of a matching inflight function type ("closure classes", `type_check.rs`).

**(real)** `tests/invalid/inflight_class_interface_structural_typing.test.w`:

```wing
inflight interface IGoo { notHandle(): void; }
inflight class NotGoo { notHandle(): void { log("handle!"); } }

test "f" {
  let x: IGoo = new NotGoo();
  // error: Expected type to be "IGoo", but got "NotGoo" instead
}
```

### Enums

C-style named constants, top-level only, compared by case. "More useful enums: Support for Enum Classes and Swift style enums" is a roadmap item; #977 "Algebraic data types / union-like classes" is open.

```wing
enum SomeEnum { ONE, TWO, THREE }   // (real) §3.8
let x = MyFoo.B;
```

---

## 5. Immutability by default

Three independent mechanisms make values immutable unless marked otherwise. They are type-level only: the compiler emits `const arr = ["hello", "world"]` and plain object literals, without `Object.freeze` (checked in `capture_containers.test.w_compile_tf-aws.md`). The 2023 spec showed `Object.freeze` in its TypeScript equivalents; the implementation does not do it.

| Mechanism | Default | Opt-out | Error |
| --- | --- | --- | --- |
| Variable binding | `let` not reassignable | `let var` | `Variable is not reassignable` (hint: try adding "var") |
| Class field | not reassignable after `new` | `var` field | same |
| Function parameter | not reassignable | `var arg2: num` | same |
| Collections | `Array`, `Map`, `Set`, `Json`, `bytes` | `MutArray`, `MutMap`, `MutSet`, `MutJson`, `mutbytes` | `Member "push" does not exist in "Array"` |
| Struct fields | always immutable | none (copy into a new literal) | |
| Captured by inflight | always read-only, `Mut*` viewed as immutable | none | `Variable cannot be reassigned from inflight` |

**(real)** §1.6:

```wing
let var sum = 0;
for item in [1,2,3] {
  sum = sum + item;
}
let f = (arg1: num, var arg2: num) => {
  if (arg2 > 100) { arg2 = 100; }
};
```

The keyword choice was argued in a 2023 post, "Introducing `let var` and good cognitive friction": mutation should cost an extra word. Class instances are not covered: "`let w = new SampleClass();` // class instance (mutability unknown)" (§1.1.2). Mutable data reaches inflight code only through copying ([phases.md](phases.md#62-what-can-be-captured)), and the copy is typed immutable.

---

## 6. Optionality

There is no `null` in ordinary types: `nil` inhabits only `T?`. Unwrapping is explicit.

**(real)** §1.7:

```wing
struct Person { name: str; address: str?; }
let david = Person { name: "david" };
assert(david.address? == false);             // x? tests for a value

if let address = myPerson.address {          // unwrap into a non-optional binding
  log(address);
}
let address: str = myPerson.address ?? "Planet Earth";
let ipAddress: str? = options.networking?.ipAddress;
let y = x!;                                   // throws if nil
```

**(real)** `tests/invalid/nil.test.w`:

```wing
let x: str = nil;
// Expected type to be "str", but got "nil" instead (hint: to allow "nil" assignment use optional type: "str?")
```

`((str):num)?` is an optional function and `(str):num?` a function returning an optional. `if let` cannot bind several optionals at once; `??` requires the same type on both sides; `x ?? throw(...)` and default values for struct fields are on the roadmap (#2103, #3121). `fromJson` treats JSON `null` as absent.

---

## 7. Phase is part of the type

Every function type is either preflight or inflight, and the printer shows it. Methods, fields and classes carry a phase. This is the part of Wing's type system that other languages here lack.

**(real)** §1.1.3 and `tests/invalid/phase_mismatch.test.w`:

```wing
let f1 = (x: num): num => { return x + 1; };            // (num): num
let f2 = inflight (x: num, s: str) => { /* no-op */ };  // inflight (num, str): void

let my_func1 = (callback: inflight (num): num) => {  };
my_func1((n: num): num => { return n * 2; });
// error: Expected type to be "inflight (num): num", but got "preflight (n: num): num" instead
```

| Typing rule | Effect |
| --- | --- |
| A function's phase is part of its signature | Preflight and inflight closures are not interchangeable, and not comparable (`f1 != f2` is a compile error) |
| A call is checked against the caller's phase | `Cannot call into inflight phase while preflight` |
| `new C()` is checked against `C`'s phase | `Cannot create preflight class "Bucket" in inflight phase` |
| A preflight object seen from inflight has only its inflight members | `this.r.myPreflight()` in an inflight method is an error |
| A `MutX` captured from preflight is typed `X` inflight | Mutation methods disappear |
| A preflight class's inflight members form a second type (the "client") | Emitted as `inflight.Class-N.cjs`; `@inflight` JSII doc tag maps a TS interface to it |
| Phase-independent types (structs, enums, primitives, non-construct JSII) | Usable in both; user code cannot declare independent functions (`unphased` rejected) |

There is no phase polymorphism and no phase variable: a higher-order preflight function cannot be generic over whether its argument is inflight. Details and errors: [phases.md](phases.md#3-what-the-compiler-rejects).

---

## 8. Generics: builtins only

Users cannot declare type parameters. `Array<T>`, `Map<T>`, `Set<T>` and their mutable versions are the only generic types; the SDK's generic methods are typed with a compiler-known placeholder.

**(real)** `tree-sitter-wing/grammar.js`:

```js
immutable_container_type: ($) =>
  seq(
    field("collection_type", choice("Array", "Set", "Map", "Promise")),
    $._container_value_type
  ),

mutable_container_type: ($) =>
  choice(
    seq(
      field("collection_type", choice("MutSet", "MutMap", "MutArray")),
      $._container_value_type
    )
  ),

_container_value_type: ($) =>
  seq("<", field("type_parameter", $._type), ">"),
```

`Promise` parses but is rejected by the parser's unimplemented-grammar table (#529).

Issue #104 "Generics support" is open (since 2022). The consequence shows in the standard library: `util.waitUntil` takes `inflight (): bool`, `Json.values` returns `Json`, and the docs' singleton example needs `unsafeCast(rootNode.tryFindChild(uid)) ?? new cloud.Bucket()`.

---

## 9. Inference

Local variables and closure parameters may omit types; method parameters and returns may not. Inference is local (from the right-hand side), with expected-type propagation into closures passed as arguments.

**(real)** §1.8:

```wing
let i = 5;
let arrOpt: MutArray<num>? = MutArray<num> [];
let i2: num? = i;              // non-optional is a subtype of optional
```

**(real)** `tests/invalid/cloud_function_expects_inflight.test.w`:

```wing
let q = new cloud.Queue();
q.setConsumer(inflight (x: num) => { return; });
// error: Expected type to be "inflight (message: str): void", but got "inflight (x: num): unknown" instead
```

---

## 10. JSII and `extern` interop types

Wing consumes any JSII library ([metaprogramming.md](metaprogramming.md#6-jsii-and-extern)). Imported types map as follows.

**(real)** §5.1.2 (abridged):

| JSII | Wing |
| --- | --- |
| class | Wing class; **preflight** if it derives from `constructs.Construct`, otherwise phase-independent; `scope`/`id` become `in`/`as` |
| interface | preflight interface; a `@inflight IMyClient` doc tag supplies its inflight methods |
| struct (data type) | Wing struct, phase-independent |
| enum | Wing enum |

For `extern` JavaScript, "the parameter and return types are **assumed** to be satisfied by the called function"; `wing compile` emits a `.extern.d.ts` so the JS side can be type-checked by TypeScript ([metaprogramming.md](metaprogramming.md#6-jsii-and-extern)).

---

## 11. What the type system lacks

| Missing | Status | Workaround in practice |
| --- | --- | --- |
| User generics | #104 open | `Json`, `unsafeCast`, duplication |
| Union / sum types, pattern matching | #977 open | Enums + optional fields; `Json` |
| Literal / singleton types | Not proposed | `str` |
| Typed exceptions | `throw` takes a `str`; `catch e` binds `e: str` ([effects.md](effects.md#1-errors)) | Message parsing |
| `any` | Reserved, unimplemented (#434) | `Json`, `unsafeCast` |
| Phase polymorphism | `unphased` rejected (#435) | Write twice |
| Promises / `await` / `defer` | In the grammar, unimplemented (#116, #529) | None in user code |
| Method overloading, `final`, computed properties | Roadmap (#3123, #460, #128) | |
| Refinement or dependent types | Not proposed | `fromJson` validation at run time |
| Effect or capability types | Not proposed; permissions are a compiler analysis, not a type | [effects.md](effects.md#6-permissions-as-an-inferred-effect) |
| Interfaces for non-classes | "for now only resources can implement interfaces" (#2111) | |

---

## 12. Soundness summary

| Hole | Where |
| --- | --- |
| Covariant `MutArray`/`MutMap`/`MutSet` | `is_subtype_of` |
| `unsafeCast()` | intrinsic, unchecked |
| `fromJson(…, unsafe: true)` | skips validation; the docs' example then fails with `Cannot read properties of undefined` |
| `extern` signatures assumed | JS side unchecked unless the user type-checks it against the generated `.d.ts` |
| Immutability not enforced at run time | JS values are plain arrays/objects |
| Lifted permissions | Not a typing property; can be wrong without a type error (#6673) |

---

## Scorecard

| Goal from this study | Wing |
| --- | --- |
| Dependent / refinement types | None |
| Unions and literal types | None |
| Mapped / derived structural types | Only struct → JSON schema, generated by the compiler |
| Immutability by default | Yes, checked statically, erased at run time |
| Stages in the type system | Yes: phase on every function and member type; no polymorphism over it |
| Capabilities in types | No; inferred by an analysis after type checking |

---

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26`, read 2026-12-20:

- `docs/api/05-language-reference.md` (full), `docs/contributing/999-rfcs/2023-06-12-language-spec.md` (diffed against the reference to separate spec from implementation), `docs/by-example/03-values.md`, `04-variables.md`, `08-optionality.md`, `09-arrays.md`, `10-maps.md`, `11-sets.md`, `12-structs.md`, `13-bytes.md`, `13-trailing-struct-parameters.md`, `15-classes.md`, `15-singletons.md`, `19-interfaces.md`, `23-Json.md`, `37-duration.md`
- `packages/@winglang/tree-sitter-wing/grammar.js` (`builtin_type`, container types, `phase_specifier`)
- `packages/@winglang/wingc/src/parser.rs` (`UNIMPLEMENTED_GRAMMARS`: `any`, `Promise`, `internal`, `await_expression`, `defer_expression`), `type_check.rs` (`is_subtype_of`, try/catch typing), `ast.rs`
- Tests: `tests/invalid/{mut_container_types,immutable_container_types,json,nil,phase_mismatch,cloud_function_expects_inflight,inflight_class_interface_structural_typing}.test.w` and `tools/hangar/__snapshots__/invalid.ts.snap`; `tests/valid/{capture_containers,struct_from_json,try_catch}.test.w` and the `capture_containers` tf-aws snapshot
- Issues (state checked via the GitHub API on 2026-12-20): #104, #435, #977 open; #434, #116, #529, #1796, #2103, #3121, #3123, #460, #128, #2111 cited from docs/parser
- Blog title "Introducing `let var` and good cognitive friction" (2023-02-02), from the blog index; post not opened

Not verified: run-time behaviour of the snippets (nothing was run); whether the covariance of `MutArray` has ever been reported.
