# Lean 4: runtime

Compiler pipeline, IR, reference counting with reuse, FFI and the split between logical and runtime models. Back to [overview](overview.md). Snippets are copied from the sources unless marked **(sketch)**.

---

## Pipeline

Elaborate → erase types and proofs → LCNF (the new compiler, default since 4.22) → C per module (since 4.30, #12781, C is emitted from LCNF and reset/reuse, borrow inference, boxing and RC insertion run as LCNF passes; the IR still exists and `trace.compiler.ir.result` still prints it, see [memory](memory.md#3-who-frees-and-when)), compiled by a bundled Clang (`leanc`); Lake also has an LLVM bitcode facet (`Backend.llvm`, `bc`). An IR interpreter runs code in the editor and switches to native code where it exists. There is no official JavaScript backend. Erasure is sound because of proof irrelevance: proofs become `lean_box(0)` ([type-system](type-system.md#proof-irrelevance-and-erasure)).

```lean
set_option trace.compiler.ir.result true in
def discardElems : List α → List Unit
  | [] => []
  | x :: xs => () :: discardElems xs
-- IR: isShared x_1 → reuse the cons cell (set x_4[1] := x_7; set x_4[0] := x_6)
--     otherwise    → ctor_1[List.cons] x_6 x_7
```

## Reference counting and reuse ("functional but in-place")

Exact counts allow destructive updates of unshared values and in-place reuse of cells that die just before a same-shaped one is built (the "resurrection hypothesis"). `map f` on an unshared list allocates nothing; unlike static linearity, this works even when only a prefix is unshared.

```lean
def process (str : String) (h : …) :=
  IO.println ((dbgTraceIfShared "String update" str).startPos.set ' ' h)
-- prints "shared RC String update" on stderr only when the string had a second reference
```

Uniqueness is a whole-program property; `dbgTraceIfShared` and the IR trace are the diagnostic tools, plus, since 4.35, `markLinear` with `LEAN_ABORT_ON_NONLINEAR`, which aborts on a copy-on-write of a marked `Array`, `String`, `ByteArray`, `FloatArray`, `Vector` or hash map ([memory](memory.md#dbgtraceifshared-and-marklinear)); and `#eval` misreports sharing.

## Arrays, hash maps and `modify`

`Array.set`, `push`, `swap`, `modify` mutate when unique. The maps docs say hash maps "should be used linearly"; a shared one is copied in full, a tree map only along the path. (`modify`/`modifyGet` on state monads exist for the same reason: [effects](effects.md#monads-and-transformer-order).)

```lean
def addAlias (aliases : HashMap String (Array String)) (key value : String) :=
  aliases.alter key fun prior? => some ((prior?.getD #[]).push value)   -- one reference, in place
```

## Borrowing, `@[extern]`, `@[export]`

Parameters are owned by default; `@&` marks one borrowed. Borrow annotations are mostly inferred; since 4.30 (#12830) a user `@&` on an ordinary (non-`@[extern]`) definition is honoured, though the manual's `@&` docstring still says otherwise, and `@&` on `@[export]` is an error (#13017) ([memory](memory.md#12-escape-hatches)). The FFI is the C ABI and is documented as unstable.

```lean
@[extern "lean_sha256"] opaque sha256 (data : @& ByteArray) : ByteArray   -- (sketch)
@[export my_lean_fn] def myLeanFn (n : UInt64) : UInt64 := n + 1         -- (sketch)
```

```c
lean_obj_res lean_sha256(b_lean_obj_arg data);   // b_ = borrowed, per lean.h
```

## Logical model vs runtime model

Most built-in types have a simple logical definition and a different runtime representation, swapped in by `@[extern]`, `@[implemented_by]` or `@[csimp]` (proved-equal replacements such as `List.mapTR`, `mergeSort`).

| Type | Logical model | Runtime |
| --- | --- | --- |
| `Nat`, `Int` | `zero`/`succ`; `ofNat`/`negSucc` | Tagged 63-bit scalar, else GMP bignum (kernel accelerated too) |
| `UInt8…64`, `Int8…64` | Wrap `BitVec` | Machine ints; boxed in polymorphic positions |
| `String` | `ByteArray` + UTF-8 proof | RC object, byte size, capacity, char length |
| `Array α` | Wraps `List α` | Packed pointer array, in-place when unique |
| `Float` | `Float.Model` over `UInt64` bits | C `double`; `sin`, `exp`… opaque to the kernel |
| `{x // p x}`, `Fin n` | Structure with a proof | Just the value |
| Enums (`Bool`) | Inductive | `uint8_t` |

Using a logical constructor in run-time code (`Array.mk`, `.toList`) is a silent O(n) copy. Arithmetic is total by convention: `x / 0 = 0`, `x % 0 = x`, `Nat` subtraction truncates.

`Task`, the runtime's thread primitive, and `Async` are on [effects](effects.md#tasks-and-async).

## Trade-offs

| Gain | Cost |
| --- | --- |
| Pure semantics with C-like array and string code | Performance depends on invisible uniqueness; one stray reference copies a whole map |
| Deterministic destruction (handles, dropped promises) | Cycles impossible to collect (pure data cannot form them, but `IO.Ref` and closures can, see [memory](memory.md#where-cycles-can-form)); thread-shared objects use atomic counts and are never treated as exclusive, so every in-place update on them copies ([memory](memory.md#11-concurrency)) |
| Proof erasure and zero-cost subtypes | Two models per type; equivalence of `implemented_by` code is unchecked |
| C as the portable target | FFI is C-only (no struct by value); no JS target |

## What we take

- **Logical model + runtime model with proved replacements** (`@[csimp]`), so the standard library's definitions are its contracts while runtime code stays fast ([§1.3](../../design.md#13-effect-as-a-moving-implementation)).
- **FBIP reference counting with reuse.** Still the leading memory candidate ([§12](../../design.md#12-memory-model)).

## What we leave

- **Invisible uniqueness.** A hash map that silently copies when shared is the wrong default for us; we want uniqueness checked where it matters ([§12](../../design.md#12-memory-model)).
- **Total-by-convention arithmetic** (`x / 0 = 0`). Our numeric types should make the precondition a refinement ([§5.2](../../design.md#52-numbers)).
- **C-only FFI and no JS target.** Lean gives no help on our JS backend or TypeScript interop ([§14](../../design.md#14-compilation-and-interop)).

## Sources

- Lean reference manual (https://lean-lang.org/doc/reference/latest/): `Run-Time-Code/` (`Boxing`, `Foreign-Function-Interface`, `Multi-Threaded-Execution`, `Reference-Counting`), `Elaboration-and-Compilation/`, `Basic-Types/` (`Arrays`, `Strings`, `Natural-Numbers`, `Integers`, `Fixed-Precision-Integers`, `Floating-Point-Numbers`, `Maps-and-Sets`, …), `Attributes/`, `platforms/`
- *Functional Programming in Lean*: `Programming___-Proving___-and-Performance/` (`Insertion-Sort-and-Array-Mutation`, `Tail-Recursion`, `Special-Types`, …)
- Ullrich & de Moura, *Counting Immutable Beans* (IFL 2019), abstract only here; [memory](memory.md#sources) read the full text, whose 16-byte header and per-page allocator are superseded (8-byte header; mimalloc since 4.35): https://arxiv.org/abs/1908.05647
- Lean 4.22.0 release notes (new compiler default): https://lean-lang.org/doc/reference/latest/releases/v4.22.0/
- Full page list: [overview](assessment.md#sources)
