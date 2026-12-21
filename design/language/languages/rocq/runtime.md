# Rocq: runtime

Rocq has two run times. Inside the prover, terms are evaluated by three engines (the kernel's lazy reduction machine, a bytecode virtual machine written in C, and native compilation through OCaml), all of which the kernel trusts. Outside the prover there is no Rocq runtime: a program runs only after **extraction** (erase types and proofs, print OCaml, Haskell or Scheme) or after compilation by **CertiRocq** (formerly CertiCoq), a partly verified compiler from Gallina to Clight and WebAssembly. Recent work verifies extraction itself (MetaRocq's erasure to OCaml's Malfunction IR). This page follows a program from `.v` file to machine code, lists what each step trusts, and compares with Lean 4's native compiler. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not compiled.

---

## 1. Pipeline inside the prover

```
.v text
  ─ lexer + extensible camlp5-style grammar (notations, custom entries) →  constr_expr
  ─ interpretation (implicit args, scopes, notations)                    →  glob_constr
  ─ pretyping (unification, coercions, type classes, Program, tactics)   →  EConstr with evars
  ─ kernel: Safe_typing (typing, conversion, guard, positivity, universes)→  constant in the environment
  ─ rocq compile                                                         →  .vo (Marshal'ed OCaml data + VM bytecode segment)
  ─ rocqchk (optional, standalone)                                       →  ✔
```

| Directory (OCaml lines, master 2026-12-19) | Role | Trusted? |
| --- | --- | --- |
| `kernel/` (≈36,400 `.ml`; ≈11,000 of them VM and native code generation) plus `kernel/byterun/` (C interpreter) | Type checking, conversion, VM, native compiler | Yes |
| `checker/` (≈3,800) | `rocqchk` on top of the kernel library | Yes (re-uses kernel modules) |
| `pretyping/` (≈29,500), `engine/`, `tactics/` (≈24,800), `vernac/` (≈32,800), `plugins/` | Elaboration, tactics, commands, extraction, Ltac2, SSReflect | No |

`.vo` files can be built in stages: `-vos` writes interfaces without checking opaque proofs (fast, for downstream work), `-vok` checks them later; `Print Assumptions` reports opaque proofs it could not read in such builds ([verification](verification.md#axioms-and-consistency)).

## 2. Extraction: what is erased and what is trusted

### What is erased

Extraction (Filliâtre and Letouzey; Letouzey's thesis, 2004) translates a Gallina constant and its dependencies to ML:

| Rocq | Extracted |
| --- | --- |
| Terms of a type in `Prop` (proofs) | Removed; a dummy `__` where an argument position remains |
| Types and type families | Removed or turned into ML types; type arguments become `__` |
| Singleton inductives (`sig`, one constructor, one argument) | The inner type ("The typical example is `sig`") unless `Extraction KeepSingleton` |
| Inductives in `Set`/`Type` | ML algebraic types |
| `Fixpoint` | `let rec` |
| `Qed`-opaque proofs of data | Treated as transparent unless `Extraction AccessOpaque` is off |
| Code ML cannot type (rank-2 polymorphism, dependent types) | `Obj.magic` casts |

The manual's own example of an untypable term. **(real, manual "Differences between Rocq and ML type systems")**

```coq
Definition dp {A B:Type}(x:A)(y:B)(f:forall C:Type, C->C) := (f A x, f B y).
```

```ocaml
let dp x y f = Pair ((Obj.magic f () x), (Obj.magic f () y))
```

"Even with those unsafe castings, you should never get error like `segmentation fault` … it comes from a Rocq well-typed terms" (the correctness argument is Letouzey's, on paper, not mechanized for the plugin itself).

### What is trusted

The plugin is ≈8,200 lines of OCaml (`plugins/extraction`), unverified. On top of it, users routinely replace Rocq definitions with ML code; none of the replacement is checked. **(real, manual)**

```coq
Extract Inductive bool => "bool" [ "true" "false" ].
Extract Inductive list => "list" [ "[]" "(::)" ].
Extract Inductive nat => int [ "0" "succ" ]
   "(fun fO fS n -> if n=0 then fO () else fS (n-1))".
Axiom X:Set.  Axiom x:X.
Extract Constant X => "int".
Extract Constant x => "0".
```

The manual's cautions, verbatim in substance:

- "The ML code provided by the user is currently **not** checked at all by extraction, even for syntax errors."
- For `nat` to `int`: "it is theoretically possible to build `nat` values that are larger than OCaml `max_int`. It is the user's responsibility to be sure that no overflow or other bad events occur in practice."
- "Translating an inductive type to an arbitrary ML type does **not** magically improve the asymptotic complexity … `Nat.mul` stays quadratic."
- An unrealized informative axiom becomes an exception labelled `AXIOM TO BE REALIZED` in the output.
- A logical axiom produces a warning "that inconsistent logical axioms may lead to incorrect or non-terminating extracted terms."

| Trusted in an extracted program | Size or risk |
| --- | --- |
| The extraction plugin (erasure, optimizations, printing) | ≈8,200 lines of unverified OCaml |
| Every `Extract Inductive` / `Extract Constant` / `Extract Foreign Constant` | Arbitrary user strings |
| The OCaml (or GHC, or Scheme) compiler and runtime | Large |
| Axioms in `Prop` (classical logic, funext…) | Erased, but an inconsistent axiom can make "impossible" branches reachable |
| `Obj.magic` insertions | Justified on paper |

### Targets

`Extraction Language OCaml | Haskell | Scheme | JSON` (JSON prints the intermediate ML term; plugins can add languages). OCaml is the default and the only one supporting `Extract Foreign Constant` and `Extract Callback` (an FFI to C).

## 3. Verified extraction

MetaRocq's **erasure** is a verified version of extraction's first half: from PCUIC terms to **λbox**, an untyped λ-calculus with a box for erased content, with "verified optimizations to remove lets in constructors, remove cases on propositional terms, switch to an unguarded fixpoint reduction rule and transform the higher-order constructor applications to first-order blocks". The *Verified Extraction from Coq to OCaml* work (Forster, Sozeau, Tabareau, PLDI 2024, distinguished paper) continues it to **Malfunction**, a textual front end to OCaml's internal `Lambda` IR, so the OCaml back end is the remaining trusted compiler. The erasure has been run on the verified checker and erasure themselves (`test-suite/self_erasure.v`).

What remains assumed: the correctness of OCaml's back end, the strong normalization of PCUIC (a metatheoretical assumption of MetaRocq), and that the Rocq kernel agrees with PCUIC.

## 4. CertiRocq: verified compilation to C and Wasm

CertiRocq (renamed from CertiCoq; MIT license) "is a compiler for Gallina … CertiRocq targets WebAssembly and Clight, a subset of the C language that can be compiled with any C compiler, including the CompCert verified compiler. Large parts of the CertiRocq compiler have been verified whereas others are in the process of being verified."

```
Gallina ─MetaRocq erasure→ λbox ─→ λANF (CPS or direct style, optimizations, closure conversion)
        ─→ Clight (theories/Codegen)  ─CompCert→ asm      (or any C compiler)
        ─→ Wasm   (theories/CodegenWasm)
```

The README states the end-to-end theorem and its trusted base precisely. **(real, CertiRocq `README.md`, abridged)**

> "`CertiRocq CompileIO f` (for `f : A -> B` on first-order types) builds an executable that reads the printed `a : A` from stdin and prints `f a`. … `certirocq_compile_io_clight` states that every behaviour of the generated Clight program `pc` … terminates with exit code 0 after printing exactly `print_value p v` (`f a` evaluates to `v`), or runs out of memory. … All assume that the runtime (`runtime/gc_stack.c`, `runtime/certirocq_io.c`) meets `runtime_input_spec` … (the GC, `getchar` and `putchar` behave as specified)."
>
> Default (C route), trusted: "the C printer …, the C compiler (for `ccomp`: its parser and elaboration to Clight, `Asmexpand`, `PrintAsm`; the rest is verified), the assembler and the linker." Optional verified backend: "Trusted: CompCert's `Asmexpand` and `PrintAsm`, the assembler and the linker."

The GC is a generational copying collector in C using OCaml's object layout ([memory](memory.md#3-who-frees-and-when)); a VST proof of it exists in a separate development, and the CertiRocq theorem takes its specification as a hypothesis. Primitive integers, floats, arrays and strings have C implementations in `runtime/prim_*.c`. CertiRocq also compiles MetaRocq's safe checker (`bootstrap/`), giving a checker whose compilation is mostly verified.

## 5. Targets: native, JavaScript, Wasm

| Target | Route | Verified? |
| --- | --- | --- |
| Native via OCaml | Extraction → `ocamlopt` | No (extraction plugin), or MetaRocq erasure → Malfunction → OCaml back end (partly) |
| Native via C | CertiRocq → Clight → CompCert (or clang/gcc) | Mostly, with stated trusted base |
| Haskell, Scheme | Extraction | No |
| WebAssembly | CertiRocq Wasm back end (`LambdaANF_to_Wasm_correct.v`) | Proof files exist; scope not checked here |
| JavaScript | No direct route. Extracted OCaml → `js_of_ocaml` or Melange (unverified, outside Rocq). jsCoq/jsRocq run the *prover* in the browser via `js_of_ocaml` | No |
| LLVM | Not direct; via C (clang) or OCaml | No |

Lean 4 compiles itself and user programs to C (or LLVM bitcode) with no extraction step, and has no JS target either ([Lean runtime](../lean4/runtime.md#pipeline)).

## 6. Evaluation strategy

Gallina has no fixed evaluation order: it is strongly normalizing on well-typed closed terms (assumed), so any strategy gives the same normal form. In the prover the strategy is chosen per command (`cbv`, `lazy`, `cbn`, `vm_compute` is call-by-value). Extracted OCaml is strict, so extraction inserts thunks where laziness matters (`andb`/`orb` are inlined "for the lazy behaviour") and inlines recursors so that `nat_rect` does not compute all recursive calls; extracted Haskell is lazy.

## 7. Kernel evaluation engines

| Engine | Implementation | Speed (manual) | In `rocqchk` |
| --- | --- | --- | --- |
| Lazy reduction / conversion | `kernel/cClosure.ml` (≈3,000 lines), `conversion.ml` | Baseline | Yes |
| `vm_compute`, `<:` | Bytecode compiler in OCaml (`vmbytegen.ml`, `vmemitcodes.ml`) + interpreter in C (`kernel/byterun/rocq_interp.c`), ZINC-style | "dramatically more efficient than … `cbv`" | Not by default ("no VM in coqchk"); `-bytecode-compiler yes` re-enables it |
| `native_compute`, `<<:` | Compile to OCaml (`nativecode.ml`), run `ocamlopt`, dynlink, read back | "typically two to five times faster than `vm_compute`" but with "considerably more overhead" | No |

`native_compute` was unavailable under OCaml 5 until 9.2 re-enabled it "only some x86 setups … for now". The manual's advice: prefer `native_compute` when the VM run takes at least 5–10 s, the input term is small, and the output is small.

## 8. FFI and interop

From Rocq to OCaml: `Extract Foreign Constant f => "f_impl"` declares an OCaml `external` (C function) for an axiom; `Extract Callback "name" f` registers an extracted function for C to call. **(real, manual)**

```coq
Extract Inductive nat => int [ "0" "Stdlib.Int.succ" ].
Axiom f : nat -> nat -> nat.
Extract Foreign Constant f => "f_impl".
(* extracted: external f : int -> int -> int = "f_impl" *)
```

"The external function name … is not checked in any way. The user must ensure that the C functions given to realize the axioms have the expected or compatible types." VeriFFI (Korkut et al., 2025) verifies C functions called from CertiRocq-compiled code against Gallina specs, using the GC's VST specification.

From OCaml into the prover: plugins and Ltac2 `external` declarations bind OCaml functions into the metalanguage (not into Gallina).

## 9. Serialization of values and closures

Gallina values are terms; MetaRocq can quote them into `Ast.term` data, which can be printed or extracted. Extracted OCaml values are ordinary OCaml values (closures included), so `Marshal` works but is untyped and unsafe. `.vo` files are themselves `Marshal`ed OCaml data with a digest per library; `Require` refuses a library compiled against a different version of a dependency. **(real, `vernac/library.ml`)**

```
Compiled library <caller> (in file <path>) makes inconsistent assumptions over library <dir>
```

The critical-bugs list records that `.vo` deserialization was not properly validated ("can lead to segfaults or arbitrary code execution on crafted .vo files") and that `rocqchk` trusted the serialized VM bytecode segment until 9.4 ([verification](verification.md#rocqchk)). There is no closure serialization or code-identity scheme for shipping functions between machines.

## 10. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| `native_compute` 2–5× faster than `vm_compute` at conversion, with more overhead | Manual, "Fast reduction tactics" | Vendor guidance, no benchmark table |
| VM "dramatically more efficient" than `cbv` | Manual | Qualitative |
| Fiat-Crypto field arithmetic about 5× faster than off-the-shelf arbitrary-precision libraries | 2018 PLDI draft of the Fiat-Crypto paper, via search summary | Authors' benchmarks |
| Extracted `nat` arithmetic is unary and slow; mapping to `int` is fast but unchecked | Manual | Structural |
| CertiRocq vs OCaml extraction | Not measured here | Unverified |

Proof-checking speed is a separate concern: 8.19 added `Instructions` (count CPU instructions of a command, Linux) and a profiling trace format; 9.3 `AllocLimit`; 9.4 adds an optional kernel conversion cache.

## 11. Memory

Gallina has no memory model. Extracted programs use the host's GC (OCaml's generational tracing GC); CertiRocq programs use a generational copying GC written in C with a separate VST proof; the prover itself is an OCaml program. The interesting part is how Rocq is used to *reason* about memory in other languages (Iris, RustBelt, VST, CompCert's block/offset model): see [memory](memory.md).

## Rocq versus Lean 4

| | Rocq | Lean 4 |
| --- | --- | --- |
| Executable output | Extraction (OCaml/Haskell/Scheme), CertiRocq (C/Wasm) | Native C/LLVM from the compiler |
| Memory management of programs | Host GC (OCaml) or CertiRocq's copying GC | Reference counting with reuse |
| In-prover evaluation | Lazy kernel machine, bytecode VM (C), native via OCaml | Kernel reducer, IR interpreter, compiled code |
| Verified compilation | CertiRocq (mostly), MetaRocq → Malfunction | None |
| FFI | Unchecked strings to OCaml/C | `@[extern]` C ABI, unchecked |
| JS | None | None |

## Options and questions

- **An option is to separate "the language the prover checks" from "the language that runs" by a verified erasure step** (MetaRocq λbox), then compile λbox. CertiRocq's pipeline (λbox → λANF → Clight/Wasm) is a template that already reaches C and Wasm.
- **An option is to keep a fast evaluator inside the kernel** (VM, native), with an independent checker that can avoid it (`rocqchk` default). The alternative is Lean's: native evaluation as a recorded axiom.
- **Extraction's user mappings are the largest unverified surface** in practice. A language with real machine types and refinements does not need `Extract Inductive nat => int`.
- **What does "the runtime meets its spec" cost?** CertiRocq states it as a hypothesis; a verified GC exists but its earlier specification turned out too weak ([memory](memory.md#16-performance-evidence)).

## Sources

- Rocq source (master 2026-12-19): line counts by `wc` over `kernel/`, `checker/`, `pretyping/`, `tactics/`, `vernac/`, `plugins/extraction/`; `kernel/byterun/` file list; `vernac/library.ml` (digest check); `doc/sphinx/addendum/extraction.rst` (read in full); `doc/sphinx/proofs/writing-proofs/equality.rst` (VM and native sections); `doc/sphinx/practical-tools/coq-commands.rst` (`-vos`/`-vok`, `rocqchk`); `doc/sphinx/changes.rst` (9.2 native under OCaml 5; 8.19 `Instructions`); `doc/changelog/01-kernel/*` (9.4 conversion cache); `dev/doc/critical-bugs.md`
- CertiRocq (https://github.com/CertiRocq/certirocq, shallow clone): `README.md` (read in full), `runtime/` (file list, `gc_stack.c`, `gc_stack.h` headers), `theories/` layout, `theories/Codegen/Harness_input.v` (`runtime_input_spec`)
- MetaRocq `README.md`: erasure, papers (Forster, Sozeau, Tabareau, *Verified Extraction from Coq to OCaml*, PLDI 2024)
- Letouzey, *Programmation fonctionnelle certifiée*, PhD thesis 2004, and *A New Extraction for Coq* (TYPES 2002): cited by the manual as the correctness argument (not re-read)
- Korkut et al., *A Verified Foreign Function Interface between Coq and C* (VeriFFI), POPL 2025 (via search summary)
- Fiat-Crypto speed claim: 2018 PLDI draft of Erbsen et al. (via search summary)
