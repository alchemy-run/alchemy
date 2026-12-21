# Wing: metaprogramming

Back to [overview](overview.md).

Wing has almost no classic metaprogramming: no type-level computation, no macros, no quotes, no user-visible syntax trees, no deriving beyond one compiler-generated JSON schema per struct. What it has instead is **staging by construction**: the whole preflight phase is an ordinary program that runs at compile time and builds data (a construct tree) from which infrastructure and runtime bundles are generated. Around that sit four smaller mechanisms: compiler-derived struct ↔ JSON schema conversion (`MyStruct.fromJson`, `MyStruct.schema()`); a preflight-only reflection intrinsic `@type(T)` (2024-09); *platforms*, JavaScript modules that hook synthesis (`newInstance`, `preSynth`, `postSynth`, `validate`) and are the real extension point for "rewrite the generated program"; and interop by `bring` (JSII libraries, Wing files and directories) and `extern` (static JS/TS functions). This page uses the same axes as the other languages' metaprogramming pages; [phases.md](phases.md) has the staging details.

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17` or its docs, path given) or **(sketch)** (written here, not compiled).

---

## 1. Type-level computation

None. Types are not values, users cannot declare type parameters (#104 open), and there are no conditional, mapped, literal or template types. The only type operator is the compiler's phase conversion on lifting (`MutArray<T>` seen as `Array<T>` inflight), which users cannot invoke.

```wing
// none of these exist (sketch of what is missing)
struct Partial<T> { … }          // no user generics
type Keys = keyof MyStruct;      // no type operators
let x: "GET" = "GET";            // no literal types
```

The `Json.values()` docs note ("we cannot represent heterogenous arrays in Wing") is the visible cost.

---

## 2. Derived structural types: struct ↔ JSON schema

The one derivation Wing performs is from a struct declaration to a JSON Schema, used for validated conversion from `Json`. The compiler's `StructSchemaVisitor` emits a schema for every struct referenced through a type member (`Foo.fromJson`, `Foo.schema()`).

**(real)** generated preflight code, `tools/hangar/__snapshots__/test_corpus/valid/struct_from_json.test.w_compile_tf-aws.md`:

```js
const Bar = $stdlib.std.Struct._createJsonSchema({$id:"/Bar",type:"object",properties:{b:{type:"number"},f:{type:"string"},},required:["b","f",],description:""});
```

**(real)** `tests/valid/struct_from_json.test.w` (abridged):

```wing
struct Foo { f: str; }
struct Bar extends Foo { b: num; }

let jBar = { f: "bar", b: 10};
let b = Bar.fromJson(jBar);
assert(b.f == "bar");
assert(b.b == 10);

let x = cloud.CounterProps.fromJson({ initial: 3 });   // JSII structs too
```

| Operation | Behaviour |
| --- | --- |
| `S.fromJson(j)` | Validate against the schema, return `S`, throw a descriptive error (`field "last" is required and missing`) |
| `S.tryFromJson(j)` | `S?` |
| `S.parseJson(s)` / `tryParseJson` | Parse text, then validate |
| `S.fromJson(j, unsafe: true)` | Skip validation |
| `S.schema()` | A `JsonSchema` object with `validate(j)` and `asStr()`; field descriptions from docstrings since #7190 |
| `null` in input | Treated as absent for optional fields |

Parsing is partial by default (extra fields are ignored); the spec's `partial: false` is listed as P2. Unlike effect's Schema ([typescript-effect/metaprogramming.md](../typescript-effect/metaprogramming.md#schema-is-a-run-time-type)), the schema is fixed by the compiler: there are no user-defined codecs, transformations, refinements or other derived interpreters.

---

## 3. Compile-time execution: preflight as the first stage

Preflight *is* compile-time execution, and unlike Zig's `comptime` it is unrestricted: it runs as Node.js in a forked child process during `wing compile`, may read files, run processes, loop and branch, and its result is a mutable construct tree that the SDK synthesizes.

**(sketch)**, using documented features:

```wing
bring cloud;
bring fs;

let names = fs.readJson("./queues.json");       // file I/O at compile time
for name in Array<str>.fromJson(names) {         // (Array.fromJson is on the roadmap, #1796)
  let q = new cloud.Queue() as name;             // one resource per entry
  q.setConsumer(inflight (m: str) => { log(m); });
}
assert(nodeof(@app).children.length > 0);        // compile-time assertion
```

| Property | Wing preflight | Zig `comptime` | Lean elaboration |
| --- | --- | --- | --- |
| Language | Full Wing, preflight subset | Full Zig minus runtime effects | Full Lean in `MetaM`/`CommandElabM` |
| I/O allowed | Yes (`fs`, `util.exec`, `util.env`; #7019 fixed `util.exec` in preflight) | No, except reading files with `@embedFile`/`@import` | Yes (`IO`) |
| Result | A construct tree → Terraform/CFN/sim JSON + JS bundles | Constants and specialized code in one binary | Environment extensions, declarations |
| Termination | None enforced | Branch quota | Heartbeats |
| Reproducibility | Not guaranteed (I/O, clock) | By construction | Not guaranteed |
| Can inspect runtime code | Only through the compiler's `_liftMap` (method names) | No | Yes (syntax and `Expr`) |

Preflight `log` prints at compile time and a failed preflight `assert` fails compilation; "An uncaught exception in preflight causes a compilation error, while an uncaught exception in inflight causes a runtime error" (language reference §2.8). Comparisons with Zig, Scala 3, Lean and Unison staging: [phases.md](phases.md#12-side-by-side-with-staged-programming).

---

## 4. Runtime type reflection

`@type(T)` returns a `std.reflect.Type` describing a type: kind, struct fields, class methods, enum variants, implemented interfaces. The type checker types the result as a **preflight** value, so reflection is a compile-time facility.

**(real)** `docs/by-example/36-reflection.md` (abridged):

```wing
let generateJsonSchema = (structType: std.reflect.Type): str => {
  if let st = structType.asStruct() {
    let schema = MutJson { type: "object", properties: {}, required: [] };
    for name in st.fields.keys() {
      let var field = st.fields[name].child;
      let var required = true;
      if let opt = field.asOptional() { required = false; field = opt.child; }
      /* … */
    }
    return Json.stringify(schema);
  }
  throw "input must be a struct type";
};

struct User { name: str; age: num; email: str?; }
log(generateJsonSchema(@type(User)));
// {"type":"object","properties":{"age":{"type":"number"},"email":{"type":"string"},"name":{"type":"string"}},"required":["age","name"]}
```

**(real)** `packages/@winglang/wingc/src/type_check.rs`:

```rust
fn type_check_type_intrinsic(&mut self, type_intrinsic: &TypeIntrinsic, env: &mut SymbolEnv) -> (TypeRef, Phase) {
	_ = self.resolve_type_annotation(&type_intrinsic.type_, env);
	(self.types.std_reflect_type(), Phase::Preflight)
}
```

The other runtime-reflective API is the construct tree: `nodeof(x)` gives a node with `path`, `addr`, `children`, `tryFindChild(id)`, used for singletons. Inflight there is no reflection beyond JavaScript's: values are plain JS and carry no Wing type. The language reference's §1.15.4 "Implementation sketch" still describes reflection as a proposal; the intrinsic shipped in #7151.

---

## 5. Platforms: programs over the synthesized output

A **platform** is a JavaScript module (built in: `sim`, `tf-aws`, `tf-azure`, `tf-gcp`; npm: `@winglang/platform-awscdk`; local: any `*.wplatform.js`) that chooses resource implementations and can transform the output. Several can be stacked; the first supplies the `App`.

**(real)** `docs/docs/03-platforms/01-understanding-platforms.md`:

```ts
export interface IPlatform {
  // Define the target compatibility of the platform
  readonly target: string;
  // Define the App that will be used for creating resources
  newApp?(appProps: AppProps): App;
  // Define overrides for concrete resources
  newInstance?(type: string, scope: Construct, id: string, props: any): any;
  // Synthesis Hooks
  preSynth?(app: Construct): void;
  postSynth?(config: any): any;
  validate?(config: any): any;
}
```

**(real)** same page, a `validate` hook:

```js
exports.Platform = class MyPlatform {
  validate(config) {
    for (const bucketEntry of Object.keys(config.resource.aws_s3_bucket)) {
      const bucket = config.resource.aws_s3_bucket[bucketEntry];
      if (!bucket.versioning.enabled) {
        throw new Error(`Bucket ${bucketEntry} does not have versioning enabled`);
      }
    }
  }
}
```

| Hook | Sees | Can |
| --- | --- | --- |
| `newInstance(type, scope, id, props)` | Every `new` of an SDK type (`"@winglang/sdk.cloud.Bucket"`), routed through `globalThis.$ClassFactory` | Return a different implementation (last platform first) |
| `preSynth(app)` | The root construct, after preflight ran | Add or mutate constructs |
| `postSynth(config)` | Raw Terraform JSON (or the engine's output) | Rewrite it ("not meant as a validation phase since the config is still mutable by subsequent platforms") |
| `validate(config)` | The same, read-only | Fail compilation |
| `parameters` | A JSON Schema | Validate `--value key=v` and `wing.toml` values |

Platforms replaced the earlier **compiler plugins** (archived doc `998-archived/02-plugins.md`) with the same three hooks. The FAQ presents them as the answer to "won't the abstraction hide details I need?": policies such as "any internet-exposed bucket is encrypted" are applied horizontally to the generated configuration rather than in application code. They operate on untyped JSON after synthesis; nothing connects them to the Wing type checker. `@target` lets application code branch on the platform name.

---

## 6. JSII and `extern`

**`bring`** imports a builtin module (`bring cloud;`), a trusted winglib (`bring containers;`, after `npm i @winglibs/containers`), any JSII library (`bring "cdktf" as cdktf;`), a Wing file or a directory (`bring "./my-module" as myModule;`). JSII is AWS's system for writing a TypeScript library once and exposing typed bindings to other languages; Wing consumes its type manifest, so every AWS CDK and CDKTF construct is a preflight class in Wing.

**(real)** language reference §5.1.1:

```wing
bring "aws-cdk-lib" as awscdk;
let bucket = new awscdk.aws_s3.Bucket(
  blockPublicAccess: awscdk.aws_s3.BlockPublicAccess.BLOCK_ALL,
);
```

**`extern`** binds a `static` method to a JavaScript/TypeScript export; it may be preflight or inflight. The compiler emits a `.extern.d.ts` describing the expected signature so that the JS file can be type-checked by TypeScript; Wing itself assumes the types.

**(real)** `docs/by-example/37-extern.md`:

```wing
class JsExample {
  pub extern "./util.js" static isValidUrl(url: str): bool;
}
assert(JsExample.isValidUrl("http://www.google.com"));
```

```ts
// util.ts
import type extern from "./util.extern";
export const isValidUrl: extern["isValidUrl"] = (url) => {
  return URL.canParse(url);
};
```

Extern methods cannot use `this` and cannot use lifted resources: "Coming Soon: The ability to use resources inside an `inflight extern`. See [#76]". So JS code can never be the place a permission is required from.

---

## 7. Intrinsics

The 2024-05 intrinsics RFC introduced `@name` syntax for compiler built-ins "whose behavior is surprising when to the user they appear no different than any other symbol". The compiler at `bedcb17` implements five.

**(real)** `packages/@winglang/wingc/src/ast.rs` (abridged) plus the separate `TypeIntrinsic`:

```rust
pub enum IntrinsicKind { Unknown, Dirname, Filename, App, Target }
// "@dirname", "@filename", "@app" → preflight only; "@target" → any phase
// ExprKind::TypeIntrinsic → "@type(T)", preflight
```

| Intrinsic | Phase | Value |
| --- | --- | --- |
| `@dirname`, `@filename` | preflight | Absolute path of the source file / its directory |
| `@app` | preflight | Root of the construct tree |
| `@target` | both | Platform target string (`"sim"`, `"tf-aws"`) |
| `@type(T)` | preflight | `std.reflect.Type` |

The language reference's table also lists `@log()`, `@assert()`, `@unsafeCast()`, `@nodeof()` and `@lift()`; in the implementation these are still the ordinary globals `log`, `assert`, `unsafeCast`, `nodeof` and the `lift {…} {…}` statement, and `@inflight` (proposed in #6045, "Implicitly typed extern expression": an inflight handler written in a JS/TS file with types taken from the call site; closed) does not exist in the compiler. This is documentation ahead of the compiler.

---

## 8. Runtime code and syntax reflection

None for users. Code is never data in Wing: closures are compiled to JS files, and the only cross-stage information is the compiler-generated `_liftMap` (method names per lifted object). The TypeScript front end does the opposite and serializes closures by source text.

**(real)** `packages/@winglang/sdk/src/core/inflight.ts`:

```ts
// Extremely advanced function serialization
const serializedFunction = fn.toString();
```

That makes the TS front end's closure capture a convention ("This function must not reference any variables outside of its scope") checked by nothing, exactly the weakness the Wing FAQ names in "Pulumi's Function Serialization" when explaining why Wing is a language.

---

## 9. DSL embedding

No macros, no operator overloading, no custom syntax. The DSL-like surfaces are fixed: struct expansion for named arguments (`new cloud.Queue(timeout: 2m)`), `Json` literals with punning, duration literals, string interpolation (`"{expr}"`), `as`/`in` for construct ids and scopes, and `test "name" { }`.

**(real)** `docs/by-example/12-structs.md`:

```wing
struct Options { prefix: str?; delim: str; }
let join_str = (a: Array<str>, opts: Options):str => {
  let prefix = opts.prefix ?? "";
  return prefix + a.join(opts.delim);
};
log(join_str(["hello", "world"], delim: ", "));
```

The roadmap's "First class support for `regex`, `glob`, and `cron` types" was partly done (`regex` exists); the rest was not.

---

## Scorecard

| Axis | Rating | Why |
| --- | --- | --- |
| Type-level computation | None | No user generics, no type operators |
| Derived structural types | Minimal | Struct → JSON schema only, compiler-generated |
| Compile-time execution | Strong but unhygienic | Preflight is a full program at compile time with I/O; no termination or reproducibility guarantees |
| Runtime type reflection | Partial, preflight only | `@type` and the construct tree |
| Code / syntax reflection | None (Wing); source text (TS front end) | The compiler's lift analysis is the only code-as-data |
| DSL embedding | None | Fixed syntax sugar |
| Output transformation | Yes, untyped | Platforms over synthesized JSON |

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Treat the deploy stage as an ordinary program whose result is data (Wing preflight) | Loops, conditionals and abstraction over infrastructure come free | Needs a hermeticity story if deploy plans are cached or proved |
| A typed hook over the planned resource graph, instead of Wing's untyped `postSynth(config)` | Policies ("every public bucket is encrypted") checked against types | Requires the plan to be a typed value |
| Derive codecs from declarations as Wing does for structs, but expose the derivation as ordinary code | Users can add interpreters (encoders, arbitraries, diff) | A derivation mechanism in the language |
| Keep code-as-data inside the compiler only (Wing) vs make closures reflectable (Unison, [design.md §8.3](../../design.md#83-reflection)) | Wing avoids reflection's soundness questions | Wing cannot compute anything about runtime code except method names |

---

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26`, read 2026-12-20:

- Docs: `docs/api/05-language-reference.md` §1.2 (intrinsics), §1.15 (reflection), §4 (modules), §5 (interop); `docs/docs/03-platforms/01-understanding-platforms.md` (full); `docs/by-example/12-structs.md`, `23-Json.md`, `36-reflection.md`, `37-extern.md`, `13-trailing-struct-parameters.md`; `docs/docs/999-faq/005-why-a-language.md`, `012-can-we-abstract-the-cloud.md`; `docs/contributing/998-archived/02-plugins.md`; `docs/typescript/02-inflights.md`
- RFCs: `docs/contributing/999-rfcs/2024-05-07-intrinsics.md` (full), `2023-01-21-wing-plugins.md` (headings), `2023-06-12-language-spec.md` (schemas, P2 items)
- Compiler: `packages/@winglang/wingc/src/ast.rs` (`IntrinsicKind`), `struct_schema.rs`, `json_schema_generator.rs` (file list), `type_check.rs` (`type_check_type_intrinsic`), `lib.rs` (struct schema phase)
- SDK: `packages/@winglang/sdk/src/platform/platform-manager.ts` (`createClassFactory`, `createApp`), `core/inflight.ts`, `std/struct.ts` (via `docs/api/04-standard-library/std/struct.md`)
- Tests and snapshots: `tests/valid/struct_from_json.test.w`, `type_intrinsic.test.w`; `tools/hangar/__snapshots__/test_corpus/valid/struct_from_json.test.w_compile_tf-aws.md`
- Comparison pages in this repo: [zig/metaprogramming.md](../zig/metaprogramming.md), [lean4/metaprogramming.md](../lean4/metaprogramming.md), [typescript-effect/metaprogramming.md](../typescript-effect/metaprogramming.md)

Not verified: the preflight sketch in section 3 was not compiled (`Array<str>.fromJson` may still be unimplemented, #1796); whether `@type` values can be lifted into inflight code.
