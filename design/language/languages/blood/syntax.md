# Blood: syntax

Describes the surface of the `blood` 0.0.4 compiler (`#3e3a92ed`, toolchain release of 2026-12-20). There is no published grammar or reference (blood-lang.org/docs returns 404 on 2026-12-20), so every form below is checked against the closest things that exist: the `blood guide` text and ~2,000 diagnostics embedded in the compiler, the std source from the released store, the reflected syntax tree in `std.meta`, and censuses over all 1,439 public `.blood` files ([assessment](assessment.md#sources)).

Labels follow the folder ([assessment](assessment.md#labels)): **Real** (copied from std, toolchain packages, app repos, the guide or a diagnostic), **Verified** (a count or observation we made), **Claimed** (vendor statement or sketch image), **Inferred** (our conclusion, with a confidence), **Sketch** (written by us, not compiled; every form in it appears in Real code), **Unknown**. Diagnostics are quoted from the binary's strings, which are stored in fragments, so their exact rendering is unknown.

**How the counts were made (Verified).** Scripts under the research scratch directory strip comments and string contents, then count tokens or regexes in three corpora: *apps* (869 files in `crypt`, `thermite`, `hex`, `psychoscript`, `thorn`, `bpack`, `casket`, `baku`), *pkg* (386 toolchain package files) and *std* (184 files, 8,874 definitions). Counts are written `apps / pkg / std`. App code pins several compiler revisions, some older than 0.0.4, so app counts include retired forms (§19).

---

## 1. Lexical structure

### Comments

```blood
// Real: std/sys/host.blood — line comments and `///` doc comments; doc comments link with [[path]]
/// The process's standard streams: input read in chunks, output written whole, and an error line
/// that cannot fail. A test provides its own layer to feed input or keep what was written.
pub service std.sys.Stdio { … }
```

```text
// Real: diagnostics
Blood has no `/*` block comments; write each line as a `//` comment
this `///` doc is not attached to anything: remove the blank line after it so it documents `…
no comments in an interpolation hole; put the note on its own `//` line
```

There is no `//!` inner doc comment (0 / 0 / 0, Verified).

### Identifiers

```blood
// Sketch, forms from the corpus
let total_bytes = 0u64          // locals, fields, functions: snake_case
struct WorkerMessage { … }      // types, traits, services, layers: UpperCamel
const MAX_INPUT: u64 = 2097152  // constants: UPPER_SNAKE (a convention, not a rule)
fn f(_unused: u64) { }          // `_name` for an ignored parameter; `_` alone only in closures and patterns
r#region: str                   // a raw identifier escapes a keyword (Real: thermite backend_config.blood)
std.r#test.NoSleep              // `test` is a keyword, so std's test module is `r#test`
```

| Rule | Evidence | Label |
| --- | --- | --- |
| ASCII, 1–128 bytes | "expected an unescaped identifier (1 to 128 bytes)", "expected ASCII identifier" | Real |
| `r#kw` escapes a keyword; in interpolation write `${r#kw}` | "` is a keyword; use `r#…", "` is a keyword, not a variable name: write `${r#…" | Real |
| `r#` uses: `r#test` 231, `r#region` 8, `r#requires` 3 | census | Verified |
| `_` is reserved as a wildcard | "'_' is reserved as a wildcard" | Real |
| `namespace` cannot name a field or parameter | thermite CONTRIBUTING | Real |
| `copy` and `clone` cannot be method names | "`copy` and `clone` are the language's names: rename this method (`to_copy`, `duplicate`)" | Real |

### Paths

```blood
// Real: std/sys/host.blood and the guide's rule 5 ("`.` not `::`")
std.sys.Fs.read_text(path)?      // `.` separates every path segment
std.Vec.len<u8>(b)               // type arguments follow the name; no turbofish outside `quote`
```

`::` appears only inside `quote { … }` templates (`$body_value::<$(ty)>(…)`, 0 / 4 / 7, Verified). "expected canonical dot path separator" (Real).

### Layout and semicolons

```blood
// Real: anomalyco/thorn src/discover.blood — no semicolons, the last expression is the value
priv fn has_recipe(path: str) -> bool needs { Machine } fails { Problem } {
    if !dir(path) { return false }
    for file in names(path)? {
        if file == "delegate.json" || (file.ends_with(".js") && file != "resolve.js") { return true }
    }
    false
}
```

- Free-form, brace-delimited; indentation is not significant (Inferred, high: no layout diagnostics).
- `;` is optional between statements and items. Std writes them after `namespace` and on declaration-only items; app code mostly omits them (Verified).
- A trailing `;` does not turn the block into `()`: "discard it with `let _ = ...` (a trailing `;` still returns the last expression)" (Real).
- Fields, variants and list items separate by comma or newline ("comma, newline", Real string; `struct tmcli.Args { … }` in thermite has one field per line and no commas).
- `#` starts nothing: "`#` starts no Blood token; attributes are written `@name(k: v)`"; "Blood uses `@...` attributes, not `#[...]`" (Real).

### Keywords

No keyword table is published, and short keywords are compiled into the binary inline. The list below is assembled from the guide, diagnostics, `r#` escapes, the 2026-11 site highlighter and a token census of all public code (comments and strings removed). Counts are token occurrences `apps / pkg / std` (Verified).

```text
Declarations   namespace 835/377/8874  fn  struct 1468/878/529  enum 415/381/206  trait 0/30/25
               impl 1/301/241  type 3/1/10  const 5307/908/1649  test 470/2183/56
               service 140/16/78  layer 163/33/33  bundle 11/0/0  extern 17/4/48
               shareable 15/1/39  linear 6/92/53  pub 4721/3413/4402  priv 7239/3080/4300
Bindings       let  mut  move  view 1018/216/116  from
Control        if  else  match 3437/1177/682  is 7278/2816/573  for  in  while 4243/683/369
               loop 285/308/412  break  continue  return
Errors         fail 3397/1776/1269  fails 2295/1005/1330  try 1732/1131/418  catch 1262/905/390
               defer 608/324/144  errdefer 24/0/13
Effects        needs 3649/444/582  provide 401/513/436  suspends 0/5/5
Concurrency    scope  fork 41/11/9
Contracts      requires 26/151/170  ensures 0/5/6  where (in `type … where`)  assert 3910/12598/10
Meta           quote 255/34/241
Literals       true  false  Self (356 pkg, 392 std)  self (only inside `where` rules)
Contextual     default (layer default, `service … default`), dyn (diagnostics only, 0 uses),
               fixpoint (diagnostics only, 0 uses), copy (old `copy struct`, 393 apps)
Reserved, retired   region (r#region exists), inout, as, recur (11 apps, old)
```

- `as` 0 / 0 / 0, `dyn` 0 / 0 / 0, `use`/`import`/`mod`/`unsafe`/`async`/`yield`/`macro`/`comptime` 0 as keywords (Verified).
- `all` and `race` were highlighter keywords in 2026-11 but are ordinary identifiers in app code (367 uses of `all`, e.g. `if all { … }`, Verified).
- `test`, `region` and `requires` are reserved enough to need `r#` as names (Real).

---

## 2. Literals

### Numbers

```blood
// Real: std, thermite, psychoscript ARCHITECTURE.md
0  1_048_576  0x1f  0x8000_0000u32  0x7ff8_0000_0000_0000u64     // decimal, hex, `_` separators
0u8  1u64  2i16  0i8                                            // suffix: u8 u16 u32 u64 i8 i16 i32 i64
0.0  9007199254740992.0  1.0e18f64  100.0f32                     // floats, exponent, f32/f64 suffix
```

| Form | Count (all corpora) | Label |
| --- | ---: | --- |
| unsuffixed decimal | 101,972 | Verified |
| suffixed decimal (`u64` 29,992, `u8` 12,530, `u32` 10,574, `i64` 2,946, `i32` 1,344, `u16` 546, `i16` 32, `i8` 1) | | Verified |
| hex (`0x…`), plain 11,702, suffixed 5,078 | | Verified |
| float, plain 21,858, `f64` 411, `f32` 36 | | Verified |
| `_` separators | 2,221 | Verified |
| binary `0b…`, octal `0o…` | 0 | Verified absence |

```text
// Real: lexer diagnostics
expected a digit after `_`           expected hex digit after `_`
expected `f32` or `f64` after a floating literal                expected exponent digits
expected decimal integer with optional integer suffix          the literal is outside its type's range: …
the literal has no type from its slot: annotate the binding (`let n: u64 = 0`), suffix it (`1u64`), or type the field or parameter it fills
```

`f16` exists as a type (`simd<f16|f32|f64, N>`, Real) but has no literal suffix in use. The reflected literal set is `Unit, Bool, U8…U64, I8…I64, F32, F64, Float, Int, Char, Str` (Real, `std.meta.Literal`).

### Characters

```blood
// Real: thermite tape.blood, crypt gmail.blood
(c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')
'a'..='z' | 'A'..='Z' | '0'..='9' | '-' | '_' => (),
'\n'  '\\'  '\r'
```

A character literal is a `u8` where a byte is expected and a Unicode scalar otherwise (Inferred, medium: compared against `s.byte(i)` everywhere, and `std.meta.Literal.Char { code: u32 }`). 5,085 plain and 696 escaped char literals; no `b'x'` byte-char form (Verified).

### Strings

```blood
// Real: thermite CONTRIBUTING, thorn src/history.blood, crypt activity_events.blood
"invalid version for $name"                 // $ident interpolates
"$name@${step.version}"                     // ${expr} interpolates any expression
"$$reads"                                   // $$ is a literal $
db.prepare("SELECT ${ACTIVITY_COLUMNS} FROM watch_events
    WHERE seq > ?1 AND seq <= ?2")?          // a plain "…" may span lines
b"linux"                                    // byte string: [u8]
c"/proc/self/setgroups"                     // C string: std.ffi.CStr, NUL-terminated
"""
const files = [ … ];
"""                                         // block string: opener then a line break
```

| Form | Count | Label |
| --- | ---: | --- |
| plain `"…"` | 86,669 (434 multi-line) | Verified |
| `b"…"` | 650 | Verified |
| `c"…"` | 78 | Verified |
| `"""…"""` block | 84 | Verified |
| `${expr}` / `$ident` / `$$` | 7,087 / 2,390 / 341 | Verified |
| escapes `\"` `\xHH` `\n` `\t` `\r` `\\` `\u{…}` `\0` | all seen | Verified |

```text
// Real: diagnostics
`\$` is not an escape: write `$$` for a literal `$` in a string (`"$$name"` is `$name`), or `'$'` as a character
do not escape quotes inside `${...}`; write inner literals unescaped
expected one expression in interpolation hole          unexpected `\` in interpolation hole
bare `$_` is a wildcard, not a binding: write `${expr}` for an expression or `$_x` for a name
C string literals cannot contain interpolation holes; format a `str` and convert with `CStr.from_str`
byte strings have no `\u{...}` escape; write each byte as `\xNN`
byte strings hold ASCII only; write a byte above 0x7F as `\xNN`
expected line break after block string opener          block string indentation does not match closer
a string literal has no closing quote: close it on this line, …
`str` has no `+`: interpolate, `"${a}${b}"` or `"${a}y"`, or append to an owned copy, `let s = a.clone(); s.push(b)`
```

So quotes nest inside a hole unescaped: `"${ink(color(1),"36","x")}"` (Real, thorn cli/render.blood). Block strings strip the closer's indentation (Inferred, medium, from "indentation does not match closer"). No raw-string form (Verified absence).

### Booleans, unit

```blood
true  false     // bool
()              // unit; `break ()`, `=> ()`, `let unit: () = ()` (Real)
```

There is no `null`: `Option` (`.None`) stands in.

### Collections

```blood
// Real: thermite cache_tests.blood, tape_json.blood, bpack plan.blood, crypt intent_filing_move.blood
let orders: Vec<Vec<str>> = [["b", "a"], ["a", "b"]]   // list literal: Vec<T> (or a slice where one is expected)
let raw: [u8; 8] = [0; 8]                              // array repeat [x; n]
let a: [u8; 32] = [0u8; 32]
let global: Map<str,str> = ["TARGETARCH": job.arch.clone(), "TARGETOS": "linux"]   // Map literal: [k: v, …]
let custom: Set<str> = []                              // empty list literal typed as a Set
let finished: (jv.Json, jv.Json) = thermite_finish(run, before, progress.last)?   // tuple
finished.0                                             // tuple field
```

```blood
// Real: std/sim_fs.blood, std/meta.blood — list comprehensions with an optional filter
let files: std.Vec<str> = [k.clone() for k: str in fs.disk.files.keys() if simfs_under(k, from)]
let items: std.Vec<std.meta.Pat> = [std.meta.push_pat(mut b, std.meta.PatNode.Bind { name: name.clone() }) for name: str in names];
```

```text
// Real: diagnostics
`k: v` items need a Map slot; a plain list takes values
give an empty `[]` an explicit element type on the binding or target slot
`[x; n]` copies `x` into every element, so its type must copy: …
a `for` clause belongs to a Map or Set literal, not a plain list
```

The comprehension node has a keyed form (`ListItem.Keyed { key, value }`, Real), so `[k: v for x in xs]` builds a Map (Inferred, medium: no corpus use). The last diagnostic reads as if a plain list refuses a `for` clause, which contradicts 4 std uses; its context is **Unknown**.

### Ranges

```blood
// Real: std, crypt
for i: u64 in 0..n { … }           // half-open
s[a..b]                            // slice by range (1,786 uses)
500..=599 => .Unavailable,         // inclusive, in patterns
```

`..=` appears only in patterns (34 / 2 / 0, Verified). Open-ended slices: thermite and psychoscript forbid `s[a..]` ("never `s[a..]`", Real), and "a slice needs both bounds: write `b[i..j]`" (Real diagnostic), but hex writes `platform[..5]` (2 uses), so the lower bound may be left out (Inferred, low).

### Not in the language

Regex, symbol/atom, duration and byte-char literals: none (Verified). Hash literals `#abc123` were in the 2026-11 highlighter and are now refused (`#` starts no token, Real); a definition-hash reference `@#<hex>` exists in the lexer ("expected hash digits after `@#`", Real) with 0 corpus uses.

---

## 3. Bindings and declarations

```blood
// Real: guide rule 1; thermite CONTRIBUTING; std
let x = 1u64                         // locals are mutable: reassign freely
x = x + 1
x += 1
let n: u64 = 0                       // annotation
let (keys, next) = r2_delimited_page(doc)?               // tuple destructuring (564 / 404 / 323)
let LexAcc { text, units, has_wide, pending, invalid } = acc   // struct destructuring
let Tree { data, .. } = move tree                        // `..` ignores the rest; `move` consumes
let .Some(cursor) = next else { break }                  // refutable let: the else must diverge
let _ = try std.sys.Process.run_status(kill)             // discard a value
const tmcli.EXIT_OK: u8 = 0u8                            // constant (type required)
pub const std.rt.STR_CAP: u64 = 2;
```

| Rule | Label |
| --- | --- |
| `let mut` is retired: "removed `mut` from `let` binding" (fix-it); still 61 / 18 / 3 occurrences in older app code | Real + Verified |
| `let .. else` body must end in `fail`, `return`, `break` or `continue` | Real |
| "this `let` pattern can miss: add `else { .. }` …, or use `match`" | Real |
| Shadowing compiles but is linted ("avoid shadowing", "` shadows parameter `") and a name declared twice in one scope is an error | Real |
| A `const` initializer: "literals, other `const`s, and calls the eval stage can run with no `needs` and no allocation"; a const cannot be passed `mut` or hold a linear value | Real |
| No user statics or globals (psychoscript rule 13); constants are the only top-level values | Real |
| Block scoping; a `{ … }` block is an expression | Inferred (high) |

---

## 4. Functions

```blood
// Real: guide canonical package and std
pub fn area(s: Shape) -> i64 fails { std.Malformed } { … }      // return type, failure row
pub fn std.sys.temp_dir() -> str needs { std.sys.Env } { … }    // fully-qualified name
fn event(e: jv.Json) { tmcli.line(e) }                           // no `-> T` means `()`
pub fn std.IoError.with_path(e: std.sys.IoError, label: str) -> std.sys.IoError { … }  // a method: `fn Type.name`
pub fn std.Map.retain<K: std.Eq + std.Hash, V>(mut m: std.Map<K, V>, keep: |K, V| -> bool fails E) fails E { … }
```

The header order is fixed: name, type parameters, parameters, `-> T`, `needs { … }`, `fails { … }`, contracts (`requires`, `ensures`), then the body (Real, every std signature).

### Parameters and argument modes

```blood
// Real: hex ink_core.blood, std/tasks.blood, std/mem.blood
fn stamp(mut dst: [f64], mut count: u64, p: Point, a: f64) { … }   // plain = read borrow; mut = in/out
pub fn Task.join<T, E>(move t: Task<T, E>) -> std.Result<T, E> needs { Tasks } { … }   // move = consume
std.mem.replace(mut tracks[i].notes, Vec.new())                     // call site repeats the mode
f(x, label: v)                                                     // labelled args come after positional ones
```

| Mode | Declared | Passed | Label |
| --- | --- | --- | --- |
| read | `x: T` | `x` | Real |
| exclusive in/out | `mut x: T` (never `x: mut T`) | `mut x` (a place: local, field, `v[i]`) | Real |
| consume | `move x: T` | `move x` | Real |
| view type | `x: view T` (`view` is on the type) | `x` | Real |

```text
// Real: diagnostics
mutability goes before the parameter name: write `mut x: T` instead of `x: mut T`
`view` is not a call-argument modifier: pass `x` directly (arguments borrow by default)
write positional arguments first, or label this argument
a function parameter needs a name: write `_name` for one the body ignores
```

Default parameter values and variadics: none in the corpus (Verified absence; `add` with a default is a codemod step, not syntax). Labelled arguments: the diagnostic establishes them; their declaration side is **Unknown** (Inferred, medium: any parameter name can label).

### Return

```blood
// Real: thorn, std
if !dir(path) { return false }      // early return
return                               // from a `()` function
false                                // tail expression is the result
-> view T from { b }                 // return a borrow of parameter b (see §12)
```

### Closures and function values

```blood
// Real: std/sync/shared.blood, thermite, std/tasks.blood, std/map_table.blood, pkg/ui/view.blood
v.sort_by(|a: T, b: T| -> Ordering { .. })                           // typed params, result, block
apply_twice(1, |n| n + names.len())                                  // inferred params, one expression
out_mx.with_try(|mut po: ParOut| -> bool { … })                      // binder `mut` on a closure param
ch.close_drain(|move m: thermite.WorkerMessage| { thermite_discard_message(move m) })
|x: u64| -> u64 x + 1                                                // typed form with an expression body
fn fork(frame: ScopeFrame, job: || -> ()) -> Task<(), NoError> { … } // zero-arg closure type
pub fn Shared.with<T, R>(s: Shared<T>, f: |T| -> R from { f }) -> R  // closure type with a borrow ceiling
send: fn(move ui.FieldChange) -> Msg                                 // first-class `fn` value type
```

| Rule (Real diagnostics) |
| --- |
| "a closure is second-class: pass a closure literal directly as a call argument … rather than storing a closure" |
| "keep it as a `fn(T) -> R` value, which copies its captures" |
| "expected binder `view`, `mut`, or `move`" (closure parameter binders) |
| "a closure that writes its parameter types and no `-> R` takes Unit, so a one-expression body has no result to give it" |
| "`\|T\| -> U` carries no `needs` clause"; "`fn` values capture no environment or ambient services" |
| "a closure type forwards `fails E`" (`\|K, V\| -> bool fails E`) |

`std.meta.ClosureSpelling` has `Pipe` and `Block` ("a trailing block is expanded into its caller", Real); the spelling of a trailing-block closure is **Unknown** (no corpus use found). No arrow lambdas (`x => …`), no partial application, no pipeline operator (Verified absence).

### Recursion

Ordinary recursion is allowed. Iteration-as-recursion is `loop (state) { … continue(next) }` (§8). "a definition held to totality returns on some path" (Real) shows a totality check exists; which definitions it applies to is **Unknown**.

---

## 5. Types

```blood
// Sketch: every type form, as written in Real code
u8 u16 u32 u64 i8 i16 i32 i64 f16 f32 f64 bool str ()   // built-ins
(u64, str)                    // tuple
[u8; 32]                      // fixed array
[u8]                          // slice (a view)
[[u8]]                        // slice of slices (C ABI parameter, Real diagnostic)
buf<T>                        // runtime buffer owner (inside Vec, Box, Map)
simd<u8, 32>                  // SIMD vector, lane count 1..64
view str  view T              // a borrowed value
Vec<T>  Map<K, V>  Set<T>  Option<T>  Result<T, E>  Box<T>      // std (prelude)
std.ffi.Ptr<u8>  std.ffi.MutPtr<u8>  std.ffi.CStr                 // FFI
|T, U| -> R  |K, mut V| -> ()  || -> ()  |T| -> R from { f }  |T| -> R fails E   // closure types
fn(u32) -> Option<Msg>  fn(move ui.FieldChange) -> Msg            // fn value types
Self                          // inside struct, enum, trait or impl bodies
dyn Shape                     // trait object; no type arguments yet (Real diagnostic, 0 uses)
```

The reflected type grammar (`std.meta.TyNode`, Real): `Unit, Bool, Scalar, Str, Named{def, args}, Slice, Array{len, elem}, Tuple, Variant, Closure, Param, Buf, Any, Fn, Simd{lane, width}, View, Mut, Text, SelfType, ClosureFrom`.

### Annotations, aliases, refinements

```blood
// Real: std/text.blood, std/time.blood, pkg/abi foreign_corpus_tests.blood
let n: u64 = 0
pub type std.text.Ascii = u8 where self < 128;
pub type std.text.Char = u32 where self < 1114112 && (self < 55296 || self > 57343);
pub type std.time.Month = u8 where self >= 1 && self <= 12;
type WirePort = u32 where self > 0
```

`type` declarations are refined types over an unsigned integer base: 11 in the whole corpus, all with `where` (Verified). Whether a plain alias `type A = B` without `where` is accepted: the diagnostic "` with no `where` names only u8, u16, u32 or u64; write its rule after `where`, or use the type itself" says no (Real). No newtypes beyond named structs. Construction: `std.time.Month(x)` traps, `std.time.Month.check(x)` returns `Option` (Real).

### Generics and bounds

```blood
// Real: toolchain pkg/verify, pkg/http, std
priv fn intern_state<S: std.Clone + std.Eq + std.Hash>(mut states: Vec<S>, …) -> u64
pub fn serve_handler<H: Handler + ?Discard>(…)        // ?Discard: may be a linear type
impl<T, I: std.Iter<T>> std.Iter<T> for std.Take<I>
std.buf.new<Node>()  std.json.decode<Progress>(line)  // explicit type arguments at calls
```

```text
// Real: diagnostics
the call's type arguments are missing or ambiguous: write them at the call (`f<u64>(x)`), or annotate the value's type
type arguments written on a value path (`Type<A, B>.method()`) are not built yet
only default bound `Discard` can be relaxed (`?Discard`)
`?Discard` is redundant because …          duplicate bound `…
```

No `where` clauses on generics, no const generics, no associated types, no higher kinds, no type-level operators, no union/intersection/literal types (Verified absence in corpus and `TyNode`). Optionality is `Option<T>`.

---

## 6. Data type declarations

### Structs

```blood
// Real: guide, crypt libs/paper/model.blood, thorn api.blood, thermite tmcli/cli.blood
@derive(Copy)
pub struct Point { x: i64, y: i64 }

@derive(Copy)
pub struct Node {
    tag: Tag
    /// `NO_NODE` for a root.
    parent: u32 = 4294967295        // field default
    end: u32 = 0
}

pub struct Engine { priv options: Options }          // field visibility
pub linear struct Link { client: ws.WsClient  session: Session }   // linear: must be consumed
pub struct AuditCardApp {}                           // empty struct
@derive(cli.Command)
struct tmcli.Args {
    @cli.Command(positional: true) command: Vec<str> // field attribute
    @cli.Command(last_wins: true) stage: Option<str>
    json: bool
}
```

Literals and update:

```blood
// Real: guide, crypt compose.blood, thorn fetch.blood
Point { x: 1, y: 2 }
Task { id, text: text.clone() }                      // field shorthand
Node { end: (ix + 1).to_u32(), ..n }                 // struct update from another value
```

"a literal leaves out a field with no default: write `field: value`, spread a value of the same type with `..base`, or default the field" (Real); "a `linear struct` cannot be updated with `..base`" (Real); "a `[x; n]` default fills only an array field" (Real). No tuple structs (`struct X(…)`: 0, Verified).

### Enums

```blood
// Real: std/option.blood, std/sys.blood, thermite backend_remote.blood
@derive(Copy, Eq, Ord, Hash)
@prelude
pub enum std.Option<T> {
    None,
    Some { value: T },                // record variant
}

pub enum std.sys.SqlValue { Null, Int { value: i64 }, Text { value: str } }

enum thermite.Remote {
    Amazon(thermite.S3)               // positional variant (app code)
    Cloudflare(thermite.R2)
}

@repr(u8)                             // an enum as a bare integer (std/json_value.blood)
```

Construction and access:

```blood
// Real: std/sys/host.blood, thermite CONTRIBUTING
std.Option.Some { value }             // full path, record syntax
.Some(x)  .None  .Ok(x)               // leading-dot shorthand where the type is known
Option.Some(x)                        // type path, positional
fail .TooLarge                        // variants of the function's failure types
```

"No bare `Some(x)` / `None` / `Ok(x)` / `Err(e)`" (psychoscript rule 6, Real). A one-field record variant takes positional syntax (`.Some(v)` builds `Some { value: v }`, Inferred, high). Linear enums: `pub linear enum …` (Real, std); "a `linear` type does not derive" (Real). Recursion through an enum is allowed and stored in counted cells ([memory](memory.md#8-cyclic-and-shared-data)). No GADTs.

### Traits and impls

```blood
// Real: std/num.blood, pkg/ui/step.blood, pkg/verify/conform.blood, pkg/http routes_tests.blood
@deriver(std.meta.derive_ord)
@prelude
pub trait Ord {
    fn cmp(a: Self, b: Self) -> Ordering;
    fn unordered(v: Self) -> bool;
}

pub trait App<Msg> {
    fn on(mut s: Self, msg: Msg) -> ui.Cmd<Msg> from {}
}

impl<S: std.Clone> Project<S, S> for Same<S> { … }

impl Status for http.fixture.Absent {
    fn status() -> u16 { 500 }
}
```

- Trait ops take `Self` as an ordinary parameter; there is no `self` receiver keyword (Real).
- "a trait's ops need nothing: write `needs` on the method of each impl that uses the service" (Real).
- "this `impl` defines neither the trait nor a local head type" (orphan rule, Real).
- `Copy`, `Clone`, `Discard`, `Storable`, `Portable`, `Shareable` are met "by its parts, never by an impl" (Real, std/copy.blood).
- Counts: `trait` 0 / 30 / 25, `impl` 1 / 301 / 241 (Verified). Apps abstract with services instead.

### Deriving

```blood
// Real: corpus
@derive(Copy)                 @derive(std.Eq, std.Show)          @derive(std.Json)
@derive(Route)                // on a function (pkg/http)
@repr(C) @align(16) @derive(abi.C, abi.Metal, abi.Wgsl, abi.Hlsl, Copy)
```

`@derive` uses: 659 / 904 / 508 (Verified). Writing derivers is §14.

### Services and layers (as declarations)

These are Blood's main abstraction and are covered in §11.

---

## 7. Patterns

```blood
// Sketch, every arm form appears in Real code (sources in the table)
match v {
    _ => …                                         // wildcard
    x => …                                         // binding
    0 => …  "b" | "strong" => …  true => …         // literals, or-pattern
    'a'..='z' | 'A'..='Z' => …                     // range over an unsigned scalar or byte
    500..=599 => …
    .Some(v) => …                                  // variant, positional
    .Some { value } => …                           // variant, record shorthand
    std.Option.Some { value: b1 } => …             // full path, field renamed
    rt.Value.Object { keys, values } => …
    .Not { .. } | .WordBound { .. } => …           // `..` ignores remaining fields
    (BreakerState.Closed { failures }, BreakerAct.Fail) => …   // tuple
    MAX_DEPTH => …                                 // a bare const (integer, bool or char literal)
    .Str { value } if gmail_entry_id(value) => …   // guard
}
```

| Form | Example source | Label |
| --- | --- | --- |
| or-pattern `\|` | `regex_pcre.blood:192` | Real |
| range `lo..=hi`, `lo..hi` | `crypt consent_token.blood:61` | Real |
| tuple | `pkg/verify statechart_tests.blood:80` | Real |
| guard `p if cond` | `crypt draft_gmail.blood:88` | Real |
| slice `[a, b, ..rest]` | `std.meta.PatNode.Slice { prefix, rest, suffix }` | Real node, 0 corpus uses (Verified) |
| as-pattern `x @ p` | none | Verified absence |
| type tests, view patterns | none | Verified absence |

```text
// Real: diagnostics
a range pattern matches an unsigned integer or a byte: a signed scalar ranges through a guard (`arm if x >= lo && x <= hi`)
a `const` is a pattern written bare, without braces: write the name alone
a positional pattern names every field: write `_` for one you skip
`..` ends a pattern's fields
a leading-dot arm with `..` or in a `let` needs the variant spelled in full here: write the qualified variant (for example `Enum.Variant { n: nv, .. }`)
pattern bindings cannot be marked `mut`: pattern matching binds a value or copy rather than an in-place mutable alias into the scrutinee
a `match` guard must be a pure read-only expression: it cannot assign, mutate (`mut`), `move`, fail, defer, or call functions with `needs`
the `match` has no arm for a case: name the missing variant …, and use `_` only as a last resort
an earlier `match` arm already covers this one: …
`_ =>` silently handles future variants of `…
```

### `is`: a pattern as a boolean

```blood
// Real: std/sys/host.blood, thorn cli/main.blood, thermite
if std.sys.Env.var(primary) is std.Option.Some { value } && value.len > 0u64 { … }   // binds, chains with &&
while std.sys.Env.arg(i) is .Some { value } { … }
if !(step is .Eof) || value.trim() != "" { fail backend_bad_xml() }                  // negation needs parens
assert result.verdict is .Converged
```

`is` counts 7,278 / 2,816 / 573 (Verified). "`is` tests an enum variant, slice, or range pattern; compare values with `==`"; "`is` binds tighter than `??`" (Real). There is no `if let` or `while let` (0, Verified).

---

## 8. Expressions and control flow

### Blocks and `if`

```blood
// Real: thermite, thorn
let result = if destroy { stage.destroy()? } else { stage.apply_id(plan)? }   // if is an expression
} else if plan.is_none() {
let data = if exists(path) { json(path)? } else { object() }
```

No ternary operator; `if … else` is the expression form. "give the `if` an `else`" when its value is used (Real).

### `match`

```blood
// Real: guide canonical package; thermite apply_workers.blood
match s {
    Shape.Line { a, b } => (b.x - a.x) * (b.y - a.y),
    Shape.Dot => 0,
}
let answer = match move received { .Some(value) => move value, .None => continue }   // consumes
```

Arms end with `,` or a newline after a block (Real). `match move x` (60 / 11 / 0) consumes the scrutinee; without `move`, bindings are views (Real).

### Loops

```blood
// Real: std, thermite, pkg/http routes_tests.blood
while starts - at >= 32 { … }
while true { … }                           // 24 / 12 / 9
loop { if done { break } }                 // 275 / 94 / 196
for i: u64 in 0..n { … }                   // range, optional binder type
for x in xs { … }                          // read views of elements
for b in mut boxes { b = 0 }               // write elements in place (Vec, array, slice)
for c in move entries { … }                // consume elements
for (k, v): (str, str) in pairs { … }      // tuple binder with a type
let at: u64 = loop (i: u64 = 0) {          // loop with named state
    if i >= todos.ids.len() { fail NotFound {} }
    else if todos.ids[i] == id { break i }  // break with a value
    else { continue(i + 1) }                // re-enter with new state
}
let n: u64 = for i: u64 in 0..width { if name.bytes[width + i] == 0 { break i } } else { width };  // for…else
```

| Form | Count | Label |
| --- | --- | --- |
| `loop (…)` with state | 10 / 214 / 215 | Verified |
| `continue(…)` | 1 / 248 / 274 | Verified |
| `recur(…)` (old spelling) | 11 / 0 / 0 | Verified |
| `for … in mut` / `in move` | 37 / 6 / 0, 25 / 8 / 2 | Verified |

```text
// Real: diagnostics
`continue` passes a different number of values than the loop holds: pass every loop value in order, as in `loop (n: u64 = 0) { .. continue(n + 1) }`
a `loop` branch neither `continue`s nor `break`s: end every branch in one of the two
a `for` that breaks with a value needs an `else`: add `else { .. }` so the miss has a value too, or `break ()`
`break` values of different types in one loop: make every `break` one type
the loop writes the source it iterates: iterate `for i in 0..v.len()` and index, or iterate a `.clone()` of the source
iterate directly with `for x in xs { ... }` Blood collections and slices need no `.into_iter()` adapter
```

No labelled loops (no `'label:`, Verified). No do-notation, no `with`/`let … in`.

### Calls, fields, indexing

```blood
// Real: corpus
b.len()  std.Vec.len<u8>(b)           // method call and the same call by path
x.field  t.0  v[i]  v[i].field = x  s[a..b]
v.view_of()  s.byte(i)  x.to_u64()    // conversions are methods (no `as`)
dbg(expr)                             // prints in tests (guide)
```

"`len` and `is_empty` are methods: write `v.len()`" (Real, 0.0.4); older code reads `.len` as a field on `str` and slices ("`.len` is legacy compat", guide).

---

## 9. Operators

No precedence table is published. The binary operators are exactly those of `std.meta.BinOp` and the unary ones `std.meta.UnOp` (Real); the order below is **Inferred (medium)** from Rust-like usage in the corpus (e.g. `(wm & ~prev_w) | wide`, `x & 127`, `a == b && c`) plus the two rules the diagnostics state.

```text
Precedence (high → low)                              Assoc.   Count (all corpora, Verified)
  postfix  f(x)  x.f  x[i]  x?                       left     ? 19,679
  prefix   -x   !x   ~x                              right    ! 15,858   ~ 120
  *  /  %                                            left     * 9,695  / 3,088  % 713
  +  -                                               left     + 24,351  - 14,694
  <<  >>                                             left     << 2,243  >> 3,452
  &                                                  left     & 5,041
  ^                                                  left     ^ 868
  |                                                  left     | (bitwise, beside closure bars)
  ==  !=  <  <=  >  >=                               none?    == 48,359  != 10,475
  is  (pattern test; "binds tighter than `??`")      —        is 10,667
  &&                                                 left     && 20,978
  ||                                                 left     || 16,027
  ??  (fallback on failure or .None)                 right?   ?? 2,223
  ..  ..=  (ranges, slices, patterns)                —        .. 12,109  ..= 36
  =  +=  -=  *=  /=  %=  &=  |=  ^=  <<=  >>=        statement  += 5,297  -= 875  |= 208
```

- Counts are raw token counts: `<<`/`>>` include nested generic closers (`Vec<Vec<str>>`), `||` includes zero-argument closure types, `|` is omitted because closure bars dominate it.
- `+` is numeric only: "`str` has no `+`" (Real). "this type has no such operator: call the method the message names (`a.eq(b)` for `==`, `x.to_u64()` for a cast)" (Real).
- `~x` is bitwise not (`(~63u64)`, Real); `!x` is boolean not.
- `/ 0` and `% 0` always trap; integer `+ - *` and shifts trap on overflow unless the function has `@overflow(wrap)` (Real).
- `x?` and `x ?? y` are the error operators (§10). `->` and `=>` are punctuation, not operators.
- `as` does not exist ("`as` becomes a conversion (`.to_u64()`)", Real).
- User-defined operators and operator overloading: none (Verified absence; `==` on a non-builtin type calls `Eq` per the diagnostic above).

---

## 10. Errors

```blood
// Real: guide rule 3, std/sys/host.blood, thorn, thermite, crypt
pub fn run() needs { std.sys.Stdio } fails { std.sys.IoError } { … }   // the failure row lists types
fail problem("invalid version for $name")                     // raise a value (a call that builds one)
fail tmcli.Usage { message: "$flag needs a value" }           // raise a struct literal
fail .TooLarge                                                // a variant of a declared failure enum
let total = area(s)?                                          // pass a failure on
try {
    std.Option.Some { value: provide { std.os.Libc } { std.os.env(name)? } }
} catch {
    std.NotFound {} => std.Option.None,                       // arms name error types
}
let text: Option<str> = try { .Some(std.sys.Fs.read_text(path)?) } catch { _ => .None }
assert try { let _ = dev.plan()?; false } catch { d => d.code == "E_STAGE_UNKNOWN" }   // bind the error
let got: std.Option<std.sys.Stat> = (try std.sys.Fs.stat_fd(fd0)).ok();   // `try e` → Result
let path = Sys.spool() ?? { return }                          // fallback on failure or .None
let stat = std.sys.Fs.stat(path) ?? fail bad.clone()
let n = parse(x) ?? 0u64
```

| Form | Count (apps / pkg / std) | Label |
| --- | --- | --- |
| `fails { … }` | 2,295 / 1,005 / 1,330 | Verified |
| `fail …` | 3,397 / 1,776 / 1,269 | Verified |
| `try { } catch { }` | 1,143 / 906 / 390 | Verified |
| `try e` (to `Result`) | 563 / 225 / 28 | Verified |
| postfix `?` | ~19,700 | Verified |
| `??` | 1,557 / 592 / 74 | Verified |

```text
// Real: diagnostics
a `fails` entry must name a type: write `fails { std.sys.IoError }` with a `struct` or `enum`, never a service or a value
this `fail` raises a type the signature does not name: add it to the definition's `fails { .. }`, or raise one it declares
a `catch` arm must name its error type (e.g. `Error.Variant { .. }`), not a leading-dot variant
catch-all arm drops the failure: it neither fails again, reports it, nor returns an error value
this `catch` arm names a failure the body cannot raise: delete the arm, or make the body raise it
the operand of `try` is a call or a `{ ... }` block
`??` needs an `Option`-shaped enum: one variant with no fields and one with one
`??` needs a fallback after it: write (f()?)? to unwrap both fails and Option
`x?` returns the empty or error variant early, so the function must return the same enum
Blood uses `fails` instead of panicking `.unwrap()`: use `o.get()?` or `o ?? fallback` …
Blood has no panicking `.expect(msg)`: use `o ?? fail MyError { ... }`, `o.get()?`, or `let .Some(v) = o else { ... }`
failure types must satisfy `Discard` because unwinding drops them on unhandled paths
```

### `defer`, `errdefer`

```blood
// Real: crypt check_mail.blood, thermite, client/evidence.blood
errdefer rollback_quiet(mut db)                 // runs only when a failure leaves the block
defer { let _ = try st.close() }                // runs on every non-trap exit
defer provider.GmailLink.close(move link)       // consumes a linear value at scope exit
```

"a `return`, `break`, `continue` or `?` cannot leave a `defer` body"; "an `errdefer` action cannot fail" (Real). A trap skips both ([memory](memory.md#9-resources-that-are-not-memory)).

### Assertions and traps

```blood
// Real: tests across the corpus
assert total == 18
assert x is P                    // "assert which branch runs (`assert x is P`)"
```

`assert` takes one boolean expression and no message (no `assert e, "msg"` form found, Verified); it resolves through the `std.test.Asserts` service, automatic inside `test` blocks (Real). Traps (bounds, overflow, `requires`, refined constructors) end the process with exit code 101 ([runtime](runtime.md#runtime-facts-from-the-binaries-and-bug-reports)). No `panic`, `finally` or exceptions.

---

## 11. Effects, async and concurrency

### Services, rows, providers

```blood
// Real: std/sys/host.blood, std/sys.blood, thorn src/api.blood + native.blood, std/sys/dns.blood
pub service std.sys.Stdio {
    fn read_in(mut into: std.bytes.Bytes) -> u64 fails { std.sys.IoError };
    fn eprintln(s: str);
}
pub service std.sys.Sleep {
    suspends fn sleep(ns: u64);                         // an op that may pause the task
}
pub service std.Unsafe {}                               // an empty capability

pub layer Silent: Events { fn emit(update: Progress) { () } }        // layer L: Service { ops }
priv layer Spool: Events needs { Runtime } { fn emit(update: Progress) { … } }
pub layer std.sys.MemDnsStore(): std.sys.DnsTable {                  // parameters and state
    let store: std.sync.Shared<std.sync.Mutex<std.sys.DnsRecords>> = std.sync.Shared.new_mutex<std.sys.DnsRecords>(empty_dns_records());
    fn lookup(host: str) -> std.Vec<str> fails { std.sys.DnsError } { mem_dns_lookup(store, host)? }
}
pub layer Runtime = { thorn.Native, std.mem.Arena }                  // a group of layers
bundle B = { L1, L2 }                                                // the bundle spelling (diagnostic form)

fn f() -> R needs { std.sys.Fs, std.tasks.Tasks } fails { E } { … }  // capability row
provide { std.sys.Host } { run()? }                                  // install layers for a block
provide { thermite.WorkerInbox, std.tasks.Tasks = std.tasks.BlockingTasks } { … }   // S = L wiring
let rc = provide { std.sys.SleepSys } { std.sys.SleepSys.usleep(us) }               // provide is an expression
Users.name_of(id)?                                                   // calling an op names the service
```

| Form | Count (apps / pkg / std) | Label |
| --- | --- | --- |
| `needs { … }` | 3,649 / 444 / 582 | Verified |
| `provide { … }` | 401 / 513 / 436 | Verified |
| `service` decl, incl. extern | 140 / 16 / 78 | Verified |
| `layer` | 163 / 33 / 33 | Verified |
| `layer X = { … }` group | 5 / 0 / 4 | Verified |
| `bundle` keyword | 0 declarations (the 6 app tokens are a local variable named `bundle`) | Verified |
| `provide { S = L }` | 4 / 5 / 0 | Verified |
| `suspends fn` | 0 / 0 / 4 | Verified |

```text
// Real: diagnostics
a bundle is written `bundle Name = { A, B }`
`needs` names a service, never a layer
a layer states its needs once, on its header: remove `needs` from its ops and write `layer …
… is not a service: a `provide` entry pairs a service with a layer that implements it: write `provide { S = L }`, where `L` is declared `layer L: S`
a `default` names a layer whose header answers the service
`provide { ... }` wires services at run time, so it cannot appear inside a `const`
each service op can be implemented only once in a layer
```

A `layer X = { … }` group also stands in a `needs` row as a bundle: thorn declares `pub layer Machine = { Runtime, Events }` and writes `needs { Machine }` on its functions (Real, thorn `src/native.blood`, `src/history.blood`), which the diagnostic "name a service (`std.sys.Fs`) or a service bundle, never a layer" allows. A service may name a `default` layer; the declaration spelling is **Unknown** (no use). Services can mount other services as members (`tasks: Tasks`, `std.meta.Mount` doc, Real); spelling of a mount in a declaration is **Unknown** (28 / 2 / 3 occurrences of the word `mounts`, none a declaration form we could confirm). There is no `perform`, `resume`, `handle`, `async`, `await` or `yield` (Verified absence).

### Structured concurrency

```blood
// Real: thermite destroy.blood, crypt client/main.blood, std/tasks.blood
scope {
    let task = provide { thermite.WorkerEnv } { fork { thermite_worker(input) } }   // fork → linear Task<T, E>
    let result = thermite_destroy_pool(n - 1, input, mut run, parallel, inline, uses, left)
    let _ = std.tasks.Task.join(move task)
    result
}
let code: u8 = scope(max_concurrency = 7) { … }     // bounded scope (4 / 0 / 18 uses)
Task.cancel(move t)                                  // cancel by consuming the handle
```

```text
// Real: diagnostics
a `Task` spawned inside `scope` cannot outlive that `scope`
expected `max_concurrency = N`
`return` cannot leave a concurrent arm: it runs as its own task
expected at least two concurrent arms
this concurrent construct needs `std.tasks.Tasks`, which the enclosing definition does not hold
```

A multi-arm concurrent construct exists ("concurrent arms"); its spelling is **Unknown** (the 2026-11 highlighter listed `all` and `race`, but no public code writes it). Channels, mutexes, atomics and `Shared` are library types (`std.sync.Channel.new`, `m.with(|mut v: T| …)`), not syntax. `par_map`/`par_for` are std functions.

---

## 12. Ownership and memory syntax

```blood
// Real: std/box.blood, crypt css.blood, std/par_bytes.blood, jv value.blood, std/mem.blood
pub fn std.Box.view<T>(b: std.Box<T>) -> view T from { b } { b.slot[0u64] }   // return a borrow, lender named
priv fn css_value(s: str) -> view str { … }                                     // one lender: `from` implicit
fn jv.Json.field_view(v: jv.Json, key: str) -> Option<view jv.Json> from { v }
pub fn par_line_slices<R: std.Portable>(data: [u8], min_chunk: u64, f: |LineChunk| -> R from {}) -> Vec<R>
pub fn std.mem.replace<T: std.Storable + ?Discard>(mut place: T, move value: T) -> T {
    let old: T = move place                    // `move` on a place empties it
    place = move value
    old
}
x.clone()  v.to_owned()                        // explicit copies (no implicit copy except Copy types)
provide { std.mem.Arena } { … }                // lexical bump region
pub linear struct Task<T, E> { priv inner: TaskInner<T, E> }
@derive(Copy) pub struct Point { … }           // copy on read
copy struct Slot { raw: u64 }                  // older spelling of the same (200 apps lines)
```

| Marker | Where | Count (apps / pkg / std) |
| --- | --- | --- |
| `mut x: T` param / `mut x` arg | signature and call | `mut` 52,538 / 12,240 / 4,966 tokens |
| `move x: T` / `move x` | signature, call, `match move`, `for … in move`, `let y = move x` | 3,036 / 1,785 / 941 |
| `view T` | type | 1,018 / 216 / 116 tokens (many are identifiers named `view`) |
| `-> view T from { p }`, `from {}` on closure types | signature | `from {` 54 / 74 / 102 |
| `linear` | struct/enum | 6 / 92 / 53 |
| `?Discard` | type parameter | 0 / 26 / 151 |
| `.clone()` | expression | 8,980 / 783 / 711 |

There are no `&`/`&mut` references, no lifetime variables, no `Box` keyword (`Box<T>` is a type), no `unsafe` blocks (the capability `std.Unsafe` is a service), and no raw pointer syntax beyond `std.ffi.Ptr<T>`/`MutPtr<T>` (Verified). Full rules: [memory](memory.md#the-model-as-best-we-can-reconstruct-it).

---

## 13. Modules and visibility

```blood
// Real: std (one namespace line per definition), thermite (one per file), guide rule 5
namespace std;
pub fn std.sys.temp_dir() -> str needs { std.sys.Env } { … }   // name written fully qualified
namespace thorn;
priv fn sync_profile(cfg: Config, …) { … }                       // name relative to the namespace
```

- A file is a sequence of items, each under the most recent `namespace x;` (`namespace hexsfx` without `;` also appears, Real). Namespaces are dotted (`http.refusals`).
- **No imports.** `use`, `import`, `mod` are not keywords (0, Verified). Names resolve from the current namespace, the prelude (`@prelude` items such as `Option`, `Vec`, `Eq`) or a full path: "nothing declares this name: fix the spelling, or write it by its full path (`std.x.y`)" (Real).
- Visibility: `pub`, bare and `priv`. "bare items are public (`priv` marks file-private)" (guide); "a `priv` item is visible only in its own file or same-namespace sibling files in the same package" (Real diagnostic). The codemod knows three values: "expected visibility `pub`, `priv`, or `bare`" (Real). Fields take `priv`/`pub` too.
- Packages are directories with a `package.blood` holding a Blood value, workspaces a `workspace.blood`:

```blood
// Real: guide; anomalyco/thorn cli/package.blood (abridged); crypt workspace.blood (abridged)
Package { name: "app" }
entry: "thorn_cli.main"
deps: [Dep { name: "thorn", allow_ffi: true, caps: [.Fs, .Env, .Stdio, .Clock] }]
caps: [.Fs, .Env, .Stdio, .Clock, .Time, .Random, .Net, .Process, .Tty, .Zone, .Sleep]
ffi: .Some { value: Ffi { symbols: ["thorn_*"] } }
Workspace { members: ["pkg/abi", "pkg/tls", "client"], default: ["client"] }
```

Test files are `<module>_tests.blood` beside the module (thermite CONTRIBUTING, Real).

---

## 14. Metaprogramming syntax

### Attributes

```blood
// Real: corpus
@derive(Copy, Eq)       @deriver(std.meta.derive_eq)       @prelude
@inline                 @overflow(wrap)                    @budget(max_heap_allocs = 0)   @budget(max_steps = 100000)
@export("hex_answer")   @repr(C)  @repr(u8)                @align(64)
@target(os = "linux", os = "macos")                        @intrinsic("monotonic_ns")
@indirect  @c_fn("blood_crypt_live_cb")  @c_symbol(…)      @lang("rt_root")   @interior_mut
@std.Json(omit_empty: true) fetch: str = ""                // field attribute of a derivable trait
@Route(body: true, status: 201) new: NewTask               // parameter attribute
@ptr xyz: [f32]                                            // parameter attribute on an extern op (baku)
```

Attribute census (Verified, apps / pkg / std): `@overflow` 542/326/1222, `@derive` 659/904/508, `@inline` 393/386/1127, `@budget` 197/801/135, `@intrinsic` 0/0/616, `@export` 341/14/0, `@repr` 21/59/91, `@target` 54/0/63, `@indirect` 0/0/21, `@deriver` 0/10/10, `@prelude` 0/0/20, `@std.Name` 0/14/0, `@verify.Statechart` 0/12/0, `@c_fn` 1/2/7, `@c_symbol` 1/2/6, `@lang` 0/0/9, `@std.Json` 7/0/0, `@ptr` 7/0/0, `@interior_mut` 0/0/7, `@cli.Command` 6/0/0, `@align` 0/2/4, `@Route` 0/4/0. Known from diagnostics only: `@objc`, `@objc_super`, `@objc_class`, `@todo("…")`, `@attrs`, `@uses` ("@attrs and @uses require @deriver"), `@cold`. Arguments are `key: value`, `key = value` (`@budget`, `@target`) or positional strings; values are bool, integer, string or a function name (Real, `std.meta.AttrValue`). "`@interior_mut` is written only in the std or compiler realm" (Real).

### Derivers and `quote`

```blood
// Real: toolchain pkg/http/http.blood (full deriver)
@deriver(http.derive_method_cases)
pub trait MethodCases {
    fn count() -> u64
    fn at(i: u64, fallback: Self) -> Self
}

@budget(max_steps = 100000)
pub fn derive_method_cases(s: std.meta.Schema) -> std.meta.DerivePlan {
    let b = std.meta.builder(s)
    let variants = s.variants()
    let target = s.target
    let i = std.meta.param(mut b, 0)
    let at = std.meta.param(mut b, 1)
    let n = variants.len()
    for step: u64 in 0..n {
        let k = n - 1 - step
        let name = variants[k].name
        at = quote { if $i == $k { $target.$name {} } else { $at } }
    }
    std.meta.emit(b, [
        std.meta.ImplFn { name: "at", overflow: std.meta.OverflowMode.Default, body: at },
        std.meta.ImplFn { name: "count", overflow: std.meta.OverflowMode.Default, body: quote { $n } },
    ])
}
```

```blood
// Real: std/meta.blood, std/meta_derive.blood, pkg/verify statechart.blood, std/draw.blood
quote { $base.$field }                         // $x splices a value; a string in member position names a member
quote { match $scrut { ..$arms } }             // ..$xs splices a list
quote { $(s.trait_def).$(sig.name)(mut $tape) }  // $(expr) splices an expression
quote { $tr.$(member)::<$(base)>(..$args) }    // `::<…>` type arguments, only inside quote
quote { [..$items] }
```

```text
// Real: diagnostics
list splice outside a template list (for a slice starting at 0, write `[0..$hi]` or `[..($hi)]`)
a quoted method call's receiver is a `$` splice
a quoted definition names the definition itself and takes no type arguments: quote the call that writes them, as `$(f<u64>(x))`
derive expansion did not settle within 8 rounds
```

`quote` counts 255 / 34 / 241 tokens; `std.meta.` 0 / 1,221 / 3,032 (none in apps, Verified). The quoted tree grammar is `Splice, Lit, Binary, Field, Method, Call, Record, Block, Match, Let, Local` (Real, `std.meta.QuoteTree`).

### Compile-time evaluation

`const` initializers run in the compiler's eval stage ("a constant traps before entry", Verified string). A `fixpoint(max: N) { … }` block exists in the parser ("expected `max:` in `fixpoint(...)`", "`fixpoint` block cannot be empty", "nested `fixpoint` blocks are not allowed", Real) with 0 corpus uses; what it does is **Unknown**. No `comptime`, `macro`, reflection at run time, or code-generation hooks beyond derivers (Verified absence).

---

## 15. Specification and proof syntax

```blood
// Real: std/bytes_ops.blood, std/text_ops.blood, std/tasks.blood
pub fn std.bytes.find(buf: [u8], from: u64, to: u64, needle: [u8]) -> u64
    requires from <= to && to <= buf.len ensures |r| r >= from && r <= to { … }
priv fn det_owner_check(ok: bool) requires ok {}      // requires as an assertion the prover sees
pub type std.time.Nano = u32 where self < 1000000000; // refinement on a type (§5)
```

```blood
// Real: toolchain pkg/verify, guide canonical package
test "shapes" {
    let p = Point { x: 1, y: 2 }
    assert area(Shape.Dot)? == 0
}
test "SegStore seeded concurrent WAL/pack/crash schedule linearizes on every seed" (seed: u64) { … }
fn bench_l4_resize_4k_lanczos3(mut b: std.perf.Bencher) -> u64 { while b.step() { … } }   // bench_* by name
```

| Form | Count (apps / pkg / std) | Label |
| --- | --- | --- |
| `requires` | 26 / 151 / 170 (tokens; ~180 / 199 / 199 by line census) | Verified |
| `ensures \|r\|` | 0 / 5 / 6 | Verified |
| `test "…" { }` | ~457 / ~2,002 / 0 test blocks | Verified |
| `test "…" (seed: u64) { }` | 1 / 1 / 0 | Verified |

```text
// Real: diagnostics
expected contract condition
the checker proved a `requires` or `ensures` law broken here: tighten the law, or make the call satisfy it
a test name is one plain quoted string, with no hole
` checks nothing: no `assert`, `fail`, `?` or check call, so it passes whatever the code does
benchmark function cannot declare `needs`        benchmark function cannot declare `fails`
parameter must be `mut b: std.perf.Bencher` (not move)
a typed hole was reached: write the value it stands for, or run `blood check FILE` for its expected type …
expected unsuffixed hole number   … is reserved: ?N names holes hN
```

Typed holes exist (`?N`; Inferred, medium, from the last two strings; 0 corpus uses). No loop invariants, ghost code, lemmas or tactics (Verified absence). Model checking (`pkg/verify`) is a library ("zero extra keywords", Real).

---

## 16. Foreign interface

```blood
// Real: std/sys.blood, std/sys/host.blood, casket native.blood, std/bits.blood, std/perf.blood, hex answer.blood
@target(os = "linux", os = "macos", os = "wasm")
pub shareable extern service std.sys.SleepSys {                 // shareable: the C functions are thread-safe
    fn usleep(us: i32) -> i32 = "usleep";                        // op = "C symbol"
}
pub extern service std.sys.EnvSys {
    fn getenv(name: str) -> std.Option<str> = "getenv";
    fn getenv_cstr(name: std.ffi.CStr) -> std.Option<str> = "getenv";
}
@target(os = "windows") fn alloc(flags: u32, bytes: u64) -> std.Option<std.ffi.MutPtr<u8>> = "LocalAlloc";   // per-op target
@indirect priv fn call_proc_pid_rusage(fp: u64, pid: i32, flavor: i32, mut out: CRusageInfoV4) -> i32;     // through a function pointer
pub fn std.i16.rotate_left(x: i16, n: i16) -> i16 = @intrinsic("rotate_left");                              // compiler built-in
fn ba_fluid_create(@ptr config: [BaWakeConfig], mut out: u64) -> i32 = "ba_fluid_create";                    // @ptr parameter
@repr(C) pub struct std.sys.TtyMode { words: [u64; 9] }                                                      // C layout
@export("hex_answer")                                                                                       // Blood → C entry point
@budget(max_heap_allocs = 0)
fn answer(mut tape: [f32], sr: f32, hz: f32) -> u32 { … }
@c_fn("blood_crypt_live_cb")                                                                                // a C callback
```

| Rule (Real diagnostics) |
| --- |
| "expected `extern service` after `shareable`"; "expected service after extern" |
| "@objc, @objc_super, @objc_class, @c_symbol and @indirect replace `= "symbol"`"; "at most one … per extern op" |
| "a C symbol is a letter or `_`, then letters, digits, `_`, `$` or `.`" |
| "bare `str` and `view str` cannot cross C ABI; use `std.ffi.CStr` (with `c"..."` literals …)" |
| "exported functions cannot declare a `fails` row"; "exported functions may only need `extern service` host services" |
| "an intrinsic must keep its own signature and live in `std`" |

Counts: `extern service` 17 / 4 / 48, `shareable extern` 6 / 1 / 39, `@export` 341 / 14 / 0 (Verified). The C sources, flags and libraries a package links go in its `package.blood` `ffi` field (§13). Objective-C blocks are typed as `ObjcBlock`, `OnceBlock`, `BlockView` ([runtime](runtime.md#interop-real)).

---

## 17. Language-specific forms

### Refined-type constructors

```blood
// Real: std/time.blood; diagnostic
let month: std.time.Month = std.time.Month((r + 1).to_u8());   // trap form
std.time.Month.check(x)                                       // Option form, derived from the rule
```

### Capability grants in the manifest

`caps: [.Fs, .Net, …]`, `test_caps: […]`, per-dependency `Dep { caps, allow_ffi }`; `.Unsafe` cannot be granted (Real, [effects](effects.md#capabilities-in-the-package-manifest-real)).

### Store-side syntax (`blood find --rules`)

Codemod rules are a small language of their own, read by `blood find --rules FILE` (Real diagnostics): `rename a.* => b.*`, `rename_field Owner.field`, `change_sig`, `retype`, `set_modifier` (`copy`, `linear`, `affine`), `add` (a parameter with a default), `rewrite PATTERN => TEMPLATE in "…"`, plus a `migration { … }` block ("unclosed `migration` block", "unknown migration step"). Exact grammar **Unknown**.

---

## 18. A complete file

A real test file from thermite, chosen because it uses a namespace, a layer implementing a service, nested `provide` blocks, interpolation (including `$$`), `?`, `defer` with `try`, `let _ =`, `is` with a leading-dot variant, `assert`, `!`, method chains and a `try … catch` used as a boolean.

```blood
// Real: anomalyco/thermite blood/embedding/lifecycle_tests.blood (complete)
namespace embedding;

layer Progress: thermite.Events {
    fn event(e: jv.Json) { assert jv.Json.get(e, "event").text().len > 0 }
}

test "a host deploys an approved plan and observes the same stage without a CLI" {
    provide { std.sys.Host, thermite.Native, thermite.JournalMemory } {
        provide { std.sys.ProcSys, rt.Https, rt.CommandBackend, ps.CodeStoreMem, Progress } {
            let root = "${std.sys.temp_dir()}/embed-${std.enc.hex_str(std.sys.Random.bytes(12)?)}"
            std.sys.Fs.create_dir_mode(root, 448)?
            defer { let _ = try std.sys.Fs.remove_tree(root) }
            std.sys.Fs.write("$root/.thermiteignore", [])?
            let stack = thermite.open(root)
            let _ = stack.init(false)?
            let dev = stack.stage("dev")
            let plan = dev.plan()?
            assert plan.diagnostics.len() == 0 && !plan.idle()
            assert jv.Json.index(plan.json, "$$reads").is_none()
            let result = dev.apply(plan)?
            assert result.verdict is .Converged
            assert std.sys.Fs.exists("$root/out/dev/hello.txt")?
            assert jv.Json.get(dev.status()?, "resources").as_u64() == .Some(2)
            assert dev.plan()?.idle()
            assert dev.refresh(false)?.verdict is .Clean
            assert dev.destroy()?.verdict is .Converged
            assert !std.sys.Fs.exists("$root/out/dev/hello.txt")?
            assert jv.Json.get(dev.status()?, "resources").as_u64() == .Some(0)
            let _ = stack.remove_stage("dev", false)?
            assert try { let _ = dev.plan()?; false } catch { d => d.code == "E_STAGE_UNKNOWN" }
        }
    }
}
```

And a sketch that covers the declaration forms the test does not:

```blood
// Sketch, not compiled; every form appears in Real code cited above
namespace shop;

pub type Qty = u32 where self >= 1 && self <= 1000

@derive(Copy, Eq, std.Show)
pub enum Status { Open, Paid { at: u64 }, Cancelled }

@derive(std.Json)
pub struct Order {
    id: u64
    lines: Vec<u32>
    @std.Json(omit_empty: true) note: str = ""
}

pub struct NotFound {}

pub service Orders {
    fn find(id: u64) -> Order fails { NotFound };
    fn save(order: Order);
}

priv layer MemOrders: Orders {
    let store: std.sync.Shared<std.sync.Mutex<Vec<Order>>> = std.sync.Shared.new_mutex<Vec<Order>>(Vec.new())
    fn find(id: u64) -> Order fails { NotFound } { … }
    fn save(order: Order) { … }
}

pub fn total(order: Order) -> u64 {
    let sum = 0u64
    for q in order.lines { sum += q.to_u64() }
    sum
}

pub fn largest(ids: [u64]) -> u64 needs { Orders } fails { NotFound } {
    let best = loop (i: u64 = 0, top: u64 = 0) {
        if i >= ids.len() { break top }
        let t = total(Orders.find(ids[i])?)
        continue(i + 1, if t > top { t } else { top })
    }
    best
}

test "largest order" {
    provide { MemOrders } {
        Orders.save(Order { id: 1, lines: [2, 3] })
        Orders.save(Order { id: 2, lines: [10] })
        assert largest([1u64, 2u64])? == 10
        let missing: u64 = try { largest([9u64])? } catch { NotFound {} => 0u64 }
        assert missing == 0
    }
}
```

---

## 19. Syntax that changed recently or is unstable

### Retired by 0.0.4 (still in older app code)

| Old form | Now | Evidence | Still in corpus |
| --- | --- | --- | --- |
| `x as u64` | `x.to_u64()` | "a form Blood replaced: `as` becomes a conversion" (Real) | 0 |
| `inout x: T` | `mut x: T` | same diagnostic | 0 (only in comments) |
| `region { … }` | `provide { std.mem.Arena } { … }` | same diagnostic | 0 as code |
| `let mut x` | `let x` | "removed `mut` from `let` binding" (fix-it); psychoscript rule 1 | 61 / 18 / 3 |
| `copy struct` / `copy enum` | `@derive(Copy)` | std uses only `@derive(Copy)`; codemod `set_modifier copy` | 200 apps lines, 0 std |
| `x.copy()` | `.clone()`, `.to_owned()` or nothing | "`.copy()` is retired" (Real) | — |
| `recur(next)` | `continue(next)` | std 0.0.4 writes `continue(…)` | 11 apps |
| `.len` field on `str`/slices | `.len()` | guide rule 2 ("`.len` is legacy compat"); thermite still documents `.len` | widespread |
| `namespace x` without `;` | `namespace x;` | hex vs everything else | a few files |
| `x: mut T` | `mut x: T` | "`x: mut T` -> `mut x: T`" fix-it | 0 |
| hash literals `#a1b2c3` (highlighter) | none; `@#<hex>` reference in the lexer | "`#` starts no Blood token" | 0 |

### Parsed but not built yet (Real diagnostics)

- `dyn Trait` with type arguments ("generic trait objects wait for the trait-object runtime"); `dyn` itself: 0 uses.
- Type arguments on a value path, `Type<A, B>.method()`.
- Refined types over `str`, signed bases or aggregates; `T.check(x)` on a `str` refinement.
- "this construct parses but is not implemented: use the shape the message names".
- A view chosen by a conditional "has no legal spelling yet".
- `from {}` on a function returning a static-backed view.

### In diagnostics or highlighter, no public use

`fixpoint(max: N) { }`, the concurrent-arms construct (spelling Unknown), `@objc*`, `@todo("…")`, `default` layers on services, typed holes `?N`, `@#hash`, slice patterns, Map comprehensions, `dyn`.

### Old vendor sketches: never shipped

Kit Langton's 2026-11-08 sketch images (Claimed, [metaprogramming](metaprogramming.md#evidence-two-sketch-images)) and the 2026-11 site show forms that 0.0.4 and the corpus do not have (Verified absence across 1,439 files and the diagnostics):

```blood
// Claimed: sketch images HWoNCTabAAANovm.jpg / HWoNCyjbwAAoKRd.jpg — NOT Blood 0.0.4
fn route(path: str) -> Type fails { BadRoute } {               // functions returning a Type
    let names = path.split("/").filter(s => s.starts_with(":"))   // arrow lambdas `s => …`
    struct { ${ names.map(s => quote { ${s.drop(1)}: str }) } }   // anonymous struct types, splices into types
}
const POST = route("/users/:id/posts/:post")                   // const without a type annotation
type UserPatch = partial(User)                                  // type-level functions
let Some(m) = DATE.match(s)                                     // bare `Some`, refutable let without else
sql<Shop>("…")   fmt("…")   regex("…")                          // type providers
```

| Sketch or site form | Status in 0.0.4 |
| --- | --- |
| `-> Type`, `partial(User)`, `route(…)`, `sql<…>`, `fmt(…)`, `regex(…)` as types | never shipped; derivers on functions instead (`@derive(http.Route)`) |
| `s => expr` lambdas | never shipped; closures are `\|s\| expr` |
| anonymous `struct { … }` types | never shipped (`TyNode` has no anonymous record) |
| `let Some(m) = e` | shipped as `let .Some(m) = e else { … }` |
| `type Port = u16 where 1 <= self` | shipped as written |
| `const BROKEN: Port = 0` | shipped (constant checked by the eval stage, Inferred medium) |
| `let mut pm: u64` (site's bgrep excerpt) | retired (`let pm: u64`) |
| highlighter keywords `region`, `inout`, `as` | retired |
| highlighter keywords `all`, `race` | not keywords in public code; a concurrent-arms construct exists unnamed |
| `#hex` literal | removed |
| `comptime`, `macro` | never existed |

---

## Sources

- `blood` 0.0.4 compiler binary from https://github.com/anomalyco/crypt/releases/tag/toolchain-3e3a92ed-6ad85ad3a: the `blood guide` text, the scaffold `blood new` writes, ~960 backticked diagnostics (lexer, parser, checker, codemod). Static strings only; nothing executed.
- Std source carved from the release's `std-store` (184 files): `std/meta.blood` and `meta_nodes.blood` (the reflected grammar: `BinOp`, `UnOp`, `Literal`, `PatNode`, `TyNode`, `QuoteTree`, `ClosureSpelling`, `ListItem`), `option.blood`, `result.blood`, `text.blood`, `time.blood`, `sys.blood`, `sys/host.blood`, `sys/dns.blood`, `tasks.blood`, `mem.blood`, `box.blood`, `bytes_ops.blood`, `bits.blood`, `perf.blood`, `sim_fs.blood`, `test.blood`, `json.blood`, `draw.blood`
- Toolchain packages: `pkg/http/http.blood`, `routes_tests.blood`, `route.blood`, `refusals/read_reply_body.blood`, `pkg/verify/*`, `pkg/ui/step.blood`, `view.blood`, `pkg/abi/*`, `pkg/image/l4_resize_fast_tests.blood`
- App repos (`anomalyco/thermite`, `crypt`, `thorn`, `hex`, `psychoscript`, `bpack`, `casket`, `baku`); rule files `thermite/blood/CONTRIBUTING.md` and `psychoscript/blood/ARCHITECTURE.md` ("Hard Blood Rules")
- Censuses: token, attribute, operator and literal counts over all 1,439 files with comments and string contents removed (scripts kept with the research scratch material)
- https://blood-lang.org/docs (404 on 2026-12-20); the 2026-11 site highlighter table and Kit Langton's sketch images as recorded on [type-system](type-system.md#the-full-keyword-list-verified) and [metaprogramming](metaprogramming.md#evidence-two-sketch-images)
- Full list: [assessment](assessment.md#sources)
