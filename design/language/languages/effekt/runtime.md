# Effekt: runtime

Effekt is a strict (call-by-value) language compiled by a whole-program compiler written in Scala 3. One frontend (parse, name resolution, type checking, translation to capability-passing style) feeds a Core IR in fine-grain call-by-value, which is optimized and then lowered three ways: to a **CPS** IR for JavaScript (`js`, `js-web`) and Chez Scheme (`chez-cps`), directly to Chez Scheme with `call/cc` or a monad (`chez-callcc`, `chez-monadic`), and to a low-level **Machine** IR for **LLVM** (`llvm`), whose runtime uses segmented stacks, stable prompts and reference counting. JavaScript is the default backend; LLVM is the native one. There is no Wasm backend, no serialization of values or closures, and no concurrency beyond a single-threaded event loop. Back to [overview](overview.md). Memory gets its own page: [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Compiler `main` at `7a76a63` (2026-12-17), release v0.89.0.

---

## Compilation pipeline

The website's description. **(real, docs "Implementation")**

> "The compilation is divided into the following large phases: parsing, frontend, middleend and backend. … The first translation is to an IR in fine-grain call-by-value, called Core, which corresponds to `System Xi` in [the OOPSLA 2020 paper] and `System C` in [the OOPSLA 2022 paper]. … Then we do many optimization passes on Core itself, for example monomorphization … For the JavaScript backends and the `chez-cps` backend, we translate Core to an IR in continuation-passing style, called CPS. … For the LLVM backend, we translate Core to a more low-level IR called Machine, described in _Multiple Resumptions and Local Mutable State, Directly_."

```text
source ─► Namer ─► Typer ─► ExplicitCapabilities ─► Core ─┬─► (optimize: normalize/inline, DCE, Mono,
                                                          │     lambda sets, arity raising, Show, …)
                                                          ├─► CPS ──► js, js-web, chez-cps
                                                          ├─► chez-callcc, chez-monadic
                                                          └─► Machine ──► LLVM IR ──► clang (+ libuv)
```

Core's statements show what survives type checking: handlers are `Reset`/`Shift`/`Resume`, regions and variables are explicit. **(real, compiler `core/Tree.scala`)**

```scala
enum Stmt extends Tree {
  case Def(id: Id, block: Block, body: Stmt)
  case Let(id: Id, binding: Expr, body: Stmt)
  case Return(exprs: List[Expr])
  case Val(ids: List[Id], binding: Stmt, body: Stmt)
  case App(callee: Block, targs: List[ValueType], vargs: List[Expr], bargs: List[Block])
  case Invoke(callee: Block, method: Id, methodTpe: BlockType, …)
  case If(cond: Expr, thn: Stmt, els: Stmt)
  case Match(scrutinee: Expr, annotatedTpe: List[ValueType], clauses: List[(Id, BlockLit)], default: Option[Stmt])
  case Region(body: BlockLit)
  case Alloc(id: Id, init: Expr, region: Id, body: Stmt)
  case Var(ref: Id, init: Expr, capture: Id, body: Stmt)
  case Get(…)
  case Put(…)
  // binds a fresh prompt as [[id]] in [[body]] and delimits the scope of captured continuations
  case Reset(…)
  case Shift(…)
  case Resume(…)
  case Hole(…)
}
```

Since v0.83.0 ("Multi-arity Returns") statements return a *list* of values (how each backend represents them was not traced). The Machine IR is a first-order language of jumps over explicit environments, with `PushFrame`, `Reset`, `Shift`, `Resume`, `Var`, `LoadVar`, `StoreVar`, and `ForeignCall` (`machine/Tree.scala`).

Optimization passes visible in 2025–2026 releases:

| Pass | Release |
| --- | --- |
| Monomorphization by type-based flow analysis (handles higher-rank and existential types; "only supports monomorphization up to polymorphic recursion", OOPSLA 2025) | v0.77.0 |
| Common-subexpression sharing in the normalizer | v0.77.0, v0.78.0 |
| Nonuniform (unboxed) representation | v0.80.0 |
| Tail resumptions, tail aborts, delimiter elimination | v0.80.0 |
| Static resumptions; capabilities translated as transparent | v0.82.0 |
| Lambda-set specialization | v0.83.0 |
| Type-directed arity raising | v0.84.0 |
| Contification (replacing a "DirectStyle" pass) | v0.85.0 |
| Block-argument eta reduction | v0.87.0 |

There is also an instrumented **VM** (`core/vm`, v0.17.0 "Add first draft of instrumented virtual machine") used in tests to count operations, not a user backend.

## Targets

| Backend flag | IR | Runtime | Status (v0.89.0) |
| --- | --- | --- | --- |
| `js` (default) | CPS | `effekt_runtime.js` (260 lines): trampolines, meta-stack, snapshottable arenas | Main backend; Node.js |
| `js-web` | CPS | same, browser | Browser output (the website runs examples in the browser) |
| `llvm` | Machine | `rts.ll` + C (`io.c`, `bytearray.c`, …) over libuv; clang, LLVM 18 by default | Native; LTO (v0.31.0); Linux and macOS in CI (macOS smoke tests disabled temporarily in v0.76.0) |
| `chez-cps` | CPS | Chez Scheme | Added v0.54.0 |
| `chez-monadic`, `chez-callcc` | Core | Chez Scheme | Bidirectional handlers added v0.85.0 |
| MLton | (iterated CPS, System F) | — | Removed after v0.3.0 |

The FFI page states the priority: "less foreign types and less foreign functions means more compatibility across backends (JS and LLVM are the most important)". The standard library declares which modules work where; `io/filesystem` and `io/network` run on Node.js and LLVM, and v0.84.0–v0.85.0 "establish a contract across backends" for `process` and `network`.

Backends differ observably in numbers (`Int` is a double on JS, `i64` on LLVM, fixnum on Chez; [type-system §2](type-system.md#2-numbers-and-text)), in `genericShow` (JS and Chez only), in re-entrant resumption (panics on LLVM), and in memory (GC vs RC).

## Evaluation strategy

Strict, left to right, call-by-value, with statements and expressions separated (fine-grain CBV, so only statements have effects). Recursion is the only loop besides `while`; `loop`, `each`, `repeat` are library functions over the `Control`/`stop` effect. Tail calls: LLVM uses `tailcc` and `musttail`; JS gets loops for "obviously tail-calling functions" (v0.18.0) and trampolining for the rest. There is no laziness.

## The JavaScript runtime

CPS code returns thunks to a trampoline. A continuation is a meta-stack of records `{ stack, prompt, arena, rest }`; `SHIFT` walks it to the target prompt, snapshotting each arena; `RESUME` rewinds it, restoring arenas. **(real, `libraries/js/effekt_runtime.js`)**

```js
function SHIFT(p, body, ks, k) {
  // TODO avoid constructing this object
  let meta = { stack: k, prompt: ks.prompt, arena: ks.arena, rest: ks.rest }
  let cont = null

  while (!!meta && meta.prompt !== p) {
    let store = meta.arena
    cont = { stack: meta.stack, prompt: meta.prompt, arena: store, backup: snapshot(store), rest: cont }
    meta = meta.rest
  }
  if (!meta) { throw `Prompt not found ${p}` }
  …
}

// Rewind stack `cont` back onto `k` :: `ks` and resume with c
function RESUME(cont, c, ks, k) {
  let meta = { stack: k, prompt: ks.prompt, arena: ks.arena, rest: ks.rest }
  let toRewind = cont
  while (!!toRewind) {
    restore(toRewind.arena, toRewind.backup)
    meta = { stack: toRewind.stack, prompt: toRewind.prompt, arena: toRewind.arena, rest: meta }
    toRewind = toRewind.rest
  }
  …
}
```

Note the dynamic search for the prompt in `SHIFT`: on JS, capability passing tells the code *which* prompt to shift to, but finding it still walks the meta-stack. `Prompt not found` is the error the open soundness issue #1176 produces. Foreign code enters and leaves through `$effekt.capture` (suspend: hand the continuation to a callback), `$effekt.run` (call an Effekt function inside a running trampoline) and `$effekt.runToplevel` (from a Node.js callback).

## The LLVM runtime

Generated functions take the current stack and stack pointer as their first arguments (v0.84.0 "LLVM: pass the stack first", "pass stack pointer explicitly") and use the `tailcc` convention with `"no_callee_saved_registers"`; returning is a `musttail` call through the return address stored in the frame. **(real, `rts.ll`)**

```llvm
define private tailcc void @return_Pos(%Stack %stack, %Pos %argument) "no_callee_saved_registers" {
    %startStackPointer = call %StackPointer @restoreStackPointer(%Stack %stack)
    %stackPointer = call %StackPointer @stackDeallocate(%Stack %stack, %StackPointer %startStackPointer, i64 8) ; |%FrameHeader|
    %returnAddressPointer = getelementptr %FrameHeader, %StackPointer %stackPointer, i64 0, i32 0
    %returnAddress = load %ReturnAddress, ptr %returnAddressPointer, !alias.scope !12, !noalias !22
    musttail call tailcc void %returnAddress(%Stack %stack, %StackPointer %stackPointer, %Pos %argument) "no_callee_saved_registers"
    ret void
}
```

The runtime annotates every load and store with alias scopes (stack base, stack pointer, prompt, object, vtable) so LLVM can optimize across them, and stores each frame's sharer and eraser as prefix data before its return address. I/O is libuv; a suspended task is a stack handed to a libuv callback (`c_yield`, `resume_Pos`). The handler mechanics are on [effects §18](effects.md#18-how-handler-overhead-is-removed) and the memory mechanics on [memory §10](memory.md#10-effects-continuations-and-async).

## FFI and interop

`extern` declarations per backend: types (`extern type File = jsNode "number" llvm "i64"`), functions with string templates, whole-file includes (`extern include js "./lib.js"`), inline blocks (`extern js """ … """`), declared captures (`at {}`, `io`, `global`, `async`), and `extern interface`/`extern resource` for new tracked resources ([effects §10](effects.md#10-built-in-resources-io-async-global)). Externs with capture `{}` are candidates for inlining.

Since v0.71.0 the LLVM backend has "easy C externs": a template of the form `c"name ${args}"` calls a C function with C types from the `C` namespace, and v0.88.0 made them stricter. **(real, `examples/llvm/c_extern_splice.effekt`)**

```effekt
// the C function is called with the extern's parameters: a splice would mean nothing
extern def f(x: C::Int64): C::Int64 = c"f ${x}"

def main() = println(C::toInt(f(C::Int64(5))))
```

Asynchronous C externs are rejected (v0.84.0 "Reject async C externs"). `C::Obj` is an Effekt-managed object that C code owns a reference to (v0.74.0). Interop is source-level only: there is no binary ABI, no separate compilation (the compiler is whole-program), and no way to call Effekt from JS or C except through the runtime entry points.

## Serialization of values and closures

None. There is no serialization library for data beyond `json` (hand-written encoders/decoders in the stdlib) and the derived `repr` stream ([metaprogramming](metaprogramming.md#derivation-show-and-repr)). Closures are opaque heap objects on every backend; continuations are stack segments (LLVM) or JS closures. Nothing hashes or ships code. For the new language's requirement of closures shipped across stages ([design §8.2](../../design.md#82-closure-serialization)), Effekt contributes one piece: a boxed closure's capture set states statically which capabilities it holds, which is the check "a shipped closure may not capture a live handler" needs; the encoding itself would have to come from elsewhere (Unison).

## Performance evidence

| Evidence | Source | Notes |
| --- | --- | --- |
| Effect-handler benchmark suite, 2023 MLton backend: Effekt within about 21% of the hand-optimized baseline on 6 of 9 benchmarks (Countdown 44.5 vs 44.5; Parsing 88.6 vs 88.1), 1.4× on Resume Non-tail, 2.1× on Product Early, 6.8× on Iterator (92.5 vs 13.7) | OOPSLA 2023 artifact `results-paper.md` | Removed backend |
| LLVM backend "competitive" with dynamic and lexical handler implementations; multi-shot "only comes with limited overhead" | ICFP 2025 abstract | Tables not read |
| "The LLVM backend is a substitute for the MLton backend, but at the point of writing still significantly slower" | Website "Language Evolution" | Undated relative to current releases |
| Monthly benchmark data per backend (are-we-fast-yet, effect-handlers-bench, nofib, Advent of Code 2025) | `effekt-lang/effekt-plots` | Raw; not analysed here |
| 2025–2026 performance work: "Make arrays fast again" (v0.89.0), small stack allocator (v0.84.0), "do not preserve callee-saved registers" (v0.84.0), faster Chez CPS runtime (v0.83.0) | Release notes | No numbers in the notes |

## Memory

JS and Chez use the host GC; LLVM uses precise non-atomic reference counting with no cycle collector, plus reference-counted stack segments and prompts so continuations are captured in O(1) and copied only when shared. See [memory](memory.md).

## Ideas to take (options)

| Idea | Cost |
| --- | --- |
| One typed Core shared by a CPS path (for JS) and a stack-switching path (for native) | Two runtimes to keep semantically equal; observable differences (numbers, re-entrancy) crept in |
| Native runtime with explicit stack and stack pointer arguments, `tailcc`/`musttail`, prefix-data frame descriptors | Depends on LLVM features (prefix data, `musttail`) that have had platform bugs (v0.80.0 "work around an LLVM bug on x86_64 tail calls", v0.84.0 macOS miscompilation fix) |
| Persistent arenas for mutable state on the CPS target | O(writes) restore; a check on each write |
| Whole-program monomorphization including higher-rank and existential types | No separate compilation |

## Ideas to leave (options)

- No Wasm, no serialization, no threads: each is a requirement for the new language (Workers, Lambdas, shipped closures) that Effekt does not address.
- Backend-specific `Int`.

## Sources

All read 2026-12-20.

- Compiler at `7a76a63`: <https://github.com/effekt-lang/effekt>. `effekt/jvm/src/main/scala/effekt/Backend.scala`, `EffektConfig.scala` (flags), `effekt/shared/src/main/scala/effekt/core/Tree.scala`, `machine/Tree.scala`, `machine/Transformer.scala` (regions), `generator/llvm/Transformer.scala` (parts); `libraries/llvm/rts.ll` (full), `libraries/js/effekt_runtime.js` (full), `libraries/common/effekt.effekt` (numbers, C namespace); `examples/llvm/c_extern_splice.effekt`.
- Website `docs/implementation.md`, `docs/evolution.md`, `docs/getting-started.md`, tour "FFI" and "IO": <https://effekt-lang.org>.
- Release notes v0.15–v0.89: <https://github.com/effekt-lang/effekt/releases>.
- OOPSLA 2023 lift-inference artifact results: <https://github.com/ps-tuebingen/oopsla-2023-liftinference-artifact>.
- effekt-plots: <https://github.com/effekt-lang/effekt-plots>.
- Abstracts (Semantic Scholar): ICFP 2025 *Multiple Resumptions and Local Mutable State, Directly*; OOPSLA 2025 *The Simple Essence of Monomorphization*.
