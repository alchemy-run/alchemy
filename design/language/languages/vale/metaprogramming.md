# Vale: metaprogramming

Back to [overview](overview.md).

Vale's metaprogramming is small: generics that range over more than types (integers, booleans, ownership, mutability, location, functions, type lists), a compile-time **spread operator** `..` that iterates over a type list, **concept functions** (`where func clone(&T)T`) as the only constraint mechanism, and a fixed set of compiler-internal "macros" that derive constructors, `drop`, and similar members, which users switch off with `#!Derive…` attributes. There is no compile-time execution, no user macros, no quoting, no reflection of any kind, and no DSL support. The spread operator stopped working when templates became generics in 2022. Valen plans Zig-style `comptime`; the author's 2025 essay on compile-time regex specialisation (written while at Mojo) is the clearest statement of what he wants from it ([§5](#5-compile-time-execution)).

Snippets are **(real)** (from a cited source) or **(sketch)**.

## 1. Type-level computation

Generic parameters may be types or values. **(real, const-generics-spread)**

```vale
struct Vec<N Int, T> {
  elements [#N]T;
}
```

The post lists allowed parameter kinds: "Booleans, Strings, Functions, Mutability (`imm` vs `mut`), Ownership (own, borrow, share, weak), Location (`inl`, heap), Variability (`vary`, `final`), Type Lists." The typing pass solves generic arguments with a general constraint solver (`Frontend/Solver`); there is no way to compute a type from a value beyond substituting it (`[#N]T`).

## 2. Derived structural types

The **spread operator** `..` turns a type list into fields, the one way to derive a struct's shape from other types. **(real, const-generics-spread, works in 0.2)**

```vale
struct Tup<T RefList> {
  _ ..T;
}
// (int, bool, str) is sugar for Tup<RefList[int, bool, str]>, which expands to
// struct Tup { 0 int; 1 bool; 2 str; }
```

Planned (never built): spread over arguments and calls. **(real, same post, "a sneak peek")**

```vale
func println<T RefList>(args T..) {
  ..print(args..);
  print("\n");
}
```

On main the variadic tuple is commented out, "See TAVWG for what it would take to re-enable variadic tuples" (`tupN.vale`). There are no mapped types, no record operations (pick, omit, merge), and no way to inspect a struct's fields.

## 3. Constraints as required functions

**(real, concept-functions)**

```vale
func battle<T>(attacker T, defender T)
    where func calcDamage(&T, &T)int
{
  damage = calcDamage(attacker, defender);
  return damage;
}
```

A constraint names a function that must be resolvable at the call site for the substituted types; nothing has to declare that it "implements" anything. The same form constrains closures (`where func(&F, &T)R`) and droppability (`where func drop(T)void`), which is how linear types propagate through generic code.

## 4. Compiler-derived members ("macros")

The typing pass has built-in macros that generate code for every struct or interface: constructor, `drop` (`StructDropMacro`, `InterfaceDropMacro`), `as` downcasts, weak `lock`, array `len`/`push`/`pop`, anonymous interface implementations from lambdas (`AnonymousInterfaceMacro`). Users can only turn them off. **(real, PostParserTests)**

```scala
test("Linear struct") {
  val program1 = compile("linear struct Moo { x int; }")
  val myStruct = program1.lookupStruct("Moo")
  Collector.only(myStruct.attributes, {
    case MacroCallS(_, DontCallMacroP, StrI("DeriveStructDrop")) =>
  })
}
```

`imm` structs additionally get `println`, `str`, `hash`, `==` (guide Structs). There is no user-written derivation.

## 5. Compile-time execution

Vale has none. Valen's wish list includes "Zig-style comptime ... Zero-cost compiler-optimized DSLs, anyone?" The author's October 2025 post shows the target with Mojo code: parse a regex at compile time and specialise the matcher. **(real, impossible-optimization, Mojo)**

> The metaprogrammed version is 10x faster than the normal recursive version, and within ~3% of the hand-written version.

It also names why: "these are the only ones that can truly run normal run-time code at compile time" (Mojo, D, Nim, Zig, C++20), and "Deep inside the Mojo compiler, there's a compile-time interpreter that works closely with the instantiator". The benchmark is one program on the author's machine.

## 6. Macros, quoting, staging

None. Vale has no user macros, quasi-quotes or staging.

## 7. Runtime type and code reflection

None. There is no type information at run time beyond vtables for interfaces (downcasting with `as<T>()` returns a `Result`). Code cannot be inspected. Perfect replayability records FFI values, not code.

## 8. DSL support

None beyond UFCS (`a.f(3).g(true)` means `g(f(a, 3), true)`) and string interpolation (`"Fuel was {fuel}."`).

## 9. Scorecard

| Goal | Vale | Valen (planned) |
| --- | --- | --- |
| Dependent types | No | No |
| Mapped types | No | No |
| Runtime type reflection | No (vtables only) | Not discussed |
| Runtime code reflection | No | Not discussed |
| Literal types | No (const generics take literal values, but there are no singleton types) | Not discussed |
| Derived structural types | Partly: `..T` spread over a type list (0.2 only, disabled on main) | `comptime` might cover it |

## Sources

All fetched 2026-12-20.

- verdagon.dev: [const-generics-spread](https://verdagon.dev/blog/const-generics-spread), [concept-functions](https://verdagon.dev/blog/concept-functions), [version-0.2-released](https://verdagon.dev/blog/version-0.2-released), [impossible-optimization](https://verdagon.dev/blog/impossible-optimization), [golden-spike-reviving-vale-valen](https://verdagon.dev/blog/golden-spike-reviving-vale-valen), [generics-compile-times](https://verdagon.dev/blog/generics-compile-times).
- vale.dev guide Structs, Functions, Interfaces, Generics.
- Vale compiler: `Frontend/TypingPass/src/dev/vale/typing/macros/`, `Frontend/PostParsingPass/test/.../PostParserTests.scala`, `Frontend/Builtins/.../tupN.vale`, `Frontend/Solver`.
