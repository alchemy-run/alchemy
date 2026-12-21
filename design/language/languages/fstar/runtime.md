# F*: runtime and compilation

F* does not run programs itself. It checks them, then **extracts** them: proofs, ghost code and refinements are erased, and the remaining program is printed in another language. Since October 2026 all extraction goes through **Custard**, a whole-program, demand-driven, monomorphizing compiler whose seven backends produce OCaml and F# (GC), C with no runtime, C and Rust through KaRaMeL, C with reference counting (**Cherry**), and compiled tactic plugins. Evaluation is strict and left to right. There is no verified compiler: the 2017 Low* paper proved a model of the C translation on paper, and every implementation since is trusted and tested. Back to [overview](overview.md); the memory story is on [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from a cited source (paths relative to the F* repository at tag `v2026.12.20` unless stated), **(sketch)** when written for this page.

---

## 1. Pipeline

```
.fst/.fsti ─parse─▶ AST ─desugar─▶ terms ─TcTerm (elaborate; untrusted)─▶ elaborated terms
                                                                         │
                         Core (check, generate VCs) ─▶ Z3 ──────────────┘
                                                                         ▼
                                                              M.fst.checked (cache)
all reachable .checked files ─Custard─▶ monomorphized IR ─▶ OCaml | F# | C | Cherry C | .krml ─KaRaMeL─▶ C | Rust
```

Custard's design document describes the extraction half. **(real, `doc/ref/custard.md` §1)**

```
Custard is a *whole-program*, *demand-driven*, *monomorphizing* extractor.  It
is structured as a worklist algorithm over an explicit table of specializations
rather than as a per-module traversal.
```

| Phase | Job |
| --- | --- |
| 0 Driver | Start from entry points (`--custard_main`, `--custard_entry`, `--custard_entry_module`) |
| 1 Loader | Load `.checked` files on demand; "Nothing unreachable is ever looked at" |
| 2 Extract | The monomorphization loop: "The unit of extraction is a specialization, not a definition" |
| 3 Repr / Layout | Decide which types are erased, collapsed to newtypes, or structs |
| 3b Effects | Classify each arrow as ghost, pure or impure |
| 4 Simplify | Cancel coercions, dead-code elimination, A-normal form |
| 5 Emission | `ToKrml` (JSON for KaRaMeL), `ToML`, `ToC`, Cherry |

Its IR is typed, with one explicitly unsafe coercion node and an explicit "unknown representation" type. **(real, `doc/ref/custard.md` §2.2, abridged)**

```fstar
type cty =
  | TVar     of ident
  | TArrow   of cty & eff & cty
  | TApp     of name & list cty      // named type, incl. arity-0
  | TTuple   of list cty
  | TUnit                            // the sole inhabited erased value
  | TExn                             // Prims.exn, the extensible variant (§8.5)
  | TAny                             // ML's MLTY_Top: representation unknown

type eff = E_Pure | E_Ghost | E_Impure
and expr = { e: expr'; ty: cty; eff: eff }   // every node carries its type
```

"`TAny` … should be *rare*; it is an explicit signal that we lost information, and `--custard_warn_any` reports each occurrence. This is a big usability win over the ML extraction, where `Obj.magic` sprinkles are invisible."

### History of the pipeline

| Period | Extraction |
| --- | --- |
| 2011–2016 | F* to OCaml and F# (the 2016 paper: "F⋆ is programmed (but not veriﬁed) in F⋆, and bootstraps in both OCaml and F#") |
| 2016–2026 | Per-module extraction to OCaml/F#, plus `.krml` files for KaRaMeL (Low* → C, later Rust and Wasm) |
| Sep 2026 | Custard merged (PR #4395, "Custard under the karamel: whole-program monomorphizing extraction") |
| Oct 2026 | The compiler extracts itself with Custard (#4560); Custard becomes the only extractor; `--custard_backend` renamed `--codegen` (#4653); `pulse2rust` and the F# library removed |
| Oct–Dec 2026 | Cherry (#4667); on 14 Dec 2026 the default `fstar.exe` became the Cherry-compiled C build (#4988) |

---

## 2. Custard: one whole-program extractor

### Monomorphization

Custard specializes a function for each distinct argument at a binder that is a type-class dictionary, is marked `[@@@monomorphize]`, or (for the C backends) is a type. **(real, `doc/ref/custard.md` §3)**

```fstar
let rec loop_unrolling ([@@@monomorphize] n: nat) (f: unit -> Dv unit) : Dv unit =
  if n > 0 then (f (); loop_unrolling (n-1) f)
let main = loop_unrolling 10 fun _ -> ()
// "should generate eleven functions (main + 10 specializations of loop_unrolling)"
```

Specialization need not terminate, so it is bounded: `--custard_max_specializations` "default 10000; the whole compiler needs about 1100 for `FStarC.List.map_acc`", with a reported chain on exhaustion (§3.6). The price is that "Custard targets **standalone programs**" and "parametric types do not cross a language boundary": a library must export "concrete, fully applied wrappers such as `let sort_u32 = sort #UInt32.t #u32_ord`" (§4.4). Separate compilation was added later in the form of units (`--custard_unit`, `--custard_link`), in which "generic code crosses the boundary as *source*, instantiated code is emitted locally" (§12), as with C++ templates and Rust generics.

### Erasure

Erasure "has to be applied *before* the term is walked, never after". **(real, `doc/ref/custard.md` §5.1)**

```
a record/variant all of whose fields are erased is erased …; a variant with exactly one
constructor with no non-erased argument is erased; an abbreviation of an erased type is erased;
an arrow whose result is erased and whose effect is `E_Pure`/`E_Ghost` is erased (an arrow into
`E_Impure` is not, because it may have effects).
... a *multi*-constructor variant whose fields are all erased is **not** erased — `type c = | A | B`
still has to carry a tag.
```

Erased things are `unit`, `prop`, `squash`, `Ghost.erased`, `GTot` results, and types marked `must_erase_for_extraction`. Records that become single-field after erasure collapse to their field ("`type foo = { a: prop; b: bool }` ⟹ … `ty = bool`"). A precondition's `#(squash P)` binder is dropped together with its argument, so "the ABI of a function with a `requires` clause is unchanged" (`simplified_effect_system.md` §10).

### Effects at extraction

"Custard's `eff` (§2.2) is a three-point lattice: `E_Ghost < E_Pure < E_Impure`." `E_Pure` code is "Freely droppable, duplicable, reorderable", and `E_Impure` code is none of these. Pulse's `stt` types are not F* effects at this stage. They are type constructors with `[@@extract_as_impure_effect]`, so `a -> stt b p q` extracts like `a -> Dv b` (§7.2). Getting this classification wrong is a silent miscompilation, and §7.3 records one: a recursive call read as pure was deleted. "This was a real bug, and it cost a day."

---

## 3. Targets

| `--codegen` | Output | Runtime | Supports |
| --- | --- | --- | --- |
| `OCaml` | `.ml` | OCaml GC; `fstar.lib` (hand-written realizations only, since 2026) | Everything executable, incl. closures, exceptions, ML references, `Prims.int` (Zarith) |
| `FSharp` | `.fs` | .NET | Same as OCaml (the F# support library was removed in 2026) |
| `C` | C11 `.h` + `.c` | **None**: "the only headers are `<stdint.h>`, `<stdlib.h>`, `<stdbool.h>` … and `<string.h>`" | First-order, monomorphic, no closures or exceptions or `Prims.int` or recursive datatypes (error 368); Pulse references and arrays |
| `Cherry` | C + `cherry.h`/`cherry.c` | Reference counting, big integers, closures, exceptions | ML-style F* (the compiler itself) plus Pulse |
| `KrmlC` | `.krml` → KaRaMeL → C | krmllib | Low*/Pulse code; HACL*, EverParse |
| `KrmlRust` | `.krml` → KaRaMeL → Rust | Rust std | A borrow-checkable subset of Pulse; EverCBOR, DPE |
| `Plugin` | Native plugin for the compiler | Compiler unit | Tactics, `#lang-` extensions |

The direct C backend's rejections, as a table from the design document. **(real, `doc/ref/custard.md` §6)**

| Rejected | Why |
| --- | --- |
| `TVar`, polymorphic `TApp` | no type variables in C; do not pass `--custard_monomorphize_types false` |
| `EFun` in a value position | no closures; mark the parameter `[@@@monomorphize]` (§3.1) |
| abstract types, `Prims.int` in particular | no size, and no width to guess |
| `ERaise`, `ETry`, `DExn`, `TExn` | no exceptions (§8.5) |
| recursive datatypes | a C struct cannot contain itself by value |

The DICE example shows the difference between the two C routes: it "extracts from its six entry points to 1535 lines of C through karamel or 968 lines of C directly … no krmllib, which is the point of replacing karamel rather than sitting on top of it" (custard.md, milestone M10ε). **WebAssembly** exists only through KaRaMeL's older backend ("nothing is ever freed"; last changelog entry 2022), and HACL* once shipped a Wasm build ("WHACL*", 2019). There is no **JavaScript** target. An earlier F* had fully abstract compilation to JavaScript (POPL 2013).

**Evaluation** is strict, call-by-value and left to right for effectful code (part4_computation_types_and_tot.rst). Pure code may be reordered or duplicated by the extractor (`E_Pure`). At compile time the normalizer evaluates terms by reduction ([metaprogramming](metaprogramming.md#2-compile-time-evaluation-the-normalizer)).

---

## 4. KaRaMeL

**KaRaMeL** ("K&R meets ML", formerly KReMLin) compiles F*'s Low*/Pulse output to C. It was "about 10,000 lines of OCaml" in 2017, built as **nanopasses**: "Each cosmetic optimization, no matter how small, is conceptually expressed as a single nanopass … to facilitate audit, as KaRaMeL is part of our TCB" (Everest §2.1.5). Its principle: "features should be supported only insofar as they admit a predictable translation to C with no overhead".

Readable C was a deployment requirement: "KaRaMeL, and the reassurance it provided to consumers of our code of being able to read and maintain the generated C code in an emergency, was a significant enabler of Project Everest's successful code deployments". For Windows, "The generated code had to conform with the coding guidelines of the Windows OS" (Everest §3.3). Data types compile by fixed schemes. Single-constructor single-argument types disappear, constant-only types become enums, single-constructor types become structs, and the rest become tagged unions. **(real, ICFP 2017 Fig. 2: Low* and its C)**

```fstar
let chacha20
  (len:uint32{len ≤ blocklen})
  (output:bytes{len = output.length})
  (key:keyBytes)
  (nonce:nonceBytes{disjoint [output; key; nonce]})
  (counter:uint32) : Stack unit
  (requires (λ m0 → output ∈ m0 ∧ key ∈ m0 ∧ nonce ∈ m0))
  (ensures (λ m0 _ m1 → modifies_1 output m0 m1 ∧
    m1.[output] == Seq.prefix len (Spec.chacha20 m0.[key] m0.[nonce] counter))) =
  push_frame ();
  let state = Buffer.create 0ul 32ul in
  let block = Buffer.sub state 16ul 16ul in
  chacha20_init block key nonce counter;
  chacha20_update output state len;
  pop_frame ()
```

```c
void chacha20(
  uint32_t len,
  uint8_t *output,
  uint8_t *key,
  uint8_t *nonce,
  uint32_t counter)
{
  uint32_t state[32] = { 0 };
  uint32_t *block = state + 16;
  chacha20_init(block, key, nonce, counter);
  chacha20_update(output, state, len);
}
```

### What is proved about the translation

The ICFP 2017 paper formalized Low* as λow* and gave a translation λow* → C* → Clight (CompCert's C). It proves that "the safety and functional correctness properties verified at the F* level carry on to the generated Clight code (via semantics preservation)", and that code using secrets parametrically keeps trace equivalence (side-channel resistance) "at least until the Clight level". These are paper proofs about a model. **(real, ICFP 2017 §1)**

```
The trusted computing base of our verified libraries includes the implementation of the F*
typechecker and the Z3 SMT solver. Additionally, we trust the manual proofs of the metatheory
relating the semantics of λow* to CompCert Clight. The KreMLin tool is informed by this
metatheory, but is currently implemented in unverified OCaml, and is also trusted. Finally, we
inherit the trust assumptions of the C compiler used to compile the code extracted from Low*.
```

Testing found six KaRaMeL bugs that neither the formalization nor the C compiler caught, including C integer promotion (`(255uy + 1uy)/2uy` is 0 in Low* and 128 in C) and `NULL+0` (Everest §4.2). Custard's own record includes "Nested casts were fused unconditionally. This one is severity 2. … wrong on *every* Custard backend" (custard.md §16.2).

### Rust

KaRaMeL's Rust backend turns buffers into slices and pointer arithmetic into `split_at_mut`. The scheme "obviously does not work if the original program" uses an earlier offset after a later one: "this will throw a runtime exception in Rust -- in a sense, our compilation scheme is optimistic" (`lib/AstToMiniRust.ml`). `free` becomes a no-op and `push_frame`/`pop_frame` are removed. The PulseCore paper is explicit about the limit: "not all Pulse programs can be extracted to Rust and pass the borrow-checker; after all, Pulse is more expressive than Rust." Scylla (OOPSLA 2026, formerly "Compiling C to Safe Rust, Formalized") applies the same idea from C and produced an "80,000 line verified cryptographic library, written in pure Rust" from HACL*. It adds: "we currently do not have any formal guarantees about the correctness of the translation."

---

## 5. Cherry: an RC runtime for ML-style F*

Cherry extends Custard's C backend with reference counting so that closures, recursive datatypes, `Prims.int`, strings and exceptions compile to C. "The long-term goal of Cherry is to support extraction of the F* compiler to C, without having to use OCaml", which happened in December 2026 (`cherry.md` "The compiler"):

- the default `fstar.exe` is "extracted with `--codegen Cherry --custard_monomorphize_types true --custard_cherry_stack_mb 8192`";
- "The C is about 130 MB (11 MB compressed), against 12 MB of OCaml";
- `make boot-diff` checks that the Cherry compiler extracts itself to identical C.

| C compiler (Cherry-built F* compiler) | Build | `ChrisCheck.fst` (s) | `Prettify.fst` (s) |
| --- | ---: | ---: | ---: |
| clang 21, ThinLTO | 2.0 min | 7.25 | 10.77 |
| clang 21, no LTO | 1.5 min | 7.81 | 11.63 |
| GCC 15, `-flto=auto` | 2.0 min | 7.84 | 12.41 |

No comparison with the OCaml-built compiler on these two files is given. Cherry needs guaranteed tail calls ("GCC 15 or later on x86-64 or AArch64 (not on Windows), or clang"), because "ML code loops by recursion". Mutually tail-recursive groups become one C function with a `switch`, the rest use `__attribute__((musttail))`, and tail recursion modulo constructors is supported. Exceptions are error returns through a thread-local slot. The memory model in detail is on [memory](memory.md#3-who-frees-and-when).

The cherry.md "Known gaps" section is out of date: it still says "Compiling the F\* compiler itself is a later goal" and "Nothing the size of a compiler component has been compiled yet", and the README still calls Cherry "experimental".

---

## 6. FFI and interop

| Mechanism | Use |
| --- | --- |
| `assume val f : t` + `[@@custard_extern "c_name"]`, `[@@custard_c_header "…"]` | Bind an external function or type; its spec is trusted |
| Target-tagged files (`M-c.fst`, `M-ocaml.fst`, `M-model.fst`) | Per-backend implementations of one interface; "Model implementations must not use `assume`, `admit`, etc. This is checked in CI by `make check-fsti-impls`" (`doc/ref/targets.md`) |
| Units (`--custard_unit`, `.cui`) | Separate compilation; Cherry records inferred calling conventions per binder |
| `<unit>_init_globals` | Non-constant globals are initialized at startup; since 2026 forgetting to call it is error 401 (hacl-pulse had globals "silently 0 because nothing called `Hacl_init_globals`") |
| KaRaMeL bundles, `-library`, `-static-header` | Shape C translation units and public APIs; "*Never mix headers obtained from different runs of KaRaMeL!*" |
| Drop-in C ABIs | HACL*'s NaCl-compatible headers let the "LD preload trick" substitute verified code (ICFP 2017) |
| Callbacks from C | Function pointers (direct C); `Pulse.Lib.Closure` for closures (`custard_closure *`, "a small C trampoline") |

At every boundary refinements are erased, so an unverified caller can violate preconditions: "you need to be careful when calling your extracted F* program from unverified OCaml code, since the OCaml compiler will not complain if you pass in some function that is not a total order where the F* code expects a total order" (part1_execution.rst).

---

## 7. Serialization of values and closures

There is no built-in serialization of values or closures. What exists:

| Need | F* answer |
| --- | --- |
| Binary formats | **EverParse**: verified parser and serializer generators (LowParse combinators, the 3D language, EverCBOR/CDDL/COSE) producing zero-copy C and Rust; deployed in Windows networking |
| JSON / show for OCaml output | `[@@PpxDerivingYoJson]`, `[@@PpxDerivingShow]` attributes ask the OCaml side to derive codecs (unverified) |
| Compiler artifacts | `.checked` files and `.cui` units use F*-written serializers since December 2026 (#4847) |
| Closures | Not serializable; Cherry closures are counted cells with code pointers |

EverParse is the nearest thing to derived codecs with proofs. A format specification yields code proved correct, and in the case of EverParse3D, proved free of double fetches: the Windows deployment required "guaranteeing that the C parsers do not read any portions of an attacker-mutable input buffer more than once" (Everest §3.3).

---

## 8. Performance evidence

| Evidence | Source | How far to trust |
| --- | --- | --- |
| HACL* C "as fast as the fastest pure C implementations in OpenSSL and Libsodium", "1.1x-5.7x slower than the fastest hand-optimized vectorized assembly" | HACL* (CCS 2017) | Authors' measurements, 2017 |
| HACL×N: vectorized ChaCha20/Poly1305/SHA-2 "3-5X faster than scalar code" on AVX2, "5-10X" on AVX512; "our AVX2 code is 3-5% slower than Jasmin" | HACL×N (CCS 2020) | Authors |
| EverCrypt Curve25519 "the fastest verified or unverified implementation on record" (2019), QUIC throughput equal to OpenSSL-backed stacks | EverCrypt (S&P 2020) | Authors |
| EverParse in Hyper-V: under the required "2% in throughput" overhead, "In some cases, our generated code is faster than previous unverified code" | Everest §3.3 | Authors; in production for 5 years |
| Cherry vs OCaml backend vs Lean vs Koka on nine programs (Cherry 0.004×–0.73× of F*'s OCaml backend; within ~0.5–1.5× of Lean and Koka) | `doc/ref/cherry.md` | Authors' ports and suite, December 2026 |
| The OCaml backend's slowness is mostly F*'s integers: "The hand-written OCaml versions are as fast as Cherry in RBMap, NQueens and QSort" | `doc/ref/cherry.md` | Same |
| Custard extraction "164s -> 64s" (#4860), "186 s -> 72 s on the unit-test driver" (#4876) | PR titles | Compile-time only |
| Safe Rust from HACL* via Scylla: 0.77–1.05× of the C's time | Scylla (OOPSLA 2026) | Authors, Apple M3 Max |

---

## 9. Memory

Three tiers, each with its own runtime story: OCaml's GC for ML-style code (or Cherry's reference counting), manual memory with region proofs in Low*, and manual memory with separation-logic ownership in Pulse. The full treatment, with the same buffer function in Low* and Pulse and the generated C, is on [memory](memory.md).

---

## 10. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Verify one language, extract to many (GC, RC, manual) | Prototype on OCaml, ship C or Rust; deployments chose per component | Each backend's semantics must match; refinements vanish at the boundary |
| Whole-program, demand-driven monomorphization | Zero-cost type classes and generics in C; unreachable code never compiled | No library ABI for generic code; whole-program build times |
| A runtime-free C backend for the verified low-level fragment | Output any C project can consume and audit; no krmllib | Closures, exceptions and unbounded integers rejected |
| An RC backend (Cherry) for the functional fragment | The compiler itself runs without OCaml | Large generated C; tail-call requirements on the C compiler |
| Readable generated C as a deployment feature | Adoption at Mozilla, Microsoft, Linux | Formatting and guideline work; still unverified translation |
| A paper proof of a model of the translation plus differential testing | Confidence without the cost of a verified compiler | Six KaRaMeL and several Custard miscompilations were found only by tests |

## Sources

- F* repository, tag `v2026.12.20` (https://github.com/FStarLang/FStar):
  - `doc/ref/custard.md` §0–§7 and §11–§13 (read by a reading agent; quotes checked against the file)
  - `doc/ref/cherry.md` (read in full)
  - `doc/ref/targets.md`, `doc/ref/simplified_effect_system.md` §10, `CHANGES.md` ("Custard is the only extraction backend"), `README.md`, `INSTALL.md`
  - book `part1_execution.rst`, `part4_computation_types_and_tot.rst`, `pulse_extraction.rst`
- PR descriptions and titles: #4395, #4560, #4653, #4667, #4847, #4860, #4876, #4988
- KaRaMeL (https://github.com/FStarLang/karamel): `README.md`, `DESIGN.md`, `book/*.rst`, `lib/AstToMiniRust.ml`, `lib/SimplifyRust.ml`, `Changes.md`, via reading notes
- Protzenko et al., *Verified Low-Level Programming Embedded in F\**, ICFP 2017: https://arxiv.org/abs/1703.00053
- Zinzindohoué et al., *HACL\**, CCS 2017; Protzenko et al., *EverCrypt*, S&P 2020; Polubelova et al., *HACL×N*, CCS 2020: via reading notes (PDFs from project-everest.github.io and microsoft.com)
- Fromherz & Protzenko, *Scylla* (arXiv 2412.15042 v2, OOPSLA 2026): https://arxiv.org/abs/2412.15042
- Ahman et al., *Project Everest: Perspectives…*, TOPLAS 2026, §2.1.5, §3.3, §4.2: https://project-everest.github.io/assets/everest-perspectives-2025.pdf
- Ebner et al., *PulseCore*, PLDI 2025 (Rust extraction limits, DPE sizes), via reading notes
- Swamy et al., *Dependent Types and Multi-Monadic Effects in F\**, POPL 2016 (bootstrap in OCaml and F#)
