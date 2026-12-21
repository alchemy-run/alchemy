# Ship: syntax

This describes the nightly build `e98ead44b84159b0f4e50be1944b5895` (published 2026-12-20). Ship publishes no grammar, keyword list or language reference: every form below was checked against the [book](https://ship-lang.dev/book/) (30 chapters) and the [code reference](https://ship-lang.dev/code/), which shows each definition in both syntaxes.

Ship has two syntaxes for one program. **Surface** is the ML-like syntax people read and write; **Tree** is the canonical S-expression form the codebase store keeps, the form edit batches and compiler verdicts use. Each section shows Surface first and Tree where it differs. Labels: **(real)** copied or lightly abridged from the book or code reference (chapter named); **(sketch)** composed from documented forms; **(unverified)** a form seen only once, only in prose, or only in one of the two syntaxes. Since the build is a nightly with no versions, no "since" markers exist; the site warns that "everything can change without warning — syntax, stdlib, tooling, binary formats".

Back to [overview](overview.md). Deeper semantics: [type-system](type-system.md), [effects](effects.md), [metaprogramming](metaprogramming.md), [memory](memory.md), [tooling](tooling.md), [domain](domain.md).

## 1. Lexical structure

### Comments

```ship
// a line comment                                      (real, `uniqueness`: used for rejected examples)
/// A doc comment: attaches to the next definition     (real, every chapter)
fn scale(value: Int, ?factor: Int = 2): Int = value * factor;
```

```lisp
; a Tree comment                                       (real, `jvm-and-android`: ";;")
;> a compiler verdict on the next form, printed by the daemon   (real, every rejected batch)
(fn scale (doc "Scale a value by an optional factor defaulting to 2")   ; doc comments become (doc "...")
  ((value Int) (?factor Int (= 2))) (returns Int) (* value factor))
```

No block comment form appears in any source (**unknown**). Doc comments are not part of `content_hash`: editing one invalidates no cache ([tooling](tooling.md#the-hash-ladder)).

### Identifiers and naming

```ship
fn task_create(title: String): TaskState            // values and functions: snake_case
type HttpStatus = | Ok | Redirect { location: String; permanent: Bool };   // types, modules, cases: PascalCase
module struct Point { type t = { x: Int; y: Int }; }   // `t` is the conventional name of a module's main type
fn swap_pair('a, 'b)((first, second): ('a, 'b)): ('b, 'a) = (second, first);   // type variables: 'a
fn map('a, 'b, mode 'm, mode 'n)(...)               // mode variables: 'm
:bad_port  :net.refused  :rpc.schema_mismatch       // tags: colon + name, dots allowed
.handle  .seats                                     // field labels as first-class tokens
~lo  ~timeout                                       // named-argument / labelled-tuple labels
Std.Array.Buf.new  ::Std.Sql_2                       // qualified paths; `::` makes a path absolute
```

**(sketch from real forms)** `Std.Syntax.ModuleName` validates module identifiers with an `ensure`; `ModulePath.parse("A..B")` raises `:invalid_module_name` (**real, `modules`**). `_` and `_name` are ignored bindings (`let _ = …`, `let _c = …`).

### Layout and separators

```ship
fn sum_to(n: Int): Int = {          // `=` introduces a body; a block is `{ ... }`
  let mut acc = 0;                  // statements in a block end with `;`
  let mut i = 1;
  while i <= n {
    acc := acc + i;
    i := i + 1
  };                                // `;` after a block statement too
  acc                               // the last expression (no `;`) is the block's value
};                                  // every top-level definition ends with `;`
```

**(real, `mutability`)** Ship is not indentation-sensitive; the code reference prints the same definitions on one line. Inside `test(...)` the items are **comma**-separated arguments, not `;`-separated statements (§15).

### Keywords

No official list exists. These are every reserved-looking word that appears in Surface code in the book and code reference **(compiled from real code; reserved vs contextual is not documented)**:

```text
declarations   fn  let  mut  type  new  module  op  field  expands  mode  contract
               private  seal  embed  sparse  interface  service  struct  behavior  canonical
               database  table  check  api  server  foreign  include  override  open  of  weak
               self  t (receiver type, by convention)
control        if  else  match  when  for  in  while  select  wait  with  error  provide
               comptime  true  false
rows           effects  errors  provides  forbid  ensures  trusted
modes          local  global  shared  unique  aliased  once  many  placed
HTTP (in api)  GET  POST
built-in fns   test  matches  describe_module
directives     #expect  #expect.type  #expect.error  #expect.expand  #expect.allocates
               #observe  #observe.display  #todo  #tail  #name  #builtin  #( )  $( )  #{ }
```

Tree adds its own heads: `mount add do set at returns types modes tags quote splice meta record tuple doc apply class opaque throws pin-id deriver`. No `return`, `break`, `continue`, `loop`, `class`, `async`, `await`, `try`, `catch`, `throw`, `import` or `pub` appears in Surface code.

## 2. Literals

```ship
42   -5   0                          // Int: 64-bit signed
0xff   0x123456   0x8000000000000000 // hex; the last bit pattern is reserved for Option(Int).None
19.5   0.75   1.0                    // Std.Float (also used where F32.of(...) converts)
true   false                         // Bool
()                                   // Unit
"text/html; charset=utf-8"           // String (UTF-8)
"line\n\"quoted\""                   // escapes \n and \" (seen inside a string of Tree source)
f"${r.low}..${r.high}"               // interpolated string: f"...${expr}..."
f"M1 get: ${Std.Array.at(inline, 5) / 2000} ns${if size == 32768 { f"; view" } else { "" }}"
b"GET /index"                        // Std.Bytes literal
b"PK\x03\x04pure-ship-android-apk"   // \xNN byte escapes
:already_done                        // tag (polymorphic variant)
:bad_port(70000)   :inverted(443, 80) // tag with payload
[1, 2, 3]   []                       // Std.Array
(10, 11)   ("seats", 5)              // tuple
(~min = 10, ~max = 52)   (~min, ~max) // labelled tuple; `~min` alone puns a variable
(7, ~tag = "signup", true)           // mixed positional and labelled
Std.Map %{ "https" => 443, "http" => 80 }   // ordered map; keys sorted at compile time
Std.Set %{ "editor", "viewer" }      // set
Account { handle = "ada", plan = "free", seats = 1, bio = Std.Option.None }  // record
TaskState { title, done = false }    // field punning
Rgb(0x123456)                        // newtype constructor
```

**(real: `functions`, `collections`, `tuples`, `records`, `modes`, `variants`, `jvm-and-android`, `databases`)**

```lisp
(Std.Map (=> "a" 1) (=> "b" 2))              ; map literal in Tree
(Std.Map .order ByLength (=> "pear" 1))      ; map with a custom order
(Std.Map (=> "host" 1) (.. base))            ; spread another map (Surface form unverified)
(tuple (~min 1) (~max 2))                    ; labelled tuple
(Account .handle "ada" .seats 1)             ; record construction
```

**(real, `collections`, `tuples`)** Map literals reject duplicate keys, including keys equal under a custom order, at compile time.

Not literals: ranges are a library record (`Std.Range { start = 0, end = n }`), durations are calls (`Std.Time.Duration.hours(1)`), sized numbers are conversions (`F32.of(0.19)`, `Std.U8.clamp(255)`, `Std.Byte.from_int(65)`). No regex, char, raw-string, multi-line-string, numeric-separator or numeric-suffix literal appears (**unknown**; `0x0000_0000` appears only inside a doc comment). CSS has its own literal syntax inside `css { … }` (§17).

## 3. Bindings and declarations

```ship
let ticket = Ticket { id = 7, title = "Fix typo", urgent = false };  // top-level value: a constant

fn demo(): Int = {
  let x = 1;                          // immutable local
  let mut total = 0;                  // mutable local
  total := total + x;                 // assignment needs `mut`
  let (status, mime) = response_metadata(page);        // tuple destructuring
  let (~max = hi, ~min = lo) = bounds;                 // labelled destructuring, any order
  let (~tag, ..) = entry;                              // take one label, ignore the rest
  let first: names.Index = Std.AppendArray.push(names, "oak");  // annotated
  let item @ shared = Std.Share.share(work_item);      // annotated with a mode
  let finisher @ once = fn() { consume_buf(b) };       // a one-shot closure
  let _ = Std.Fiber.OneShot.fill(reply, 42);           // discard
  total
};
```

**(sketch from real lines in `behaviors`, `mutability`, `inference`, `tuples`, `collections`, `shared`, `uniqueness`, `concurrency`)**

```lisp
(let ticket (Ticket .id 7 .title "Fix typo" .urgent false))
(let (mut total) 0)          ; mutable local
(set total (+ total 1))      ; assignment
(let first (type names.Index) (Std.AppendArray.push names "oak"))
```

Rules **(real, `mutability`, `tuples`)**:

```lisp
(add (let (mut total) 0))
;> a top-level value is a constant: only a `let` in a block is (mut name)
;> pattern in `let` binding is refutable: it does not cover `Std.Option.None`
(fn refutable_let_option ((o (Std.Option Int))) (returns Int) (do (let (Std.Option.Some x) o) x))
```

Shadowing by a later `let` is used freely in the book (`let b = …` in nested blocks); whether it is a warning is not documented. A `mut` field of a record is written the same way: `t.count := t.count + delta` (Tree `(set (.count t) …)`), and the write is visible through every alias.

## 4. Functions

### Definition forms

```ship
fn name(user: User) = user.name;                          // return type inferred
fn greet(user) = "Hi, " ++ name(user);                    // parameter types inferred too
fn scale(value: Int, ?factor: Int = 2): Int = value * factor;   // optional parameter with default
fn clamp(value: Int, ~lo: Int, ~hi: Int): Int =           // required named parameters
  if value < lo { lo } else { if value > hi { hi } else { value } };
fn divide(a: Int, b: Int): Int errors [:div_by_zero] =    // rows follow the return type
  if b == 0 { error :div_by_zero } else { a / b };
fn swap_pair('a, 'b)((first, second): ('a, 'b)): ('b, 'a) = (second, first);  // generic + pattern param
fn badge('a: Summarize)(item: 'a): String = f"[${Summarize.summary(item)}]";   // behavior bound
fn status_chip('t: embeds Std.Style.Theme.BasePalette)(theme: 't): Std.Style.Prop.Block(Std.Style.Prop.Common) = …  // embed bound
fn run_shared('a @ shared, 'b @ shared)(work: (fn('a) -> 'b) @ shared, job: 'a): 'b = work(job);  // moded binders
fn map('a, 'b, mode 'm, mode 'n)(option: t('a) @ 'n, ~f: fn('a @ 'n) -> 'b @ 'm): t('b) @ 'm effects [] errors [] = …
```

**(real: `inference`, `functions`, `effects`, `tuples`, `behaviors`, `introduction`, `shared`, code reference `std-option`)**

The full header order is: `fn` [modifier] name, optional generic group `('a, …, mode 'm)`, parameters, then `: Return`, `@ mode`, `effects [...]`, `errors [...]`, `provides [...]`, `forbid [...]`, `ensures …`, `=` body. Metadata sits between parameters and `:` (§14):

```ship
fn sum_to(n: Int, acc: Int) #{ call = TailLoop; }: Int =
  if n <= 0 { acc } else { sum_to(n - 1, acc + n) };
```

```lisp
(fn map (types 'a 'b) (modes 'm 'n)
  ((option (at ('n) (t 'a))) (~f (fn ((at ('n) 'a)) (at ('m) 'b))))
  (returns (at ('m) (t 'b))) (effects) (errors)
  (match option ((Option.Some value) (Option.Some (f value))) (Option.None Option.None)))
```

**(real, `functions`, code reference `std-option`)** Rejected-example blocks in the book also write a block body without `=`: `fn aliased_take(): String { … }` (**unverified** whether accepted outside those examples).

### Modifiers

```ship
fn field green(pixel: t): Int = …              // field function: read as `pixel.green`
fn expands double_expr(expr: Std.Syntax.Expr): Std.Syntax.Expr = twice_code(expr);   // macro
```

**(real, `records`, `comptime`)** Tree: `(fn (field) green …)`, `(fn (expands) double_expr …)`.

### Calls, named arguments, pipes

```ship
scale(4)                        // default used
scale(4, factor = 3)            // optional/named argument by `name = value`
clamp(120, lo = 0, hi = 100)
Std.WebSocket.Server.recv(srv, ~timeout)       // `~timeout` puns a variable of that name
raw |> scale(factor = 3) |> clamp(lo = 0, hi = 100)   // `|>` passes the left side as first argument
Std.Array.map(fragments, f = Std.String.byte_len)    // functions are values
```

**(real, `functions`, `web`, `modes`)** Partial application and sections are not documented.

### Lambdas and closures

```ship
fn(x) { x * 2 }                                    // parameter type inferred
fn(x: Int): Int { x * item.factor }                // annotated, block body
fn(x: Module @ shared): Int = x.id                 // `=` body form
fn() { Std.String.Buf.take(buf) }                  // no parameters
fn(cap, req) { … }                                 // several parameters
```

**(real, `uniqueness`, `concurrency`, `shared`, `rpc`)** Tree: `(fn (x) (* x 2))`. A lambda's parameter passed to a callback that lends `@ local` is itself `@ local`. An expansion print also shows `pure fn!(a) { a.nope }` (**unverified**: generated code, never written by hand in the book).

### Recursion and tail calls

```ship
fn factorial_ct(n: Int): Int = if n <= 1 { 1 } else { n * factorial_ct(n - 1) };   // plain recursion
fn map_inc(xs: IntList) #{ call = TailCons; }: IntList = …    // tail recursion modulo cons
fn is_even(n: Int): Bool = if n == 0 { true } else { #tail(is_odd(n - 1)) };   // guaranteed tail call
fn cold_fallback(x: Int) #{ call = Cold; }: Int = (x + 1) * 100;
```

**(real, `comptime`, `functions`)** Call policies: `TailLoop`, `TailCons`, `Cold`, `Leaf`. Mutual recursion needs no forward declaration (definitions live in a store, not a file).

## 5. Types

```ship
Int   Bool   String   Unit                      // primitives
Std.Float   F32   Std.Byte   Std.Char   Std.Bits   Std.U8.t   Std.NonZeroU32.t   Std.Bytes
Std.Array(Int)   Std.Option(String)   Std.Map(String, Int)   Std.Set(String)   // applied types: F(args)
Std.Array.Buf(Int)   Std.String.Buf   Std.AppendArray(String)   // mutable builders
(Int, String)                                   // tuple
(min: Int, max: Int)   (Int, tag: String, Bool) // labelled tuple
fn(Int) -> Int                                  // function type
fn(): String                                    // zero-argument function type (seen in a parameter)
(fn() -> String) @ once                         // a function type with a mode
(fn(Unit) -> Unit effects [] errors []) @ global   // function type with rows
fn(User) { String @ placed }                    // the printed form of an inferred signature (in #expect.type)
[ :ok(Int) | :err(String) ]                     // closed tag row
[> :rogue ]   [< :color ]                       // at least / at most
'r                                              // row variable
'a   'a: Summarize   'a @ shared                // type variables, bounds, moded binders
Point @ local   String @ global unique          // types with modes
self.Node   a.Node   names.Index   self.nodes.Index   tree.Decl   // instance (path-dependent) types
Std.Map(String, Int, order: ByLength)           // printed form of a map with a custom order
Std.Html.Sink(Std.Html.Static)                  // effect types are types too
Stream(effects [BoardRegion.Patch])             // a type argument that is a row
```

**(real: `collections`, `tuples`, `uniqueness`, `rpc`, `inference`, `variants`, `modes`, `modules`, `introduction`, `datastar-guide`)**

Tree forms **(real)**: `(Std.Option Int)`, `(tuple Int Int)`, `(tuple (~min Int) (~max Int))`, `(fn (Int) Bool)`, `(at (local) User)`, `(at (global unique) String)`, `(tags 'r :old)`, `(tags (:a Int) :b)`, `(types (open 'r))` for a row-polymorphic binder.

Type formers that derive a new record from another:

```ship
type AccountPatch = sparse { ..Account };          // every field Option; Option fields become Option(Option(_))
type SeatSummary = Project(Account, .handle, .seats);   // pick fields by label
```

**(real, `records`)** Not present: string or number literal types (literal patterns never make a `match` on `Int` exhaustive), union and intersection types other than tag rows, higher-kinded type syntax, type-level functions.

## 6. Data type declarations

### Records, variants, newtypes, aliases

```ship
type Account = { handle: String; plan: String; seats: Int; bio: Std.Option(String) };   // `;` between fields
type Tally = { label: String; count: mut Int };                 // mutable field
type Player = { embed pos: Position; embed health: Health; name: String };   // embedded fields promote
type HttpStatus =
  | Ok
  | Redirect { location: String; permanent: Bool }              // record payload
  | Failure { code: Int; message: String };
type Reading = | Missing | Sample(Std.Byte) | Offline;          // positional payload
type Retry = | Stop | Now | Later;
type Pair('a, 'b) = { first: 'a; second: 'b };                  // generic record
type DepTree('a) = | Empty | Branch('a, DepTree('a), DepTree('a));   // recursive generic variant
type ModuleId = new Int;                                        // newtype (nominal, zero-cost)
type PoolIndex #{ ensure = fn(x: Int) { if x < 0 { error :negative(x) } }; } = new Int;   // invariant
```

**(real, `records`, `variants`, `shared`, `mutability`)**

```lisp
(type Unordered (meta (Std.derive (Std.Derive.except Std.Equality Std.Order))) (record (.n Int)))
(type MutResp (record (.status (mut Outcome))))
```

Constructing and reading:

```ship
HttpStatus.Redirect { location = "/book/", permanent = true }   // cases are qualified by their type
Reading.Sample(Std.Byte.from_int(255))
ModuleId(42)
{ a with plan = "pro", seats = new_seats }                      // functional update
hero.x                                                          // promoted from `embed pos`
cfg.server.port                                                 // clashing promoted names must be qualified
pixel.green                                                     // field function
AccountPatch()                                                  // all-None sparse patch
```

**(real, `variants`, `records`)**

### Modules that define a type

```ship
module struct Point {
  fn make(x: Int, y: Int): t = t(x, y);                       // `t(...)` constructs the module's type
  fn shift_x(self: t, by: Int): t = { self with x = self.x + by };   // `self` must be first and of type `t`
  type t = { x: Int; y: Int };
}

module struct Graph {
  type Label = new String;                                    // shared across all graphs
  type self.Node = new Int;                                   // one Node type per Graph value
  fn add_node(self: t): self.Node = { let node = self.Node(self.size); self.size := self.size + 1; node };
  type t = { size: mut Int };
}

module struct Expr {
  type self.ID = self.nodes.Index;                            // instance type aliasing a field's index type
  type t = { nodes: Std.AppendArray(self.Node) };
  …
}
```

**(real, `modules`)** Member order inside a module is free (types may follow the functions that use them).

### Interfaces, behaviors (type classes), services

```ship
module interface Price { op each(): Int; }                      // structural module interface
module interface Store { type Id; type Item; op get(id: Id): Std.Option(Item); op put(id: Id, item: Item): Unit; }

module behavior interface Summarize('a) { op summary(value: 'a): String; }   // a type class
module behavior canonical Summarize(Ticket) {}                  // the one instance resolution picks

module service interface Counter { op next(): Int; }            // an effect (see §11)
module struct MemoryCounter <: Counter { … }                    // `<:` = implements
```

**(real, `modules`, `behaviors`, `effects`)**

```lisp
(module (behavior interface) BadDerivable (types 'a)
  (module (deriver) (let derive BadDerive.derive))              ; a derivable behavior names its deriver
  (op mark ((x 'a)) (returns Int)))
(module (behavior canonical (BadExpandOp Int)) (fn rewrite …))
```

**(real, `cad-and-hashing`)** The Surface spelling of a `deriver` submodule is not shown (**unverified**).

### Deriving

Nothing is written to derive: `Std.Inspect`, `Std.Equality`, `Std.Order`, `Std.Wire.Encode`/`Decode` and `Std.Share` are derived for every eligible type. Opting out is metadata **(real, `serialization`; Tree only)**:

```lisp
(type Secret (meta (Std.derive (Std.Derive.except Std.Wire.Encode))) (record (.pin Int)))
```

The Surface spelling, presumably `type Secret #{ Std.derive = Std.Derive.except(Std.Wire.Encode); } = { pin: Int };`, is never printed (**unverified**).

## 7. Patterns

```ship
match shape {
  | Shape.Point -> "point"                                       // constructor, no payload
  | Shape.Circle { radius = 0 } -> "point"                       // record payload with a literal
  | Shape.Circle { .. } -> "circle"                              // ignore the rest of a record
  | Shape.Rect { width = w, height = h } when w == h -> "square"   // bind fields + guard
  | Shape.Rect { .. } -> "rectangle"
}
match response { | HttpStatus.Redirect { permanent, .. } -> … }  // field punning
match xs { | [] -> "empty" | [x] -> f"only ${x}" | [a, b, ..] -> f"${a} and ${b}" }   // array, one rest
match src { | Operand.Register(RegisterId(r)) -> … }             // nested constructor / newtype
match name { | Std.Option.Some(value) -> value | Std.Option.None -> "anonymous" }
match same { | a.Node(i) -> i }                                  // instance-type constructor
match kind { | _ when kind == gust_mat -> … }                    // wildcard with guard
match x { | :ok(n) -> n | :err(_) -> 0 }                         // tag patterns (sketch)
match dynamic_range(lo, hi) { | r -> … | error :bad_port(p) -> … | error _ -> … }   // error arms
let (first, second) = pair;   let (~tag, ..) = entry;           // tuple patterns in `let`
fn swap_pair('a, 'b)((first, second): ('a, 'b)) = …              // patterns in parameters
if let Shape.Circle { radius = r } = shape when r > 10 { … }    // conditional pattern
matches(tile, Shape.Rect { width = 4, .. })                      // pattern test as a Bool expression
matches(Std.Array.at(events, i), RegisterUse.Read(_))
```

**(real: `pattern-matching`, `variants`, `modules`, `tuples`, `errors`, code reference `sailing`; the tag line is a sketch from the Tree `((:ok n) …)`)**

```lisp
(match numbers ([.. x ..] x) (_ 0))   ;> a case has at most one `..`
(match opt ((Std.Option.Some n) (when (> n 0)) n) (Std.Option.None 0))
(if (matches y (:ok _)) (only_ok y) 0)   ; `matches` narrows `y` to [ :ok(Int) ] (flow-sensitive)
```

**(real, `pattern-matching`, `variants`)** Rules the compiler enforces: exhaustiveness; guarded arms cover nothing ("end with an arm without one"); unreachable arms are errors; `let`, `for` and parameter patterns must be irrefutable; literal patterns never cover a numeric type. No or-patterns, as-patterns, range patterns or view patterns appear (**unknown**).

## 8. Expressions and control flow

```ship
if d > 0 { n / d } else { 0 }                     // if is an expression; braces required
if p < 1 || p > 65535 { error :bad_port(p) };     // no else: Unit
if c1 { … } else { if c2 { … } else { … } }       // the formatter nests; no `else if` is printed
if let Std.Option.Some(x) = opt when x > 0 { … }  // pattern test

match e { | p -> e1 | p2 when g -> e2 }            // arms start with `|`, `->` separates
match { …block… } { | v -> v | error _ -> false }  // match on a block's result (e.g. to catch its errors)
match provide BookDemoDb.test_db() { body } { | res -> res | error _ -> … }

for x in xs { Std.Array.Buf.push(out, x * 2) };   // for over any iterable
for i in Std.Range { start = 0, end = n } { … }   // counted loop
for k in [1, 16, 256] { … }
while i < n { …; i := i + 1 };                    // while loop

{ let a = 1; a + 1 }                              // block expression
{ p with x = 1 }                                  // record update (also a brace form)

select {                                          // wait on several sources; first ready wins
  | v = never -> v == -1
  | Std.Timer.after(Std.Time.Duration.hours(1)) -> true
}
wait reply                                        // block until a OneShot is filled
#tail(is_odd(n - 1))                              // guaranteed tail call
comptime { factorial_ct(6) }                      // compile-time evaluation
```

**(real: `errors`, `pattern-matching`, `databases`, `collections`, `modes`, `concurrency`, `introduction`, `functions`)**

`for` is also an expression in HTML builders: `ul(for item in rows { li(text(item.title)) })` emits one `li` per row into the ambient `Sink` effect **(real, `datastar-guide`)**. There is no `return`, `break` or `continue`, no ternary and no do-notation; effects need none (§11). Tree heads: `(if c a b)`, `(match e (pat body) …)`, `(for (pat xs) body)`, `(while c body)`, `(do s1 s2 …)` for a block.

## 9. Operators

Precedence and associativity are not documented. The formatter parenthesises right-nested `&&` and `++` (`l1_ok && (l2_ok && sig_ok)`, `"#" ++ (a ++ b)`), which suggests both are printed left-associative; the table below lists every operator seen, grouped by kind, without a verified precedence order.

```text
arithmetic     +  -  *  /  %             (Int); unary minus as a literal sign (-5); `0 - x` also used
float ops      +.  /.  (from `open Std.Float.O (+., /.) in …`; others in Std.Float.O unverified)
comparison     ==  !=  <  >  <=  >=      (via Std.Equality / Std.Order behaviors)
boolean        &&  ||                    (negation is the function Std.Bool.not; no `!` operator seen)
string         ++                        (concatenation)
pipe           |>                        (x |> f(a) == f(x, a))
assignment     :=                        (mutable local or `mut` field; Tree `set`)
update         { r with f = v }
mode / index   e @ mode   in types and bindings;  `i @ xs` indexes an array in Std.Array's source
               (Tree `(at xs i)`; **unverified** as general syntax)
implements     <:                        (module struct M <: I, provide P <: I)
map entry      =>                        (inside %{ })
rest / spread  ..                        (patterns, sparse { ..T }, map spread)
label / field  .name   ~name   ?name
quote/splice   #( … )   $( … )
```

**(real: `functions`, `modules` (`+.`), `records`, `collections`, code reference `std-array`)** User-defined operators: a module can export operators such as `+.` (`Std.Float.O`), but the declaration syntax is not shown (**unverified**).

```lisp
(+ a b) (== x y) (&& a b) (++ s t) (set x v) (at xs i)   ; Tree: operators are ordinary heads
```

## 10. Errors

```ship
fn divide(a: Int, b: Int): Int errors [:div_by_zero] =
  if b == 0 { error :div_by_zero } else { a / b };     // raise a tag

fn single_bench(): Std.Array(String) @ global
  effects [Std.Foreign.IO | Std.Files.Write.Service]
  errors [:sqlite(Std.Database.Sqlite.Single.Failure) | :path(String)] = …   // several tags, `|`-separated

fn describe_range(lo: Int, hi: Int): String =         // handle with `error` arms in a match
  match dynamic_range(lo, hi) {
    | r -> f"${r.low}..${r.high}"
    | error :bad_port(p) -> f"bad port ${p}"
    | error :inverted(a, b) -> f"inverted ${a}>${b}"
  };

let json = match Std.Json.encode(order) { | s -> s | error _ -> "" };   // catch-all error arm
Std.Defect.panic("expected a product")                 // a defect: not in any row
#expect.error(divide(10, 0), :div_by_zero)             // assert a raised tag
```

**(real: `effects`, `databases`, `errors`, `serialization`, `modules`)** Propagation is implicit: calling a fallible function adds its tags to the caller's inferred row, and a declared row is checked (`;> is declared to raise :timeout, but divide(n, 0) raises :division_by_zero`). There is no `try`, `catch`, `?`, `finally` or `defer`; cleanup is a provider's `drop` or a `Std.Drop` type (§11–12). Tree: `(error :div_by_zero)`, `(errors :a (:b Int))`, `((error :bad_port p) body)` as a match arm.

Invariants and contracts:

```ship
type PortRange #{ ensure = fn(r: PortRange) { if r.low > r.high { error :inverted(r.low, r.high) } }; } = {
  low: Int #{ ensure = check_port; };            // field-level ensure
  high: Int #{ ensure = check_port; }
};
fn map(…): t('b) @ 'm effects [] errors [] ensures trusted |res| Equality.equal(len(res), len(array)) = …
```

**(real, `errors`, code reference `std-array`)** `ensures |res| expr` is a postcondition; `trusted` accepts it without proof. Tree: `(ensures trusted (res) (Equality.equal (len res) (len array)))`; `(ensures (res) …)` without `trusted` appears only in a rejected example.

## 11. Effects, async and concurrency

### Rows

```ship
fn pair_ids(): (Int, Int) effects [Counter] = (Counter.next(), Counter.next());   // services used
fn check_port(p: Int): Unit effects [] errors [:bad_port(Int)] = …               // `[]` = none
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] = …         // denied transitively
fn render_client_ui(): Unit effects [InForm | Interactive | Sink(Action)] = …    // `|` separates
```

```lisp
(fn bad_ensure ((x Std.Float)) (returns Std.Float) (ensures (res) (== (Libm.fabs res) res)) x)
;> an `ensures` postcondition cannot provide or handle effects
```

**(real, `effects`, `errors`, `introduction`, `datastar-guide`, `cad-and-hashing`)** `provides [Libm]` lists foreign libraries; its Surface position after `errors` is shown only in compiler messages (`… @ placed provides [Libm]`).

### Services and providers

```ship
module service interface Counter { op next(): Int; }

module struct MemoryCounter <: Counter {
  fn drop(self: t @ local, exit: Std.Provided): Unit = ();   // told how the block ended; may not raise
  fn init(start: Int): t = t(value = start);                 // constructor called by `MemoryCounter(10)`
  fn next(self: t @ local): Int = { let cur = self.value; self.value := cur + 1; cur };
  type t = { value: mut Int };
}

provide c = MemoryCounter(10) <: Counter { pair_ids() }          // name the provider value `c`
provide Std.Fiber.Scope <: Std.Fiber.Control { … }               // anonymous provider
provide Std.Fiber.Scope { … }                                    // interface inferred
provide rec = RecordingInstaller <: OtaInstaller, Std.Files.Memory.Writer(store) <: Std.Files.Write.Service { … }
rec.paths()                                                      // call a method on a named provider
```

**(real, `effects`, `introduction`, `concurrency`, `jvm-and-android`)** There is no `handle`/`resume`: an operation is a call into the provided value. Tree: `(module (service interface) Host (op install_apk ((path String)) (returns Unit)))`.

### Fibers, channels, time, workers

```ship
let result = provide Std.Fiber.Scope {
  let main_id = Std.Fiber.Control.current();
  let reply = Std.Fiber.OneShot.new();
  Std.Fiber.Control.fork(fn() { let _ = Std.Fiber.OneShot.fill(reply, 42); Std.Fiber.Control.wake(main_id) });
  Std.Fiber.Control.park();
  wait reply                                        // `wait` is syntax; fork/park/wake are library calls
};
let server = Std.Fiber.spawn(fn() { … });  let _ = Std.Fiber.join(server);
let fired = select { | v = never -> v == -1 | Std.Timer.after(Std.Time.Duration.hours(1)) -> true };
Std.Timer.Virtual.run(fn() { … })                   // deterministic virtual time
let work @ shared = fn(x: Int): Int { x * item.factor };
Std.Worker.async(work, 6)                           // run on the OS worker pool
```

**(real, `concurrency`, `web`, `introduction`)** `select` arms are `| binding = source -> expr` or `| source -> expr`. No `async`/`await`: "Concurrency in Ship is a control effect (`Std.Fiber`), never colored". Cancellation is scope teardown (`Std.Fiber.Scope` tears down siblings); no cancellation syntax exists. Signals (`Std.Signal.Var.new`, `derived`, `batch`) and RPC are libraries ([effects](effects.md#signals)).

## 12. Ownership and memory syntax

```ship
fn length_squared(p: Point @ local): Int = …            // locality: may not escape
fn right(p: Point @ local): Point @ global = …          // result outlives the call
fn run_shared_work(work: (fn(Int) -> Int) @ shared, input: Int): Int = …   // crosses domains
fn consume_buf(buf: Std.String.Buf @ unique): String @ global unique = Std.String.Buf.take(buf);
fn freeze_aliased(buf: Std.String.Buf @ aliased): String = Std.String.Buf.freeze(buf);
fn run_once(work: (fn() -> String) @ once): String = work();
fn for_each_tag(tags: Std.Array(String), visit: (fn(String) -> Unit) @ local): Unit = …
fn map('a, 'b, mode 'm, mode 'n)(array: t('a) @ 'n, ~f: fn('a @ 'n) -> 'b @ 'm): t('b) @ 'm = …   // mode polymorphism
fn next(self: t @ local): Int = …                       // moded receiver
let history: Std.Array.Buf(Check @ shared) = Std.Array.Buf.new();   // mode in a type argument
let item @ shared = Std.Share.share(WorkItem { name = "scale", factor = 7 });   // explicit promotion
```

**(real, `modes`, `uniqueness`, `shared`, code reference `std-array`)** Axes and orders: `@ shared <: @ global <: @ local`, `@ many <: @ once`, `@ unique <: @ aliased`; `@ placed` appears only in inferred types. Tree: `(at (local) T)`, `(at (global unique) String)`, `(at ('n) 'a)`, `(modes 'm 'n)`.

Other memory-related syntax:

```ship
type t #{ escape = Never; uses = Must; } = …    // must-use, non-escaping handle (Surface, from prose)
forbid [Std.Effect.GC]                          // no heap allocation, transitively
#expect.allocates(e, heap: 0)                   // test: exact heap words
```

```lisp
(type t (opaque) (meta (escape Never) (uses Must)))   ; real, `jvm-and-android`
```

No pointers, references, lifetimes, `unsafe` blocks, `box`, `move` or explicit `free` exist; memory is garbage-collected and modes are erased after checking ([memory](memory.md)). `#builtin` intrinsics are restricted to `Std`.

## 13. Modules and visibility

```ship
module Standard { fn each() = 5; }                       // a plain module
module Cart(P: Price) { fn total(count) = count * P.each(); }   // functor
module Shop = Cart(Standard);                            // application
module Outlet = Cart({ fn each() = 3; });                // inline anonymous module argument
module LiveStore = Cached(Audited(MemStore));            // nested application
module BoardRegion = Region(module type { fn render(id: Id, rows: Data): Unit effects [Sink(Action)] = …; });
module SearchScope = Scope(module struct { type t = { query: String }; });

module Step {
  contract {                                             // the module's public signature
    private type Size = new Int;                         // callers read and match, cannot construct
    fn at_least_one(n: Int): Size;
  }
  fn at_least_one(n: Int): Size = Size(if n > 0 { n } else { 1 });
}
module struct Endpoint {
  contract {
    private type t = { host: String; timeout: Int };
    let default_timeout: Int;                            // a value in a contract
    fn connect(host: String, ?timeout: Int = 30): t effects [] errors [:bad_timeout(String)];
    fn wrap('a)(value: 'a): Std.Option('a);
  }
  fn connect(host, timeout) = …;                         // implementation inherits the contract's types
  let default_timeout = 30;
  fn wrap(value) = Std.Option.Some(value);
}
```

**(real, `modules`, `datastar-guide`)** Other forms, each shown once in the book:

```ship
seal type T = …;                         // hide the layout entirely (prose; **unverified** placement)
module Tree;                             // inside a contract: export a child module with its own contract
include Store.Crud                       // splice members; diamonds deduplicate by CAD origin
override …                               // required when included members genuinely clash (form not shown)
interface of M   interface weak of M     // keep or sever CAD identity for an alternative backend
open Std.Float.O (+., /.) in expr        // selective local open
open Std.Html;                           // open a module for the following code
::Std.Sql_2                              // absolute path
```

```lisp
(mount Std)                  ; bring a library into scope for an edit batch
(open Std.Workspace)
(module (struct) Channel (contract …) (#todo "implement Channel"))
(module (table) Orders (scope ::Org.Tenant Account))
(apply Platform.Android.Activity.Extend (module …))   ; functor application in Tree
```

**(real, `modules`, `topic-policies`, `jvm-and-android`)** There are no files, imports or `pub`: a definition's address is its path in the store (`ship:apps/book#BookApp/Chapters/Records/Rgb/green`), and visibility is what a `contract` exposes.

## 14. Metaprogramming syntax

```ship
let fact6 = comptime { factorial_ct(6) };                         // compile-time evaluation
fn twice_code(code: Std.Syntax.Expr): Std.Syntax.Expr = #($(code) + $(code));   // quote, splice
fn expands double_expr(expr: Std.Syntax.Expr): Std.Syntax.Expr = twice_code(expr);   // macro
double_expr(21)                                                   // called like a function
fn saving_sig(): LocalSignal(Bool) = LocalSignal.of(#name(SavingTag));   // a definition's identity as a value
let card_css = css { border: 2px solid #262624; padding: 0.75rem 1rem; };   // an expander DSL (§17)
describe_module(M)                                                // in comptime or a functor body (prose only)
Std.Comptime.fail(target, message)                                // policy error anchored on a symbol (prose only)
```

**(real, `comptime`, `datastar-guide`, `web`)** Tree: `(comptime …)`, `(quote (+ (splice code) (splice code)))`, `(fn (expands) …)`, `(op (expands) rewrite …)` for a type-directed expander on a behavior, `(Std.Name.of OptTag)` for `#name`.

Metadata (attributes) is `#{ key = value; … }` in Surface and `(meta (key value) …)` in Tree:

```ship
fn sum_to(n: Int, acc: Int) #{ call = TailLoop; }: Int = …     // on a function
type PortRange #{ ensure = fn(r: PortRange) { … }; } = { … };   // on a type
low: Int #{ ensure = check_port; };                              // on a field
id: Int #{ database.key = Std.Database.Key.Generated; };         // dotted keys
op toggle(id: Int) #{ status = 204; }: Unit = POST /"cqrs"/"toggle"/{id};   // on an api op
test "name" #{ kind = Pending; task = "my-pending-fix"; } { … }  // on a test
```

```lisp
(meta foreign_float_tag Std.Float (on Type))     ; declare a user metadata key: carries a Float, attaches to types
(type BadMeta (meta (foreign_float_tag 1.0)) (record (.x Int)))
(pin-id …)                                       ; keep a chosen CAD id for a new definition in a batch
```

**(real, `functions`, `errors`, `databases`, `datastar-guide`, `testing`, `cad-and-hashing`)** The Surface form of declaring a metadata key is not shown (**unverified**). Everything that runs at compile time (`comptime`, derivers, expanders, `ensures`, metadata arguments) may perform only `Std.Asset.Build.Service`, `Std.Build.Service`, `Std.Codebase.Read.Service` and `Std.Files.Read.Service`, and may not call foreign code.

## 15. Specification and proof syntax

There is no theorem, lemma or tactic syntax; invariants are run-time `ensure` metadata (proved only for constant inputs), `ensures` postconditions, and the forms below. Tests are syntax.

```ship
let scale_test =
  test(
    "Use the default factor",            // test(name, item, item, …): items are comma-separated
    let result = scale(4),               // `let` items bind for later items
    #observe result,                     // render evidence (only under --observe)
    #expect result == 8                  // assert a Bool
  );

test(
  "…",
  #expect.type(greet, fn(User) { String @ placed }),   // assert an inferred type
  #expect.error(divide(10, 0), :div_by_zero),         // assert a raised tag
  #expect.expand(comptime { twice_code(#(5)) }, #(5 + 5)),   // assert macro output
  #expect.allocates(length_squared(Point { x = 3, y = 4 }), heap: 0),   // assert heap words
  #observe.display(summarize(rel)),                   // render with Std.Display
  #observe (~piped, ~shared),                         // observe a labelled tuple
  { #expect moved.y == 3; #expect p.x == 2 },         // a block item with `;`-separated statements
  provide c = MemoryCounter(10) <: Counter { #expect pair_ids() == (10, 11) }
)

test "name" #{ kind = Pending; task = "my-pending-fix"; } { … }   // pending test, block form
```

**(real, `functions`, `inference`, `effects`, `comptime`, `modes`, `testing`, `introduction`, `modules`)** Tree: `(test "an error nothing handles" (let q (divide 1 0)) (#expect (Std.Equality.equal q 0)))`, `(test "name" (meta (kind Pending) (task "my-pending-fix")) …)`.

Other specification forms:

```ship
fn f(…): T ensures trusted |res| Order.less_or_equal(len(res), len(array)) = …   // postcondition
forbid [Std.Effect.GC]   forbid [Domain.Command]                                 // capability denial
contract { fn send(self: t, msg: String): Int effects [] errors []; }           // signature-first
```

```lisp
(module (struct) Channel
  (contract (type t)
    (fn open ((addr String)) (returns t) (effects) (errors (:net.refused String))))
  (#todo "implement Channel"))     ; stubs trap at run time; blocks `ship merge --into=@live`
```

**(real, code reference `std-array`, `modules`)** `Std.Domain.Prove` verdicts (`Proved`, `Checked`, `Sampled`, `Unknown`) are library values, not syntax ([domain](domain.md)).

## 16. Foreign interface

```lisp
(module (foreign "JVM") PackageInstaller
  (class "android/content/pm/PackageInstaller")
  (module Session (class "android/content/pm/PackageInstaller$Session")
    (type t (opaque) (meta (escape Never) (uses Must)))
    (fn open_write ((self (at (local) t)) (name String) (off Int) (len Int))
      (returns OutputStream) (throws (:android.io "java/io/IOException")))   ; a Java exception becomes a tag
    (fn commit_and_close ((self t) (receiver IntentSender)) (returns Unit))))

(module ShellActivity
  (apply Platform.Android.Activity.Extend          ; subclass a JVM class by functor application
    (module
      (type Fields (record (.view (mut (Std.Option ShellView)) (= Std.Option.None))))   ; field default
      (type Effects (effects ::Effects.Activity))  ; inbound callbacks as an effect interface
      (type Host (effects ::Effects.Host))
      (fn text_input_hide ((self (at (local) (Platform.Android.Activity.Self Fields)))) (returns Unit) …))))
```

**(real, `jvm-and-android`; Tree only, the Surface `module foreign "JVM"` spelling is **unverified**)** C libraries appear as `provides [Libm]` and calls like `Libm.fabs(-1.5)`; how `Libm` is declared is not shown (**unknown**). Compiler intrinsics: `(#builtin (:bits.to_int bits) (~version 1))`, `Std` only **(real, `variants`)**. WebGL shaders are ordinary Ship functions over `F32`, `Vec3`, `Vec4` (`fn vertex(v: VertexInput, u: Std.WebGl.Frame): Varyings`); how a function is selected for GLSL is not shown.

## 17. Language-specific forms

### The store: Tree syntax, edit batches, addresses

The canonical program is a set of Tree definitions in the workspace database (`.ship/`), edited by batches:

```lisp
(mount Std)                                     ; libraries in scope
(open Std.Workspace)
(add                                            ; add or replace definitions
  (fn scale (doc "Scale a value by an optional factor defaulting to 2")
    ((value Int) (?factor Int (= 2))) (returns Int) (* value factor))
  ;> is declared to raise nothing, but `divide(n, 0)` raises :division_by_zero
  (fn sealed ((n Int)) (returns Int) (errors) (divide n 0)))
```

```bash
ship edit def add apps/demo@live --into App '(fn scale …)' --why "Functions and pipes"
ship check apps/rpn -t @live
ship test apps/demo@live --mode both
ship query apps/tasks '(!diff)' -t @docs/guide --diff=@live
ship merge --into=@live
```

**(real, `tuples`, `topic-policies`, [tooling](tooling.md))** Addresses:

```text
apps/demo@live                                       a scope on a topic
ship:apps/book#BookApp/Chapters/Records/Rgb/green    a definition
ship:bootstrap/compiler#Modes/test:<url-encoded test name>   a test
ship:app@live#M/Point                                a definition on a topic (in verdicts)
```

Tree conventions **(real)**: a field label is `.name` (`(.done t)` reads, `(with t .done true)` updates, `(Account .handle "ada")` constructs); a named argument is `(~f fn)`; an optional parameter `(?factor Int (= 2))`; a block `(do …)`; an array `[a b]` or `[(…) (…)]`.

### Query and gate patterns

```lisp
_            ; one node
_*           ; any sequence
(#todo _*)                    ; a contract stub
(!diff)  (!diff .kind test)   ; any changed definition / of a kind
(!added pat)  (!removed pat)  ; subtrees introduced / deleted
(!changed before after)       ; subtrees modified
(!only pat …)                 ; any change outside the allowed patterns
```

```lisp
; workspace.sexp
(topic (~topic (Topic.Exact TopicName.live)) (~mode (Std.Option.Some Std.Codebase.TopicMode.Whole)) (~export (Std.Option.Some Export.Auto)))
(gate (~topic (Topic.Under (TopicName "docs"))) (~gates [(Gate.Reject (QueryRef.Inline (Std.NonEmptyString "(!only (doc _*))")))]))
```

**(real, `topic-policies`)** Queries are strings inside `Std.NonEmptyString`, not typed values. The same policy can be written as a Ship function with effect `Std.Workspace.Graph` (`Std.Workspace.topic(...)`, `Std.Workspace.gate(...)`).

### Typed databases

```ship
database BookDemoDb: Sqlite {                    // or Postgres: same declaration syntax
  table Workspace {
    id: Int #{ database.key = Std.Database.Key.Generated; };
    seats: Int #{ database.default = Std.Database.Expr.int(5); };
    slug: String #{ database.unique = true; };
    check PositiveSeats #{ database.sql = "seats > 0"; };   // a named CHECK constraint (raw SQL)
  }
}

provide BookDemoDb.test_db() {                   // generated in-memory provider
  BookDemoDb.transaction(fn() {                  // generated transaction
    BookDemoDb.Workspace.insert(BookDemoDb.Workspace.New { slug = "ship-core" })   // `.New`: defaults optional
  })
}
```

```lisp
(module (database Sqlite) BookDemoDb
  (module (table) Workspace
    (column id Int (meta (database.key Std.Database.Key.Generated)))
    (check PositiveSeats (meta (database.sql "seats > 0")))))
(column title (meta (database.pg_type "TEXT") (database.collate "C")))   ; metadata-only override of a derived column
```

**(real, `databases`, `domain-database-guide`)** Inside a `database`, `include` splices tables and journals derived from a `Std.Domain` module ([domain](domain.md)).

### Typed HTTP APIs and servers

```ship
module api CqrsApi /"guide" {                                   // a path prefix
  op events(): Stream(effects [BoardRegion.Patch]) = GET /"cqrs"/"events";
  op toggle(id: Int) #{ status = 204; }: Unit = POST /"cqrs"/"toggle"/{id};   // `{id}` binds a parameter
}
module api NavApi /"guide" {
  op item(id: String): Page = GET /"items"/{id};
  op watch(): Stream(effects [Raw]) = GET /"watch";
}
module server CqrsServer <: CqrsApi {                           // implement the API
  fn events() = { let rows = BoardStore.items(); Stream.of(fn() { BoardRegion.Patch.Outer(rows) }) };
  fn toggle(id) = BoardStore.toggle(id);
}
```

**(real, `datastar-guide`)** Tree: `(module (api) BadNonScopeApi (path "bad-non-scope") (op wrong ((s Int)) (returns Std.Http.Text) (post "wrong")))`. `CqrsApi.client(url)` is derived.

### CSS and HTML

```ship
let card_css = css {
  border: 2px solid #262624;
  padding: 0.75rem 1rem;
  background-color: #efede8;
};
css { color: ${c}; }                    // typed hole: must be a colour-kind Std.Css.Value
css { include s; }                      // include another Std.Css.Class
css { @media $(q) { padding: 1rem; } }  // splice a Std.Css.MediaQuery
css { --label: ${v}; }                  // custom property
Std.Html.section(class = card_css, Std.Html.h1(Std.Html.text(heading)))   // builders are functions
```

**(real, `web`)** Tree: `(css (decl color (hole len)))`, `(css (include s))`, `(css (at media (splice "screen") (decl padding "1rem")))`.

## 18. A complete file

A sketch: Ship has no files, so this is the Surface projection of one module's definitions as `ship edit` would add them. Every form is documented above.

```ship
/// A bounded inventory with a pluggable clock, typed failures and its tests.
module Inventory {
  type Sku = new String;

  type Item = {
    sku: Sku;
    qty: Int #{ ensure = check_qty; };
    note: Std.Option(String)
  };

  type ItemPatch = sparse { ..Item };

  type Change =
    | Restocked { sku: Sku; by: Int }
    | Sold(Sku, Int);

  fn check_qty(q: Int): Unit effects [] errors [:negative_qty(Int)] =
    if q < 0 { error :negative_qty(q) };

  module service interface Clock {
    op now(): Int;
  }

  module struct FixedClock <: Clock {
    fn init(at: Int): t = t(at = at);
    fn drop(self: t @ local, exit: Std.Provided): Unit = ();
    fn now(self: t @ local): Int = self.at;
    type t = { at: Int };
  }

  /// Pair an item with the time it was read, from whichever Clock is provided.
  fn stamped(item: Item): (Int, Item) effects [Clock] = (Clock.now(), item);

  /// Apply a change; selling more than is held is a typed error.
  fn apply(item: Item, change: Change): Item errors [:short(Int) | :negative_qty(Int)] =
    match change {
      | Change.Restocked { by, .. } -> { item with qty = item.qty + by }
      | Change.Sold(_, n) when n > item.qty -> error :short(n - item.qty)
      | Change.Sold(_, n) -> { item with qty = item.qty - n }
    };

  fn summary(item: Item): String =
    match item.sku {
      | Sku(s) -> f"${s}: ${item.qty}${match item.note { | Std.Option.Some(n) -> f" (${n})" | Std.Option.None -> "" }}"
    };

  fn total(items: Std.Array(Item)): Int = {
    let mut sum = 0;
    for i in items { sum := sum + i.qty };
    sum
  };

  let apply_test =
    test(
      "Selling more than is held raises :short",
      let widget = Item { sku = Sku("w-1"), qty = 3, note = Std.Option.None },
      #expect apply(widget, Change.Restocked { sku = Sku("w-1"), by = 2 }).qty == 5,
      #expect.error(apply(widget, Change.Sold(Sku("w-1"), 5)), :short(2)),
      provide FixedClock(42) <: Clock {
        let (at, _) = stamped(widget);
        #expect at == 42
      },
      #expect total([widget, widget]) == 6,
      #expect summary(widget) == "w-1: 3",
      #expect.allocates(check_qty(1), heap: 0)
    );
}
```

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| Everything | Nightly only, no version numbers; the download page: "Everything can change without warning — syntax, stdlib, tooling, binary formats" |
| `.shp` files and a Rust `ship-cli` | The mid-2026 prototype; replaced by the self-hosted compiler and the database store. Its syntax is not documented on the site |
| Surface vs Tree | Tree is canonical and stable under formatting; Surface is a projection, so Surface spelling of Tree-only forms (`deriver`, `meta` declarations, `module foreign`, `Std.derive` metadata, `override`) is not published |
| Pending tests | `test "name" #{ kind = Pending; task = "…"; } { … }` is a recent addition (`Kind = | Run | Pending`); a missing task note fails the run |
| Module-level `#todo` contract stubs | Present; `ship merge --into=@live` refuses them |
| `Std.C.Tree` arena layout | "moving to this layout" (one arena per node kind) |
| `@ shared` | Pending: a shared immutable GC heap and cross-process `memfd` sharing; today `Std.Share.share` marks the copy point |
| Undocumented | Operator precedence, block comments, char literals, numeric separators, shadowing rules, user operator declarations, the general meaning of `i @ xs` |

## Sources

All read 2026-12-20 (scratch copies under the research directory, fetched the same day).

- Book chapters (Markdown at `https://ship-lang.dev/book/<slug>.md`): [introduction](https://ship-lang.dev/book/introduction/), [inference](https://ship-lang.dev/book/inference/), [functions](https://ship-lang.dev/book/functions/), [pattern-matching](https://ship-lang.dev/book/pattern-matching/), [records](https://ship-lang.dev/book/records/), [variants](https://ship-lang.dev/book/variants/), [tuples](https://ship-lang.dev/book/tuples/), [collections](https://ship-lang.dev/book/collections/), [mutability](https://ship-lang.dev/book/mutability/), [modules](https://ship-lang.dev/book/modules/), [behaviors](https://ship-lang.dev/book/behaviors/), [modes](https://ship-lang.dev/book/modes/), [errors](https://ship-lang.dev/book/errors/), [comptime](https://ship-lang.dev/book/comptime/), [effects](https://ship-lang.dev/book/effects/), [concurrency](https://ship-lang.dev/book/concurrency/), [serialization](https://ship-lang.dev/book/serialization/), [testing](https://ship-lang.dev/book/testing/), [web](https://ship-lang.dev/book/web/), [databases](https://ship-lang.dev/book/databases/), [cad-and-hashing](https://ship-lang.dev/book/cad-and-hashing/), [datastar-guide](https://ship-lang.dev/book/datastar-guide/), [topic-policies](https://ship-lang.dev/book/topic-policies/), [domain-modeling](https://ship-lang.dev/book/domain-modeling/), [domain-database-guide](https://ship-lang.dev/book/domain-database-guide/), [shared](https://ship-lang.dev/book/shared/), [uniqueness](https://ship-lang.dev/book/uniqueness/), [rpc](https://ship-lang.dev/book/rpc/), [shared-tui-browser](https://ship-lang.dev/book/shared-tui-browser/), [jvm-and-android](https://ship-lang.dev/book/jvm-and-android/).
- Code reference (Surface and Tree side by side): [index](https://ship-lang.dev/code/), [std-option](https://ship-lang.dev/code/std-option/), [std-array](https://ship-lang.dev/code/std-array/), [sailing](https://ship-lang.dev/code/sailing/), [modes](https://ship-lang.dev/code/modes/), [uniqueness](https://ship-lang.dev/code/uniqueness/), [shared](https://ship-lang.dev/code/shared/), [effects](https://ship-lang.dev/code/effects/), [concurrency](https://ship-lang.dev/code/concurrency/).
- [Download page](https://ship-lang.dev/download/) and [releases.json](https://ship-lang.dev/releases.json) (build id, warning); [search index](https://ship-lang.dev/search/) (no grammar or reference pages exist).
- In this folder: [assessment](assessment.md#sources) for the full source list and what was unavailable.
