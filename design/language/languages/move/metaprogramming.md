# Move: metaprogramming

Move has very little metaprogramming, deliberately: the verifier, the prover and gas metering all want code that is first-order, statically linked and small. What exists is call-site expansion (Sui's hygienic `macro fun` and Aptos `inline fun`, both taking lambdas that never exist at run time), compile-time constant folding, attributes and compilation modes, runtime **type reflection** (a type's address, module and name as a value), and, on Aptos since late 2025, `std::reflect::resolve`, which builds a typed function value from a module and function name given as strings. Code itself is data on chain: bytecode modules are stored in global storage (Aptos) or as package objects (Sui), can be published from inside a transaction, and can be decompiled by tools. The specification language is the richest "meta" layer: it quantifies over types and states and is erased from the bytecode. Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged; trailing comments sometimes ours) or **(sketch)**.

## Type-level computation

None. Types are nominal structs and enums applied to type arguments; there are no type functions, associated types, conditional types or type-level literals. The one type-level analysis is a conservative check that a generic call graph creates finitely many instantiations (see [type-system.md](type-system.md#generics-constraints-and-the-absence-of-traits)), which exists because the VM and prover monomorphize.

## Derived structural types

None. There is no way to compute "the record of `T` with field `f` optional", no mapped types, no row polymorphism. Two consequences show up in practice:

| Need | What Move code does |
| --- | --- |
| A versioned copy of a struct | A new struct (`ConfigV2`), an enum with a new variant at the end, or dynamic fields |
| A "patch" of a struct | Hand-written setter functions in the declaring module |
| A view type for clients | Sui `Display<T>` templates or Aptos `#[view]` functions returning tuples or `copy` structs |

## Compile-time execution

Constants are folded at compile time from literals and arithmetic, boolean, bitwise and equality operators; a constant "cannot currently refer to other constants". **(real, Aptos Move Book, "Constants")**

```move
script {
  const CAP: u64 = 10 * 100 + 1;
  const SHIFTY: u8 = { (1 << 1) * (1 << 2) * (1 << 3) * (1 << 4) };
  const DIV_BY_ZERO: u64 = 1 / 0; // error!
  const SHIFT_BY_A_LOT: u64 = 1 << 100; // error!
}
```

Constants are limited to "the primitive types `bool`, `u8`…`u256`, `address`, and `vector<u8>`". Aptos 2.3 added builtin constants (`MAX_U64`, `MIN_I32`, `__COMPILE_FOR_TESTING__`). There is no general compile-time evaluation of functions.

## Macros and inlining

### Sui `macro fun`

Sui macros are expanded at each call site with typed signatures, hygienic names, and argument expressions substituted unevaluated. "The parameters and return values of `macro` functions are still typed … The upside of this restriction however, is that `macro` functions can be used anywhere a normal function can be used" (Sui Move Reference, "Macro Functions"). **(real)**

```move
macro fun map<$T, $U>($v: vector<$T>, $f: |$T| -> $U): vector<$U> {
    let mut v = $v;
    v.reverse();
    let mut i = 0;
    let mut result = vector[];
    while (!v.is_empty()) {
        result.push_back($f(v.pop_back()));
        i = i + 1;
    };
    result
}

let doubled: vector<u64> = map!(v, |x| 2 * x);
```

| Property | Rule |
| --- | --- |
| Evaluation | By expression: `dup!(\|x, y\| x + y, foo())` calls `foo()` twice unless the macro binds it to a local first |
| Typing | Signature checked at definition; body "not type checked until the macro is expanded" |
| Type parameters | `$T` "can be instantiated with any type (even a reference type `&` or `&mut`), and they will satisfy any constraint"; `_` lets each use pick a different type |
| Hygiene | "macro functions are hygienic"; names in the body resolve where the macro was defined |
| Lambdas | "can only be used directly in the call of a `macro` function. They cannot be bound to a variable" |
| Captures | "Any variable can be captured, including mutable and immutable references" |

The body being checked per expansion gives ad-hoc polymorphism that generics lack: "it compares two values of the generic type `$T` with the `>` operator. A regular generic function could not do this - there is no ability constraint for 'comparable'" (Sui Move Book, "Macros"). The standard library leans on this: `vector` has `do!`, `do_mut!`, `map!`, `filter!`, `fold!`, `zip_do!`, `insertion_sort_by!` and more. "A more extensive syntactic macro system may come in the future."

### Aptos `inline fun`

Aptos inline functions are the same idea with ordinary syntax: "Inline functions are functions whose bodies are expanded in place at the caller location during compile time … they do not appear in Move bytecode." **(real, Aptos Move Book, "Functions")**

```move
public inline fun fold<Accumulator, Element>(
    v: vector<Element>,
    init: Accumulator,
    f: |Accumulator, Element|Accumulator
): Accumulator {
    let accu = init;
    for_each(v, |elem| accu = f(accu, elem));
    accu
}
```

Borrow checking runs after inlining, which makes inline functions strictly more expressive: they may return references into global storage, and `add(&mut x, &x, &x)` is "legal only because of inlining". The flip side: "Avoid using module-private constants/methods in public inline functions. When such inline functions are called outside of that module, an in-place expansion at call site leads to invalid access" — hygiene is about names, not privacy. Function values (Aptos 2.2) now cover many uses that previously needed inlining.

## Attributes and compilation modes

Attributes are fixed by the toolchain; users cannot define new ones that do anything.

| Attribute | Dialect | Effect |
| --- | --- | --- |
| `#[test]`, `#[test_only]`, `#[expected_failure(...)]` | Both | Test code, excluded from published bytecode |
| `#[mode(name, …)]` | Sui | Conditional compilation; "`#[test_only]` ≡ `#[mode(test)]`"; "Enabling any mode (including test) mean the build is not publishable" |
| `#[error]` | Sui | Constant usable as a "clever" abort code |
| `#[persistent]`, `#[module_lock]` | Aptos | Storable function values; reentrancy lock |
| `#[view]`, `#[randomness]`, `#[event]` | Aptos | Read-only API, randomness-consuming entry, event type |
| `#[ext(...)]` | Both | Uninterpreted extension attributes, read by tools (the Sui Prover's `ext(spec(prove, target = …))`) |
| `#[allow(lint(...))]`, `#[lint::skip(...)]` | Both | Linter control |

Sui's mode system is formal: "Let `M` be the set of enabled modes … A declaration x is included in the compilation unit if and only if … `S(x) = ∅` (unannotated) [or] `S(x) ∩ M ≠ ∅`" (Sui Move Reference, "Compilation Modes"). The Sui Prover moved its spec functions onto this mechanism (`#[mode(spec)]`) in 2026.

## The specification language as a meta layer

Spec blocks are compiled with the code, type-checked against it, and erased from bytecode. They are the only place in Move where one can quantify over types (`forall t: type`), over all addresses, and (since 2.4) over program states (`forall S in *`), and the only place to refer to another function's contract as a value (`ensures_of<f>`). Schemas with `apply Schema to *<CoinType> except …` are a pattern-matching macro system over function names. See [verification.md](verification.md#the-specification-language).

## Runtime type reflection

Both dialects can turn a type parameter into a value at run time, because the VM keeps full type information (generics index storage and cannot be erased).

**(real, Aptos `aptos-stdlib/sources/type_info.move`)**

```move
struct TypeInfo has copy, drop, store {
    account_address: address,
    module_name: vector<u8>,
    struct_name: vector<u8>,
}
public native fun type_of<T>(): TypeInfo;
/// Example: 0x1::coin::CoinStore<0x1::aptos_coin::AptosCoin>
public native fun type_name<T>(): String;
```

**(real, Sui Move Book, "Type Reflection")** Sui distinguishes the package where a type was first defined from the one that introduced it in an upgrade:

```move
let defining_type_name: TypeName = type_name::with_defining_ids<T>();
let original_type_name: TypeName = type_name::with_original_ids<T>();
let defining_package: address = type_name::defining_id<T>();
```

What can be done with a `TypeName` is small: "getting a string representation and extracting the module name and address of the type". There is no field enumeration, no generic traversal of a value, and no way to construct a value of a reflected type (construction is module-private anyway). Serialization is structural and automatic: `std::bcs::to_bytes(&v)` works for any value, so BCS is the de facto derived codec (see [runtime.md](runtime.md#serialization-of-values-and-closures)).

## Runtime code reflection

### Late binding by name (Aptos, AIP-133)

`std::reflect::resolve` turns an address, module name and function name into a function value of a statically expected type, or a typed error. **(real, AIP-133)**

```move
module std::reflect {
    public fun resolve<FuncType>(
        addr: address, module_name: &String, func_name: &String
    ): Result<FuncType, ReflectionError>;

    enum ReflectionError has copy, drop, store {
        InvalidIdentifier, FunctionNotFound, FunctionNotAccessible,
        FunctionIncompatibleType, FunctionNotInstantiated
    }
}

let fn : |u64|u64 = reflect::resolve(@std, &string::utf8(b"module"), &string::utf8(b"func")).unwrap();
```

"In order to be accessible, the resolved function must be *public*. This prevents reflection to work around the languages modular encapsulation guarantees." The motivating applications are "bridges and other 'metaprograms', that is programs which instrument other programs". The reference implementation was merged 2025-11-25; the module is present in `aptos-move/framework/move-stdlib/sources/reflect.move`.

### Code as data on chain

| Capability | Aptos | Sui |
| --- | --- | --- |
| Where code lives | Module bytecode stored under an account or code object | Immutable package objects; upgrades publish new ones |
| Publish from Move | `aptos_framework::code` ("code published in the current transaction can be executed only after that transaction ends") | `Publish`/`Upgrade` are PTB commands; authorization via `UpgradeCap` from Move |
| Inspect code from Move | Package metadata resources (not checked in detail) | No |
| Inspect code off chain | `aptos move decompile` (decompiler in the CLI), `verify-package`, `disassemble` | `move-decompiler` crate, `sui move disassemble` |
| Serialized closures | Function values store module + function name + captured values | n/a |

Move code cannot inspect another function's body, quote an expression, or generate code at run time.

## Derivation

There is no `deriving`. Abilities are declared, not derived; `copy`/`drop`/`store` are checked against fields but never added automatically. Equality and (Aptos 2.2+) ordering are built in for every type with `drop`. BCS encoding is built in. Sui `Display<T>` uses string templates over field names, interpreted off chain:

```move
// (sketch, after the Sui Move Book "Object Display" chapter)
display.add(b"name".to_string(), b"{name}".to_string());
display.add(b"image_url".to_string(), b"https://example.com/{img_id}.png".to_string());
```

## DSL support

Little. There is no syntax extension, no operator overloading, and no user-defined literals. Method syntax (`x.f()`, with `use fun` aliases on Sui), index syntax (`v[i]`, `&mut R[addr]` on Aptos) and macros are the extent of embedded-DSL machinery. The one substantial DSL, MSL, is built into the compiler.

## Scorecard against the six goals

| Goal | Move | Evidence |
| --- | --- | --- |
| Dependent types | No | Types never mention values; value properties are spec-only ([type-system.md](type-system.md#dependent-and-refinement-types)) |
| Mapped types | No | No type-level computation |
| Runtime type reflection | Partial | `type_info::type_of<T>()`, `type_name::with_defining_ids<T>()`: identity and name only, no structure |
| Runtime code reflection | Partial (Aptos) / No (Sui) | `std::reflect::resolve` by name with type check; stored closures serialized by name; no access to code structure |
| Literal types | No | Literals are values of `u8`…`u256`, `bool`, `address`, `vector<u8>` |
| Derived structural types | No | New versions of a type are new declarations |

## Options a new language could take

| Option | Gain | Cost |
| --- | --- | --- |
| Typed, hygienic call-site macros (Sui) | Ad-hoc polymorphism and higher-order helpers without runtime closures; bodies type-checked per use | Errors appear at expansion sites; call-by-expression surprises |
| Borrow-check after inlining (Aptos) | Strictly more programs accepted for inlined helpers | Helper signatures no longer describe their reference behaviour |
| Modes as a formal include/exclude set, with "any mode ⇒ not publishable" | Test-only and spec-only code can never reach production | One more axis for build tools |
| Late binding with a statically expected type and a typed failure (AIP-133) | Plugins and bridges without giving up type safety; visibility still enforced | Call graph is open; verification needs behavioral predicates |
| Keep full type info at run time (non-erasable generics) | Types as storage keys and runtime type names for free | No type erasure; more instantiations |
| Specification layer that is erased but compiled with the code | One source of truth for code and proof | Two languages to learn in one file |

## Sources

- Sui Move Reference: [macros](https://move-book.com/reference/functions/macros) (read in full), [modes](https://move-book.com/reference/modes); Sui Move Book: [macros](https://move-book.com/move-basics/macros), [type-reflection](https://move-book.com/move-basics/type-reflection), [display](https://move-book.com/programmability/display); Sui stdlib `vector.move` macro list: https://github.com/MystenLabs/sui/blob/main/crates/sui-framework/packages/move-stdlib/sources/vector.move
- Aptos Move Book: [functions](https://aptos-labs.github.io/move-book/functions.html) (inline, lambdas, function values), [constants](https://aptos-labs.github.io/move-book/constants.html), [modules-and-packages](https://aptos-labs.github.io/move-book/modules-and-packages.html) (programmatic upgrade), [cli](https://aptos-labs.github.io/move-book/cli.html) (decompile, verify-package)
- Aptos `type_info.move`: https://github.com/aptos-labs/aptos-core/blob/main/aptos-move/framework/aptos-stdlib/sources/type_info.move
- AIP-133, "Function Value Reflection in Move": https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-133-function-value-reflection-in-move.md; implementation PR https://github.com/aptos-labs/aptos-core/pull/17892 (merged 2025-11-25)
- AIP-112 (function values, `#[persistent]`): https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-112-function-values-the-move-vm.md
- Sui Prover PR #619 (spec code under `#[mode(spec)]`): https://github.com/asymptotic-code/sui-prover/pull/619
