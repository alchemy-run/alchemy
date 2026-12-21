# Idris 2: runtime

Idris 2 is a self-hosted compiler that type-checks into a quantity-annotated core (TT), erases everything at quantity 0, and then hands a small untyped lambda calculus (`CExp`, and three lower IRs derived from it) to one of six built-in code generators: Chez Scheme (default), Racket, Gambit, Node, browser JavaScript and RefC (C with reference counting, experimental). Memory, threads and closures are each backend's business; the cookbook says plainly that "Idris2 is not an optimizing compiler" and that "all the aggressive code optimizations should happen in the custom back-ends". Evaluation is strict. Foreign functions are declared once with a list of per-backend specifier strings (`%foreign "C:…" "javascript:lambda:…"`), the same idea as per-backend imports. Back to [overview](overview.md); memory gets its own page, [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## Pipeline

```
.idr ─parse→ PTerm (Idris syntax)
     ─desugar→ TTImp (implicits, local defs, case, overloaded names)
     ─elaborate (unification, auto search, interfaces)→ TT core: Term vars, binders carry 0/1/ω
     ─linearity check (Core.LinearCheck) · coverage · totality→ case trees
     ─save→ build/ttc/*.ttc   (per module; loaded lazily)
───────────────── at link time, whole program ─────────────────
     → CExp / NamedCExp   (untyped: lambdas, lets, tagged constructors, primops, CErased, CCrash)
     → optimisations: inlining, CSE, constant folding, identity, %transform, %spec, Nat→Integer
     → LiftedDef (lambda-lifted) → ANFDef → VMDef (register VM)
     → backend picks one IR and emits Scheme / C / JS
```

Terms in the core are indexed by the names in scope (`data Term : List Name -> Type`), so the compiler's own scoping is checked by Idris's type system; variables are de Bruijn indices carrying an erased proof `(0 p : IsVar name idx vars)`. Elaboration is "essentially the same way as Agda as described in Ulf Norell's thesis", with pattern unification and postponed constraints. Linearity is a separate pass after elaboration "which updates types of holes (and is aware of case blocks)" (the timing that causes [#3367](type-system.md#7-soundness-and-known-holes)).

Quantities stop at the boundary: `CExp`'s constructors (`CLocal`, `CRef`, `CLam`, `CLet`, `CApp`, `CCon`, `COp`, `CExtPrim`, `CForce`, `CDelay`, `CConCase`, `CConstCase`, `CPrimVal`, `CErased`, `CCrash`) carry no multiplicities, and no file under `src/Compiler/` refers to `RigCount`. So no backend can use linearity; it can only see that erased things are gone.

```idris
data CExp : Scoped where                      -- (real, src/Core/CompileExpr.idr, abridged)
     CLam : FC -> (x : Name) -> CExp (x :: vars) -> CExp vars
     CCon : FC -> Name -> ConInfo -> (tag : Maybe Int) -> List (CExp vars) -> CExp vars
     CErased : FC -> CExp vars
     CCrash : FC -> String -> CExp vars
     ...
```

Whole-program compilation is the default: "it finds all the necessary function definitions and compiles them only when you build an executable". Incremental code generation (`--inc chez`) exists only for Chez and produces slower executables; "For deployment, `--whole-program` compilation is recommended."

### Data representation decisions made before the backend

Constructors get integer tags. Erased constructor fields are removed; erased function arguments become a placeholder. `ConInfo` marks list-shaped (`NIL`/`CONS`), option-shaped (`NOTHING`/`JUST`), `RECORD` (no tag), `ENUM n`, `ZERO`/`SUCC` and `UNIT` constructors so backends can pick cheaper shapes. Since v0.8.0 the `CONS`/`NIL`/`JUST`/`NOTHING` tags are normalised so the identity optimisation can remove conversions between list-shaped types.

### `Nat` and `%transform`

`Nat`-shaped types (two constructors after erasure, one nullary, one strict successor) compile to `Integer`: `Z ⇒ 0`, `S k ⇒ 1 + k`, and a match becomes `case k of 0 => …; _ => let k' = k - 1 in …`. This includes indexed types such as `Fin`. Functions written in a recognised shape (`cast Z = 0; cast (S k) = cast k + 1`) become O(1); `%transform` covers the rest by rewriting calls at code generation ([metaprogramming](metaprogramming.md#transform-spec-inline)). The Theocharis–Brady paper *Custom Representations of Inductive Families* (2025) generalises this into user-declared representations with "compilation guarantees" instead of pattern-detection heuristics; it is a separate research language, not Idris 2.

### The world token

`%World` compiles to `WorldType` and the value `%MkWorld` to `WorldVal`, created by the runtime when `main` starts or when `unsafePerformIO` runs. In FFI types it is always the last argument: `prim__fork`'s foreign type is `[%World -> IORes Unit, %World] -> IORes Main.ThreadID`. The cookbook leaves the representation open ("a singleton pattern… or we could have more than one world, resulting in parallel universes for `unsafePerformIO`").

---

## Targets

| Backend | Output | Memory | Status and notes |
| --- | --- | --- | --- |
| `chez` (default) | Chez Scheme source compiled to machine code (`.so` + launcher script) | Chez's garbage collector | Main backend; the compiler bootstraps through it; "Chez Scheme also allows us to turn off run time checks, which we do"; freestanding binaries via `chez-exe`; only backend with incremental builds and profiling (with Racket) |
| `racket` | Racket source, compiled | Racket's GC | Supported; `:exec` interprets |
| `gambit` | Gambit Scheme, native binary; `--directive C` emits C | Gambit's GC | Supported |
| `node` | One JS file with a Node shebang (executable bit set since v0.8.0) | V8 GC | Supported; requires BigInt (Node ≥ 10.4) |
| `javascript` | JS, or an HTML page wrapping it | Browser GC | Supported; browser FFI specifiers |
| `refc` | C via `cc`, statically linked support library | Reference counting, no cycle collection | "experimental"; no `:exec`; "Performance is not as good as the Scheme based code generators"; extended in v0.8.0 with precise drops and constructor reuse ([memory](memory.md#3-who-frees-and-when)) |

New backends are written against the compiler as a library: `Idris.Driver.mainWithCodegens [(name, codegen)]` adds a code generator and produces a new `idris2` binary. External backends (listed on the project wiki) and a Python backend built on RefC's C output are cited by the docs. There is no LLVM backend in the main repository and no WebAssembly backend; RefC-generated C has been compiled with Emscripten (CHANGELOG_NEXT fixes integer comparison "on WASM32").

---

## Evaluation strategy

Strict, call-by-value at run time; call-by-name in the type checker's normaliser (only total functions unfold). `Lazy`/`Inf` are primitives compiled to `delay`/`force`; Chez/Racket memoise lifted delayed expressions after a v0.8.0 CSE soundness fix, and `--directive lazy=weakMemo` makes other lazy values weakly memoised (collectable). Tail calls: native in Scheme; the JS backend turns groups of mutually tail-recursive functions into a loop over a switch ([JavaScript](#javascript)).

---

## FFI

### Declaring a foreign function

`%foreign` takes one or more specifier strings; each backend uses the first it understands. The specifier is an ordinary `String` expression, so it can be computed by a function. Side effects are declared by returning `PrimIO`, and wrapped with `primIO`.

```idris
%foreign "C:add,libsmall"                     -- (real, docs "FFI Overview")
add : Int -> Int -> Int

%foreign "C:addWithMessage,libsmall"
prim__addWithMessage : String -> Int -> Int -> PrimIO Int

addWithMessage : HasIO io => String -> Int -> Int -> io Int
addWithMessage s x y = primIO $ prim__addWithMessage s x y

libsmall : String -> String                   -- computed specifiers
libsmall fn = "C:" ++ fn ++ ",libsmall"

%foreign (libsmall "add")
add : Int -> Int -> Int
```

One declaration can carry an implementation per backend family, and `%foreign_impl` (v0.8.0) adds one from another module:

```idris
%foreign "scheme,chez:foreign-alloc"          -- (real, docs "FFI Overview")
         "scheme,racket:malloc"
         "C:malloc,libc"
allocMem : (bytes : Int) -> PrimIO AnyPtr

%foreign_impl Prelude.IO.prim__fork "javascript:lambda:(proc) => { throw new Error() }"
```

This is the same shape as Bend 2's per-backend imports: one Idris type, several host implementations, chosen at code generation. "It is the programmer's responsibility to make sure that the Idris function and C function have corresponding types. There is no way for the machine to check this!"

### What crosses the boundary

Arguments: `Int`, `Char`, `Double`, `Bits8`…`Bits64`, `String`, `Ptr t`, `AnyPtr`, callbacks (function types), `Struct` pointers. Returns: those plus `()` and `PrimIO t`. A returned `char*` is copied to the Idris heap and freed immediately; nullable strings must be `Ptr String`. `System.FFI.Struct "point" [("x", Int), ("y", Int)]` reads and writes C struct fields by name, with a `FieldType n ty fs` proof that the field exists; "Partial definitions will fail with memory access errors". `onCollect` attaches a finaliser to a pointer ([memory §12](memory.md#12-escape-hatches)).

### Exporting

`%export "javascript:addNat"` exposes an Idris function under a host name; "Currently this pragma is only supported by the javascript backend". `%nomangle` is deprecated in its favour.

---

## JavaScript

Two code generators share one implementation: `node` (Node-only and shared specifiers) and `javascript` (browser and shared specifiers; `.html` output wraps the script). `main` becomes a top-level expression run when the script loads.

### How values map

| Idris | JavaScript |
| --- | --- |
| Constructor with tag `t`, fields `x, y` | `{h: t, a1: x, a2: y}` |
| `CONS`/`JUST`/`RECORD`-shaped constructor | `{a1: x, a2: xs}` (no `h`) |
| `NIL`/`NOTHING`-shaped constructor | `{h: 0}` |
| `()` | `undefined` |
| Type constructor kept at quantity ω | object whose `h` is a string naming the type |
| Erased argument | `undefined` passed positionally |
| `Int8`…`Int32`, `Bits8`…`Bits32`, and `Int` | `Number` (`Int` became 32-bit; it used to be a 64-bit `BigInt`) |
| `Int64`, `Bits64`, `Integer`, `Nat` | `BigInt` |
| `String` | JS string, no conversion |
| `Double` | `Number` |
| Closures, partial application | JS functions (curried where under-applied) |
| `%World` | an extra argument threaded through `PrimIO` calls |
| Linearity, types at quantity 0, proofs | nothing |

```javascript
// (real, docs "Javascript and Node Code Generators", --directive pretty)
function Prelude_IO_putStr($0, $1) {
 return $0.a2(undefined)($7 => Prelude_IO_prim__putStr($1, $7));
}
// --directive minimal
function $R3a($0,$1){return $0.a2(undefined)($7=>$R3b($1,$7));}
```

`$0` is the `HasIO` dictionary (interfaces are records), `.a2(undefined)` selects a method and passes the erased type argument, and `$7` is the world.

### FFI specifiers

`javascript:` (both), `node:`, `browser:`; each further `lambda:` (inline JS), `support:` (a function in a project `.js` support file, prefixed with the package name) or `stringIterator:`.

```idris
%foreign "javascript:lambda:(callback, delay)=>setTimeout(callback, delay)"   -- (real)
prim__setTimeout : (PrimIO ()) -> Int32 -> PrimIO ()

setTimeout : HasIO io => IO () -> Int32 -> io ()
setTimeout callback delay = primIO $ prim__setTimeout (toPrim callback) delay

data DomNode = MkNode AnyPtr                  -- non-primitive JS values are AnyPtr behind a wrapper
%foreign "browser:lambda: () => document.body"
prim__body : () -> PrimIO AnyPtr
```

### Tail calls, size, concurrency

Mutually tail-recursive groups (strongly connected components of the tail-call graph, found with Tarjan's algorithm) become one loop over a `switch`, with the next call encoded as `{h, a1, a2…}`. Output can be pretty, compact or minified (`--directive minimal` renames top-level functions). There are no threads: `fork` has no JS implementation. Promises/async are not modelled; callbacks are `PrimIO` values (`toPrim`).

### What this shows

A dependently typed language reaches JavaScript with almost no runtime: erasure removes types and proofs, linearity has nothing to emit, and data become small tagged objects. The costs are `Int` meaning different things per backend, `Integer`/`Nat` arithmetic on `BigInt`, and every non-primitive host value typed as `AnyPtr` unless wrapped by hand.

---

## Serialization

`.ttc` files are a binary serialisation of checked modules (definitions, types, case trees, metadata), loaded lazily: definitions stay as binary blobs until first looked up, because "converting Binary to the definition is fairly costly… and often definitions in an imported file are never used". A TTC version number tracks format changes separately from the compiler version (`idris2 --list-packages` reports it since v0.8.0). There is no serialization of runtime values or closures in the language or libraries: no `Binary`-style deriving in `base`, no way to ship a compiled closure. Values go out through `Show`, user-written encoders, or community JSON libraries.

---

## Performance evidence

| Claim | Source | How far to trust it |
| --- | --- | --- |
| Idris 2 (Chez) checked its own source in 93 s; the Idris-1-built Idris 2 in 125 s; Idris 1 in 768 s | FAQ, Dell XPS 13, versions of 2020-05-23 | One machine, one date; FAQ says it cannot be repeated now |
| "Idris 2 is now self-hosting, and builds itself in around 90 seconds" | ECOOP 2021 paper | Same era; no methodology |
| "significantly better type checking performance (perhaps even an order of magnitude!)" than Idris 1 | FAQ | Anecdotal, as stated |
| Chez and Racket "much faster than the Idris 1 C code generator… (but we haven't done any formal study…)" | "Changes since Idris 1" | Anecdotal, as stated |
| RefC "Performance is not as good as the Scheme based code generators" | RefC docs | Qualitative |
| Incremental builds produce slower executables | Incremental docs | Qualitative |

The repository ships a benchmark script (`benchmark/`, five programs, Chez and RefC) written "to optimise the reference counting backend", but no published results. We found no 2024–2026 measured comparison of Idris 2 against other languages.

---

## Memory

Each backend brings its own memory manager: Chez/Racket/Gambit/JS use their host's tracing garbage collector; RefC counts references, frees eagerly, and since v0.8.0 reuses a constructor cell when a run-time check finds it unshared. Quantities never reach any of them. Full treatment: [memory](memory.md).

---

## Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Untyped `CExp` handed to backends | New backends are small (a cookbook page) | Backends cannot exploit types or linearity |
| Scheme as the main target | Fast compiled code with little engineering; self-hosting via Scheme bootstrap | GC, Chez dependency, no control of layout |
| Per-backend FFI strings | One Idris signature, many hosts | Unchecked foreign types; behaviour (e.g. `Int` width) varies by backend |
| Whole-program by default | Optimisation across modules | Slow relinks; incremental only on Chez |

## Options to take

- **Quantity-free, untyped IR after erasure** as the backend contract, with `ConInfo` hints for list/option/record/enum/nat shapes.
- **Per-backend foreign specifiers on one declaration**, including computed specifiers and `%foreign_impl` from another module.
- **Nat-like types to big integers** by shape detection, and the newer idea of declared representations with guarantees.

## Options to leave

- **Different meanings of `Int` per backend.**
- **No runtime value or closure serialization.**
- **Linearity that is dropped before code generation**, if linearity is meant to pay for memory ([memory](memory.md#19-takeaways-as-options)).

## Questions it raises

- If a backend should use linearity or uniqueness (in-place update, no counts), the IR must keep it. Which IR level, and how is it validated after optimisation?
- Should a JS backend represent records as plain JS objects with field names (better interop) instead of `{h, a1, a2}`?

## Sources

- Idris 2 documentation at `0f3cee3` (https://idris2.readthedocs.io/en/latest/): `implementation/overview`, `backends/index`, `backends/chez`, `backends/racket`, `backends/gambit`, `backends/javascript`, `backends/refc`, `backends/custom`, `backends/backend-cookbook`, `backends/incremental`, `backends/libraries`, `ffi/ffi`, `reference/builtins`, `reference/pragmas`, `reference/debugging` (`--dumpcases`, `--dumpanf`, `--dumpvmcode`), `faq/faq`, `updates/updates`.
- Compiler sources at `0f3cee3`: `src/Core/CompileExpr.idr` (`CExp`, `ConInfo`), `src/Compiler/` (no `RigCount` use), `src/Compiler/ES/Codegen.idr` (constructor representation, BigInt rules), `src/Compiler/ES/TailRec.idr`.
- `CHANGELOG.md` v0.8.0 and `CHANGELOG_NEXT.md`: RefC changes, `%foreign_impl`, Node executable bit, CSE laziness fix, WASM32 fix.
- `benchmark/readme.md` in the repository.
- E. Brady, *Idris 2: Quantitative Type Theory in Practice*, ECOOP 2021, https://arxiv.org/abs/2104.00480 (self-build time).
- C. Theocharis, E. Brady, *Custom Representations of Inductive Families*, 2025, https://arxiv.org/abs/2505.21225 (abstract and Idris-related passages read).
