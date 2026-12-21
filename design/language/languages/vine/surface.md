# Vine: surface

Syntax, modules, control flow, patterns, conditions and methods. Back to [overview](overview.md). Types and traits are on [type-system](type-system.md). Snippets are copied from the docs or repo; features marked *(source only)* are not in the docs.

---

## The usual

Rust-flavoured, expression-oriented, statically typed, type parameters in square brackets.

```vi
1 + 2 * 3                    // N32
true and !(false or 1 == 2)  // short-circuiting
[1, 2, 3] ++ [4, 5, 6]       // List concat, O(1)
"12 + 34 = {12 + 34}"        // interpolation
(1, 2).0
let x = 5; x += 1;
```

Every program is `pub fn main(&io: &IO) { io.println("Hello, world!"); }`: `main` receives the only `IO` handle ([effects](effects.md)). Variables may be declared without a value (`let x;`) and assigned later; shadowing is scoped.

## Modules

Files are modules; `mod` includes children by path or by convention (`main/main.vi`, `main/messages.vi`); items are private unless `pub`.

```vi
mod messages = "./messages.vi";
use messages::{greeting, farewell};
```

## The root library

`#root` is the standard library; the prelude brings `IO`, numeric types, `List`, `String`, `Option`/`Result`, `Fork`/`Drop`, `swap`/`replace`/`black_box`, and `debug` into scope. Modules: `data` (List, Array, Map, Set, Heap, 20 iterator adapters), `numeric` (N32, N64, Nat, I32, Int, F32, F64), `ops` (operator traits, ranges, elementwise), `rng` ("Vine programs are deterministic, so all RNGs require a seed"), `unicode`, `debug`, `derive`, `unsafe`, `util`.

## Conditionals: `if`, `when`, `match`

No `else if`; `when` is a multi-way `if`.

```vi
fn count(number: N32) -> String {
  when {
    number == 0 { "zero" }
    number == 1 { "one" }
    number <= 5 { "several" }
    _ { "many" }
  }
}
```

`match` is shown with enums on [type-system](type-system.md#enums).

## Loops, with values

`while`, `for … in`, `loop` (runs once unless you `continue`), `break`/`continue`. Loops can `break value` and carry an `else` for the no-break case (from `vine/examples/primeness.vi`):

```vi
let d = 2;
while d * d <= n {
  if n % d == 0 {
    break Ok(false);
  }
  d += 1;
} else {
  Ok(true)
}
```

Labels on `do`/`loop`/`while`/`for`/`when` targets exist in the parser *(source only)*. `let loop` (a variable whose final assignment is visible in every iteration) is on [type-system](type-system.md#time-travel-sub_min-real-example).

## Patterns

Complete patterns (variables, tuples, objects, structs, `_`, `&`, `~`) go in `let` and parameters; incomplete ones (enum variants) only in `match` and `is`: `let Place({ latitude, longitude }) = pole;`.

## Conditions: `is`, implication, chains

`is` binds along the "true-path"; `impl` is logical implication that also continues the true-path; comparisons chain without short-circuiting.

```vi
if option is Some(value) and value > 0 { ... }

value is Some(value) impl validate(value)    // "null or valid"

1 == 1 < 2 <= 3 > 0 != 5                     // (1==1) & (1<2) & (2<=3) & (3>0) & (0!=5)
```

## Methods

Any `fn .name` is a method; methods in the receiver type's module need no import. A `&` receiver mutates: `x.push_back(4)` is `List::push_back(&x, 4)`.

```vi
mod Shape {
  pub fn .scale(&shape: &Shape, factor: F32) { ... }
}
shape.scale(2.3);
```

## What we take

- **`is` with true-path binding and `impl`** in conditions; `when` as multi-way `if`; loops that `break value` with `else`.

## Sources

- Vine docs: [usual](https://vine.dev/docs/features/usual), [root](https://vine.dev/docs/features/root), [modules](https://vine.dev/docs/features/modules), [variables](https://vine.dev/docs/features/variables), [control-flow](https://vine.dev/docs/features/control-flow/), [blocks](https://vine.dev/docs/features/control-flow/blocks), [conditionals](https://vine.dev/docs/features/control-flow/conditionals), [loops](https://vine.dev/docs/features/control-flow/loops), [patterns](https://vine.dev/docs/features/patterns), [conditions](https://vine.dev/docs/features/conditions), [methods](https://vine.dev/docs/features/methods), [hello-world](https://vine.dev/docs/starting/hello-world)
- Root library API index: https://vine.dev/root/ (navigation and module summaries only)
- Repository: `vine/examples/{primeness,fizzbuzz,hello_world}.vi`, `vine/src/features/{labels,loop_}.rs`
- Full list: [overview](assessment.md#sources)
