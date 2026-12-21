# Hylo: runtime

How Hylo source becomes machine code: a typed SSA intermediate representation (Hylo IR) where the borrow checker runs, a depolymorphization step that turns generic code into monomorphic code either by specialization or by passing run-time type witnesses ("existentialization"), a coroutine lowering for subscripts that needs no heap, and LLVM. There is no garbage collector or runtime library beyond a few C shims. Targets are native (Linux, macOS, Windows; x64 and arm64) and WebAssembly; there is no JavaScript backend. C interop works through an explicit "indirect" calling convention; C++ interop is a goal with a design document only. Back to [overview](overview.md).

Status labels (**Implemented**, **Implemented (old)**, **Specified**, **Planned**) are defined on the [overview](assessment.md#status-labels). Snippets are **(real)** or **(sketch)**.

## Pipeline

The current compiler `hc` (in `hylo-new`, written in Swift 6.3, linking LLVM 23) has these stages, which its test harness can stop after (`stage:parsing`, `stage:typing`, `stage:lowering`, `stage:llvm`, `stage:execution`). **(real, [hylo-new Tests/CompilerTests/README.md](https://github.com/hylo-lang/hylo-new/blob/main/Tests/CompilerTests/README.md))**

```text
source ─parse→ AST ─scope, type check, implicit resolution→ typed AST
       ─lower→ raw Hylo IR
       ─refine: lifetime normalization, definite (de)initialization, exclusivity, yield coherence→ refined IR
       ─optimize: inlining, folding, dead code, control-flow simplification→
       ─depolymorphize: monomorphize or existentialize→ monomorphic IR
       ─LLVM codegen (subscript decomposition here)→ LLVM IR → object file → clang links
```

The IR passes in `hylo-new` are files under `Sources/FrontEnd/IR/Transforms`: `ControlFlowSimplification`, `DeadCodeElimination`, `Depolymorphization`, `ExclusivityAnalysis`, `Folding`, `Inlining`, `LifetimeNormalization`, `RegionClosing`, `YieldCoherence`; abstract interpretation lives in `IR/AbstractInterpreter`. The website's IR reference describes three stages. **(real, [IR reference](https://hylo-lang.org/docs/reference/ir/))**

> A program in raw IR may contain incomplete deinitialization and flow-sensitive type errors. A program in legal or canonical IR shall not violate any of the static semantic rules of the Hylo programming language.

| Component | Status (2026-12-20) |
| --- | --- |
| Parser, scoping, type checker with implicit resolution | Implemented; "over 10x speedup" over the old front end ([infra page](https://hylo-lang.org/docs/reference/infra/)) |
| IR lowering for functions, subscripts, structs, enums, tuples, buffers, generics, witness tables | Implemented |
| IR lowering for lambdas | Not implemented (parsed and typed only) |
| Borrow checking (definite initialization, exclusivity) | Implemented |
| LLVM backend | Implemented (v0.0.1, May 2026, was the first release "with LLVM lowering") |
| Cross-compilation | Implemented (v0.0.7); tested on 32-bit ARM under qemu |
| IR interpreter | Implemented, partial (monomorphic and generic calls, projections, traps); used in tests, not yet for compile-time evaluation |
| Module archives | Implemented: a `.hylomodule` holds "the original sources of the module, its typed syntax trees, and its refined IR" ([Serialization.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/Serialization.md)) |

## Hylo IR

Hylo IR is typed SSA modelled on LLVM IR: locals live in `alloca`s, and every use of memory goes through an **access** (a ghost instruction, present only for analysis, that opens a `let`/`inout`/`sink`/`set` capability on a place). This is real raw IR for a subscript in `hylo-new`. **(real, [SubscriptDecomposition.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/SubscriptDecomposition.md))**

```text
fun id(_:)(inout %p0: Int32) inout <: Int32 {
%b0:
  %r0 = alloca Int, #preferred
  %r1 = subfield %r0 at 0 as word
  %r2 = access [set] %r1
  %r3 = store word 0 to %r2
  %r4 = end %r2
  %r5 = access [inout] %p0
  %r6 = yield %r5
  %r7 = end %r5
  %r8 = access [sink] %r0
  %r9 = assume_state %r8 uninitialized
  %r10 = end %r8
  %r11 = return
}
```

Return values are `set` parameters in the IR ("Hylo IR also does not directly represent return values; they are instead transformed into `set` parameters"), which is what lets the backend write results directly into the caller's storage. The borrow checker is four abstract interpreters over this form (access reification, last-use analysis, definite initialization, exclusivity); see [memory](memory.md#3-who-frees-and-when) and [verification](verification.md#the-borrow-checker-as-abstract-interpretation).

## Depolymorphization

A polymorphic function has type parameters; LLVM needs monomorphic code. `hylo-new` has two ways to get there. **(real, [Depolmorphization.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/Depolmorphization.md))**

> **Monomorphization** creates a new function for each set of type arguments passed to the polymorphic function [...] It is simple and efficient, but is not applicable to all generic code and is incompatible with resilience, since each new function must be compiled into the module of its caller.
>
> **Existentialization** replaces each type parameter with one or more term parameters representing type and conformance witnesses.

### Existentialization: generics without boxing or copies

Every trait constraint becomes an explicit witness-table parameter, and every type parameter becomes a **type witness** (a run-time record of size, alignment and layout). Values of generic type stay unboxed: stack slots are sized from the witness at run time. **(real, Depolmorphization.md)**

```hylo
fun swap<T is Movable>(a: inout T, b: inout T) {
  var x = a ; a = b ; b = x
}
```

```text
fun swap(_:_:)<T>(
  let %p0: Movable<T>, inout %p1: T, inout %p2: T, set %p3: Void
)

fun swap(_:_:).existentialized(
  let %p0: Type, let %p1: Movable<?0>, inout %p2: ?0, inout %p3: ?0, set %p4: Void
)

%r1 = access [let] %p0
%r0 = alloca %r1 as ?0, #preferred      // stack allocation sized by the type witness
```

Generic types instantiated at run time get type witnesses built at run time (`type_witness (<T> T[2])(%r3)`), and field offsets of a generic struct are computed from the witness by a standard-library routine, `__initialize_record_offsets`, written in Hylo itself. The type witness header packs "The 48 most significant bits encode the size whereas the 16 least significant bits encode the alignment requirement" (`OffsetOfMember.hylo`).

This is Swift's strategy (value witness tables, no boxing), and the team studied its cost in a paper: "existentialization can produce code with competitive performance with respect to monomorphization" ([Existentialize Your Generics, MPLR 2025](https://doi.org/10.1145/3759426.3760975), abstract only; full text not accessible). The old compiler monomorphized (`Monomorphize*.hylo` tests).

### Witness tables

A conformance is lowered like a subscript that projects its witness table; methods inherited from a trait are called through the table, with the table passed as first argument. **(real, Depolmorphization.md)**

```text
fun wa() <: let P<Bool> {
%b0:
  %r0 = witness_table {
    $implementation[P.foo for Self: Bool],
    $implementation[P.bar for Self: Bool]
  } as P<Bool>
  %r1 = access [let] %r0
  %r2 = yield %r1
  %r3 = end %r1
  %r4 = return
}
```

The document is candid about a soundness gap here: "nothing in the type system guarantees the safety of these functions [...] `witness_table_capture` unsafely assumes the shape of the table's captures", and "witness tables do not yet support copying or relocation."

## Subscripts: ramps, slides and plateaus

A subscript is a coroutine that yields once. Instead of heap-allocating its frame (LLVM's usual coroutine lowering), `hylo-new` keeps the subscript's frame on the stack and turns the *caller's* code into a callback. **(real, [SubscriptDecomposition.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/SubscriptDecomposition.md))**

> Intuitively, a subscript can be understood as a pair of functions. The first, called *ramp*, computes a value to project. The second, called *slide* undoes the setup made to compute that value [...] One main objective of subscript decomposition is to avoid allocating such memory on the heap. To that end, the key idea is to keep the call frame ramp on the stack while the projected value is being used.

The callback ("plateau") contains everything the call dominates, because a projection's lifetime need not match lexical structure and projections can overlap without nesting. The document's source-level illustration. **(real, illustration; "not legal in Hylo")**

```hylo
fun bit<E, F>(
  i: Int, of n: inout Int,
  plateau: [E](inout Bool, sink [F]() sink -> Void) -> Void
) {
  let m = 1 << i
  let b = n & m != 0
  plateau(&b, fun () {
    &b = if b { b | m } else { b & ~m }
  })
}

fun foo() {
  var x = 0b11
  bit(1, of: &x, fun(b, slide) {
    if b { &b = false ; slide(); print(x) } else { &b = true ; slide() }
  })
}
```

In LLVM IR a ramp is `define i32 @bit(...)`, calls the plateau with four pointers (projected value, plateau environment, slide function, slide environment), and returns an `i32` that tells the caller where to continue. The old compiler's notes considered and rejected the alternative "subscripts-as-sessions" (ramp returns, caller pre-allocates the frame) because the frame size would leak into the ABI. **Status:** Implemented (`subscript-decomposition-1` … `-7`, `subscript-load-across-yieldpoint` tests).

One consequence for a reader: every projection is a function call plus an indirect call back, unless inlined; an "addressor" (a subscript that only returns the address of a stored part) needs no slide.

## Calling convention and layout

**(real, [ABI.md](https://github.com/hylo-lang/hylo-new/blob/main/Docs/ABI.md))**

```cpp
fun f(p1: let Int, p2: inout Int32, let p3: LargeStruct) -> Int
// roughly translates to:
intptr_t f(intptr_t p1, int32_t* p2, LargeStruct const*);

fun g(a: let Vector2, b: let Vector2) -> Vector2
// roughly translates to:
void g(Vector2 const* a, Vector2 const* b, Vector2* result);
```

Parameters are passed indirectly except `sink` and `let` parameters no larger than a pointer; results go through a caller-provided pointer unless they fit in a pointer; zero-sized parameters are erased. Record layout sorts members by decreasing alignment. Closure representation is "TODO" in the same document.

## Memory

No GC, no RC, destruction inserted at last use, stack allocation by default, heap only inside library types through `malloc`/`free` shims. Full treatment: [memory](memory.md).

## Targets

| Target | How | Status |
| --- | --- | --- |
| Linux x64/arm64 (glibc 2.39+), macOS 26+ (arm64/x64), Windows 11 (x64/arm64) | LLVM; `clang` on `PATH` links and compiles `shims.c` | Implemented; prebuilt archives since v0.0.1 |
| Freestanding | `--freestanding`, the program supplies `halt` | Implemented (old) |
| WebAssembly (wasm32, WASI) | The whole compiler compiled to Wasm, ~15 MB (14 MB compressed), emits Wasm executables run in an in-memory WASI; "Loading compiles the standard library, which takes a few seconds; every `compile` after that takes a fraction of a second" | Implemented in `@hylo-lang/hylo-wasm` 0.0.10, published from a contributor's fork; used by the website playground |
| JavaScript | None | Not planned |
| GPU | Mentioned only as a possible custom scheduler in the concurrency tour | Specified idea |

## Evaluation strategy

Strict, left to right; "the arguments of `e` are sequenced from left to right and the callee is sequenced after the last argument" (spec §Sequential execution). `lazy` parameters are the one exception (`infix&&(other: lazy Bool)`), Implemented. Integer overflow and division by zero trap (`division-by-zero-signed`, `trap-*` tests); the spec still says out-of-range results are undefined behaviour (outdated).

## Interop with C and C++

### C: the indirect calling convention

Every C function is called through a shim that takes all arguments and the result by pointer, which sidesteps platform ABI rules for structs. **(real, ABI.md)**

```hylo
// Hylo FFI thunk declaration
@extern_c_indirect("eq_int_indirect")
fun eq(x: Int, y: Int) -> Bool
```

```c
// Indirect C function
void eq_int_indirect(intptr_t const* x, intptr_t* y, char* result) {
  *result = *x == *y;
}
```

A C struct is mirrored by a Hylo struct of the same size, laid out by hand. **(real, `positive/c-ffi-calls.package/main.hylo`; Implemented)**

```hylo
struct Point is Deinitializable {
  // TODO: use `private data: UInt8[16]`
  var bytes_0_7: Int
  var bytes_8_15: Int

  @extern_c_indirect("Point_init_indirect")
  public init(_ x: Int, _ y: Int)

  @extern_c_indirect("Point_add_indirect")
  fun infix+(other: Point) -> Point
}
```

The planned design (a 2025 TU Delft thesis by a core contributor) imports C headers through Clang, takes struct layout from Clang rather than recomputing it, and maps ambiguous C idioms (enum vs bitflags vs constants) with configurable rules ([High-Fidelity C Interoperability in Hylo](https://ambrus.dev/posts/hylo-c-interop/)). Planned.

### C++

A goal from the start (the language's 2022 debut talk was "Val: A Safe Language to Interoperate with C++"). The only design document is the old compiler's `CPlusPlus.org`, which maps conventions: `let` ↔ `T const&`, `inout` ↔ `T&`, `sink` ↔ `T&&` ("Hylo will destroy the referent so we need to reconstitute it after the call"), C++ `T&` returns ↔ `inout` projections, and Hylo projections to C++ as "functions that accept a C++ lambda parameter". Known hurdles listed there: class inheritance, destructive vs non-destructive moves, type-based overload sets, templates vs checked generics. Planned; no implementation.

## Serialization of values and closures

None. There is no reflection-based serializer, no closure serialization, and no stable value format. The compiler serializes its own *program* (sources, typed ASTs, refined IR) into module archives, with identities "serialized as zero-based offsets and reconstructed in context". A shipped closure would be a `[E](A) -> B` value whose environment type is known statically, which makes a derived encoder conceivable, but nothing exists.

## Performance evidence

No benchmarks of Hylo-compiled programs have been published. See [memory §16](memory.md#16-performance-evidence) for the MVS papers (measured in Swift and the Swiftlet toy compiler) and the concurrency library (C++). Compiler speed: the new front end claims a >10× speedup over the old one (unquantified elsewhere); the strategy page targets "Fast incremental compile time (under 8 seconds)" and "Responsive IDE experience (under 200ms for common operations - todo clarify)" ([strategy](https://hylo-lang.org/strategy/)), both goals, not measurements.

## Sources

All read 2026-12-20.

- `hylo-new`: [README](https://github.com/hylo-lang/hylo-new) (Swift 6.3.2, LLVM 23), `Docs/ABI.md`, `Docs/Depolmorphization.md`, `Docs/SubscriptDecomposition.md`, `Docs/Serialization.md`, `Sources/FrontEnd/IR/Transforms` and `Sources/Interpreter` (file lists, interpreter header), `StandardLibrary/Sources/Core/Runtime/OffsetOfMember.hylo`, `StandardLibrary/Sources/shims.c`, `Tests/CompilerTests/README.md`, `positive/c-ffi-calls.package`, `positive/file-reading.package`, [releases v0.0.1–v0.0.11](https://github.com/hylo-lang/hylo-new/releases) (release notes for v0.0.1, .6, .9, .10, .11).
- Old compiler: `Docs/Subscripts.md` (sessions vs continuations), `Docs/Freestanding.md`, `Docs/CPlusPlus.org`, `Docs/GenericDispatch.md` (first part).
- Site: [IR reference](https://hylo-lang.org/docs/reference/ir/), [installation](https://hylo-lang.org/docs/user/installation/) (platforms), [infrastructure](https://hylo-lang.org/docs/reference/infra/), [build systems](https://hylo-lang.org/docs/user/tooling/build-systems/), [strategy](https://hylo-lang.org/strategy/), playground sources (`src/components/playground/*.ts`).
- [`@hylo-lang/hylo-wasm` on npm](https://www.npmjs.com/package/@hylo-lang/hylo-wasm) (README, version history, repository field).
- Papers: [Existentialize Your Generics](https://doi.org/10.1145/3759426.3760975) (abstract only), [High-Fidelity C Interoperability in Hylo](https://ambrus.dev/posts/hylo-c-interop/) (abstract, introduction, architecture sections), [Implementation Strategies for MVS](https://www.jot.fm/issues/issue_2022_02/article2.pdf) §5 (LLVM lowering of the core calculus).
