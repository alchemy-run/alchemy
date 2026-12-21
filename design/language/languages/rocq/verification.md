# Rocq: verification

Rocq is the reference implementation of the **de Bruijn criterion**: proofs are terms, a small kernel checks every term, and everything that produces terms (elaborator, tactics, plugins, automation) is outside the trusted base. This page measures that claim against the record: what the kernel contains and trusts, what `rocqchk` re-checks, which flags and axioms change the theory and how `Print Assumptions` reports them, and the project's own list of about 110 soundness bugs since version 8.0, which grew fast in 2026 as AI-assisted reviewers found guard, universe and module bugs. It then covers proof styles (term proofs, Ltac, SSReflect, Ltac2, Program, Equations, reflection), automation with checkable certificates (Micromega, CoqHammer, SMTCoq), MetaRocq's verified model of the kernel, the large systems verified in Rocq and their cost, and how proofs are kept alive across versions. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not compiled.

---

## The de Bruijn criterion and Rocq's architecture

The **de Bruijn criterion** (after the AUTOMATH system) asks that a prover produce proof objects that a small, independent checker can verify, so that only the checker needs to be trusted. In Rocq:

```
 tactics, Ltac/Ltac2/SSReflect/Elpi, type classes, Program, Equations, CoqHammer, SMTCoq, plugins
                │  untrusted: may loop, crash or produce a wrong term
                ▼
 proof term (CIC) ──► kernel (Safe_typing): typing, conversion, guard, positivity, universes,
                │                              elimination rules, primitives, modules
                ▼
            .vo file ──► rocqchk: re-checks the logical content without the elaborator
```

A theorem ending in `Qed` is **opaque**: its body is stored but never unfolded, so changing the proof cannot change anything downstream. `Defined` keeps it transparent (needed when it must compute, as in well-founded recursion). Async proof checking (the STM) lets `Qed` bodies be checked in parallel or later (`-vos`/`-vok`).

## The kernel

### What it is

The kernel is `kernel/` in the source tree: about 36,400 lines of OCaml at master (2026-12-19), of which about 11,000 are the bytecode compiler and native compiler used by `vm_compute`/`native_compute`, plus a C bytecode interpreter in `kernel/byterun/`. The largest files are the lazy reduction machine (`cClosure.ml`, ≈3,000 lines), `nativecode.ml` (≈2,500), `inductive.ml` (≈2,000, including the guard checker) and `safe_typing.ml` (≈1,900).

### What it checks

| Check | Where it is |
| --- | --- |
| Typing of terms, conversion up to βδιζη and η | `typeops.ml`, `conversion.ml`, `cClosure.ml` |
| Inductive declarations: positivity, sort of constructors, allowed eliminations, variance of cumulative inductives | `indTyping.ml`, `indtypes.ml`, `inferCumulativity.ml` |
| Termination of `fix` (guard condition) and productivity of `cofix` | `inductive.ml` |
| Universe and sort constraints (acyclicity), sort elimination constraints | `uGraph`, `qGraph.ml` |
| Module typing, subtyping, functor application | `mod_typing.ml`, `subtyping.ml`, `modops.ml` |
| Section discharge ("cooking") | `cooking.ml`, `discharge.ml` |
| Primitive types and operations | `cPrimitives.ml`, `primred.ml`, `parray.ml`, `pstring.ml`, `float64*.ml` |
| User rewrite rules (if enabled) | `reduction.ml` and friends |

### What it trusts

| Trusted component | Why it matters |
| --- | --- |
| The OCaml compiler and runtime | The kernel is OCaml; `.vo` files are `Marshal`ed OCaml data |
| The C bytecode interpreter (`rocq_interp.c`) | Every `vm_compute` cast is checked by running it |
| `ocamlopt`, the system linker and `Dynlink` | Every `native_compute` cast compiles and loads OCaml code |
| Hardware IEEE floats, 63-bit integer emulation | Primitive operations reduce by host arithmetic |
| The specifications of primitives (`Axiom mul_spec : …`) | They are axioms; one (`PrimFloat.leb`) was wrong |
| Deserialization of `.vo` files | Historically unchecked (critical bug) |

## `rocqchk`

`rocqchk` (also `rocq check`, formerly `coqchk`) "takes a list of library paths … The content of all these libraries is then type checked." It reuses the kernel's OCaml modules but not the elaborator, tactics or plugins, and by default does **not** use the VM or native compiler. **(real, manual "Compiled libraries checker")**

> "One is to check that a compiled library provided by a third-party has not been forged and that loading it cannot introduce inconsistencies. Another point is to get an even higher level of security. Since `rocq repl` can be extended with custom tactics, possibly ill-typed code, it cannot be guaranteed that the produced compiled libraries are correct. `rocqchk` is a standalone verifier, and thus it cannot be tainted by such malicious code."
>
> "Note that non-logical information is not checked … It excludes for instance anything related to the concrete syntax of objects (customized syntax rules, association between short and long names), implicit arguments, etc."

The footnote spells out the limit of that guarantee: ill-formed non-logical information "might for instance bind `Corelib.Init.Logic.True` to short name `False`, so apparently `False` is inhabited, but using fully qualified names, `Corelib.Init.Logic.False` will always refer to the absurd proposition."

Options: `-o` prints all assumptions; `-admit M` trusts module `M`; `-norec`; and, new for 9.4 (PR #22609, in the unreleased changelog), `-axiom-free`, which "returns a nonzero exit code for axioms (including admitted proofs), disabled safety checks, definitional UIP, or enabled rewrite rules."

The checker is not a separate implementation: it shares the kernel's code, so a kernel bug is usually a checker bug too. The critical-bugs list marks each entry's "impacted coqchk versions", and most say "same".

| | `rocqchk` | Lean's external kernels ([Lean](../lean4/verification.md#checking-proofs-you-did-not-write)) |
| --- | --- | --- |
| Independent code | No (same kernel modules) | Yes (`lean4lean`, nanoda, Rust kernels) |
| Input | `.vo` files | Exported NDJSON terms |
| Avoids native evaluation | Yes by default | n/a (no native evaluation in the kernel) |
| Catches | Plugin/tactic/elaborator bugs, forged `.vo` (mostly) | Same, plus kernel bugs not shared by the second implementation |

## Flags that switch checks off

Several kernel checks can be disabled per definition or globally; the result is recorded and reported. **(real, manual `Print Assumptions`)**

> "Displays all the assumptions (axioms, parameters and variables) one or more theorems or definitions depends on. It also reports inductives that rely on indices not mattering …, as well as uses of disabled typing flags such as `Guard Checking`, `Positivity Checking`, `Universe Checking`, and `Definitional UIP`."
>
> "An opaque constant whose proof was not typechecked by the kernel, because `Skip Qed Typecheck` was on when it was declared, is reported under 'Axioms' as `qualid has an opaque proof not checked by the kernel.`"

| Switch | Effect | Reported |
| --- | --- | --- |
| `#[bypass_check(guard)]`, `Unset Guard Checking` | Non-terminating `Fixpoint` accepted; proves `False` | Yes |
| `#[bypass_check(positivity)]` | Non-positive inductives | Yes |
| `#[bypass_check(universes)]`, `Unset Universe Checking` | `Type : Type` | Yes (but one open bug: not when used during functor application) |
| `Set Definitional UIP` | UIP by conversion; reduction may not terminate | Yes ("seq relies on definitional UIP.") |
| `-impredicative-set` | Different theory | Yes ("Set is impredicative") |
| `-allow-rewrite-rules` | User computation rules; may break subject reduction | Yes, and `rocqchk -axiom-free` |
| `Skip Qed Typecheck` | Opaque proof not checked | Yes |
| `vm_compute` / `native_compute` casts | Trust the VM/native engines | **No** |

Example output for the UIP case. **(real, `test-suite/output/PrintAssumptions.out`)**

```
Axioms:
seq relies on definitional UIP.
```

## Axioms and consistency

`Print Assumptions` walks the dependencies of a constant transitively (through module functors, too) and lists axioms, parameters and section variables. **(real, `test-suite/output/PrintAssumptions.v` and `.out`)**

```coq
Axiom foo : nat.
Module Type T. Parameter bar : nat. End T.
Module M : T.
  Module Hide. Definition x := foo. End Hide.
  Definition bar := Hide.x.
End M.
Print Assumptions M.bar.       (* Should answer: foo *)
```

```
Axioms:
foo : nat
```

The common axioms and what is known about combining them:

| Axiom | Consistent with CIC? | Known conflicts (from the critical-bugs list and the manual) |
| --- | --- | --- |
| Excluded middle `classic` | Yes | Choice + excluded middle was inconsistent with large singleton elimination to `Set` "strictly before 8.1" (historical) |
| Functional extensionality | Yes | — |
| Propositional extensionality | Yes in principle | Several guard-condition bugs made the theory inconsistent with it: in the `Sets` library from the start until 9.0 (fixed 9.0.1), and a commutative-cut bug present since 8.8 (fixed 9.2.1, 9.3.1) |
| Proof irrelevance | Yes | Was briefly broken by a `Prop ≤ Set` conversion bug (V8.2) |
| UIP / K (`eq_rect_eq`) | Yes | Inconsistent with univalence (HoTT library avoids it) |
| Description + decidable equality on reals | Inconsistent with impredicative `Set` | `Reals` in 7.3.1/7.4, when `Set` was impredicative by default (historical) |
| Primitive specs (`eqb_correct`, `mul_spec`…) | Must match the implementation | `PrimFloat.leb` specification was wrong; `PrimInt.asr` implementation was wrong |

**`SProp` instead of an axiom.** Definitional proof irrelevance is available without axioms through `SProp` ([type-system](type-system.md#sprop-definitional-irrelevance-opt-in)), but the manual warns that "conversion checking through bytecode or native code compilation currently does not understand proof irrelevance", and several 2026 bugs involved `SProp` relevance marks.

## The critical-bugs list as evidence about the TCB

`dev/doc/critical-bugs.md` in the Rocq repository records every known bug that could prove `False` or crash in a way that affects soundness, since version 8.0, with component, versions affected, `coqchk` impact, who found it, and the exploit. Read in full at master (2026-12-19):

| Fact | Count |
| --- | --- |
| Entries | about 110 (106 with a "fixed in" field) |
| Not fixed | 5 (VM buffer overflow on huge records; VM/native memory corruption on ill-typed terms from unsafe tactics; `coqchk` checks too little about primitive declarations; two `Print Assumptions` reporting gaps with module functors) |
| Fixed in a 9.x release (2025–2026) | 64 |
| Guard-condition entries | about 21, most introduced by guard-checker extensions in 8.16 (#15434, #15453) and 8.20 (#17986) |
| Found by or with AI systems | 18 entries credit "OpenAI", "Gregory Nisbet (using Gemini)", "Pierre-Marie Pédrot flanked by Claude Opus 5", "AI agents run by Sami Jawhar (code review)", or "Claude Opus/Fable" |

Components, with representative entries:

| Component | Example entry (quoted title) | Affected releases |
| --- | --- | --- |
| Guard condition | "guard checker does incorrect reduction across inner fixpoint, accepting wrong fixpoints" | 8.16 → 9.0.0 |
| Cofixpoint guard | "cofixpoint guard checker passes wrong rectree for nested mutual cofixpoints" | "all releases until V9.2.0 included" |
| Universes / variance | "incorrect variance inference with letin in constructor type" | 8.6 → 9.2.0 |
| SProp | "wrong binder relevance on SProp inductive types during constructor typechecking" | 8.10 → 9.3.0 |
| Primitives | "array literals longer than max_length not rejected by the typechecker" | 8.13 → 9.3.0 |
| Modules | "Missing substitution when strengthening functors" | 8.5 → 9.0.0 |
| Conversion machines | "VM conversion entered a mutual fixpoint with the block's last component", "native compilation mutated statically allocated array literals in place" | various |
| Reduction | "incorrect reification in lazy machine of matches with universe polymorphism" | 8.17 → 9.2.0 |
| `rocqchk` | "rocqchk accepts a forged alias between declared-only fields" (proof of `False` "with no axioms reported, on a crafted .vo"); "rocqchk trusts the serialized VM bytecode segment" | unknown → 9.3 |
| Deserialization (`coqchk`; "coqc trusts that .vo files are well formed") | "deserialization of .vo data not properly checked" ("can lead to segfaults or arbitrary code execution on crafted .vo files") | 8.10 → 8.18.1, fixed 8.19 |
| Side effects / reporting | "unsafe typing flags used inside a section would not be reported by Print Assumptions after closing the section" | various |

One entry, showing the format and the 2026 discovery pattern. **(real, `dev/doc/critical-bugs.md`)**

```
#### incorrect reification in lazy machine of matches with universe polymorphism
- component: "lazy" reduction
- introduced: V8.17
- impacted released versions: V8.17 to V9.2.0
- impacted rocqchk versions: same
- fixed in: V9.2.1, V9.3
- found by: OpenAI
- issue: #22380
- risk: reification of the lazy machine is only trusted
  when it is used to check an application or match/proj …
```

What the list says about trusted bases in practice:

- **The "small" kernel is where most bugs are, and the parts that are not small typing rules are the worst**: the guard checker (a syntactic analysis extended repeatedly for convenience), variance inference, module substitution, and the evaluation engines.
- **Features added for expressiveness add bugs years later.** The 8.16 and 8.20 guard extensions produced bugs found in 2025 and 2026; cumulative inductives (8.6) produced variance bugs found in 2026.
- **The independent checker shares the kernel's bugs** ("impacted rocqchk versions: same" on most entries), and itself had bugs only it had (forged aliases, VM segment).
- **AI-assisted review changed the discovery rate in 2026.** Most 9.2.1/9.3.1 fixes credit AI systems; the corresponding exploits are small `.v` files in `test-suite/bugs/`.
- **Typical risk notes say exploitation needs deliberate effort** ("unlikely to be exploited by chance", "no development in CI was affected"). The list is evidence that the kernel guards against accidents well and against adversaries less well, which matters for agent-generated proofs.

## `vm_compute` and `native_compute` in the TCB

Reduction tactics add an explicit **cast** to the proof term telling the kernel which engine to use when it re-checks the step: `t <: T` (VM) or `t <<: T` (native). **(real, manual "Fast reduction tactics")**

> "These tactics change existential variables in a way similar to other conversions while also adding a single explicit cast … to the proof term to tell the kernel which reduction engine to use."

So the kernel's trusted base includes the bytecode compiler, the C interpreter, the native code generator and the OCaml toolchain whenever a proof uses these casts, and `Print Assumptions` does not mention it. The independent checker avoids this by default: the critical-bugs entries for the VM and native machines say "impacted coqchk versions: none (no VM in coqchk)" / "(no native computation in coqchk)", because `rocqchk` re-checks the casts with ordinary conversion, which may be much slower. The 9.4 fix for "rocqchk trusts the serialized VM bytecode segment" applies only to the non-default `-bytecode-compiler yes`; the fix is to recompile bytecode from the checked body instead of reading it from the file.

| | Rocq `vm_compute`/`native_compute` | Lean `native_decide` ([Lean](../lean4/verification.md#bv_decide-native_decide-and-recorded-trust)) |
| --- | --- | --- |
| Recorded in the term | A cast, interpreted by the kernel | A named axiom per call |
| Reported by the axiom audit | No | Yes (`#print axioms`) |
| Opt-in | No (any proof may use it) | `trustEvalAsAxioms` |
| Independent checker | Re-checks without the engine (slow) | Cannot re-check (axiom) |

## Proof styles

### Term proofs and `Program` obligations

A proof can be a term. `Program` elaborates a program with a rich type and leaves **obligations** (proof goals) to be solved after the fact, generalizing matches with equalities so the obligations have the right hypotheses. **(real, manual "Program Fixpoint")**

```coq
Program Fixpoint div2 (n : nat) : { x : nat | n = 2 * x \/ n = 2 * x + 1 } :=
  match n with
  | S (S p) => S (div2 p)
  | _ => O
  end.
(* obligations: the arithmetic facts for each branch *)
```

### Ltac scripts

Tactic scripts are the most common style; they are fragile under change because they depend on hypothesis names and goal order. **(sketch)**

```coq
Lemma app_length : forall A (l1 l2 : list A), length (l1 ++ l2) = length l1 + length l2.
Proof.
  intros A l1 l2. induction l1 as [| x t IH]; simpl.
  - reflexivity.
  - rewrite IH. reflexivity.
Qed.
```

### SSReflect

Explicit bookkeeping, small proofs, `bool` reflection; the style of Mathematical Components and the Odd Order proof. **(real, manual)**

```coq
Lemma subnK : forall m n, n <= m -> m - n + n = m.
Proof.
move=> m n le_n_m.
elim: n m le_n_m => [|n IHn] m => [_ | lt_n_m].
```

### Equations

Clauses compile to eliminators; `funelim` gives induction following the function; `simp` rewrites with its equations ([type-system](type-system.md#equations)). **(real, Equations `examples/working_with_vectors.v`)**

```coq
Lemma app_assoc {n m k} (v : vector n) (w : vector m) (x : vector k) :
  (_, (v ++ w) ++ x) = (_, v ++ (w ++ x)).
Proof.
  funelim (app v w); cbn; simp app => //.
  now apply eq_cons.
Qed.
```

### Decision procedures by reflection

`ring`, `field`, `lia`, `lra`, `nia`, `psatz` normalize or search outside the kernel and check inside it ([metaprogramming](metaprogramming.md#10-proof-by-reflection-compile-time-computation-that-is-trusted)). `congruence` (congruence closure) since 9.2 handles primitive ints, floats and strings. **(sketch)**

```coq
From Stdlib Require Import ZArith Lia.
Goal forall x y : Z, 27 <= 11*x + 13*y <= 45 -> -10 <= 7*x - 9*y <= 4 -> False.
Proof. lia. Qed.
```

## Hammers and SMT with checkable certificates

| Tool | What runs outside | What the kernel checks |
| --- | --- | --- |
| Micromega (`lia`, `nia`, `lra`, `psatz`) | Oracle (simplex, Fourier–Motzkin, SOS via CSDP) finds a certificate | Reflective checker in Gallina |
| CoqHammer `hammer` (Czajka, Kaliszyk) | Premise selection by machine learning; Vampire, E, Z3, CVC4 | The proof is *reconstructed* by `sauto` (its own proof search) using the premises the ATP used; the ATP proof is not trusted |
| CoqHammer `sauto`, `qauto` | Nothing external | Ordinary proof search |
| SMTCoq (Armand et al. CPP 2011; Ekici et al. CAV 2017) | ZChaff, veriT, CVC4 (cvc5 for abduction) produce proof witnesses | "a certified checker for proof witnesses" in Gallina, run by the kernel |
| Sniper | Preprocessing to first order, then SMTCoq | Same as SMTCoq |
| itauto | Nothing | Reflective SAT-style intuitionistic decision procedure |

SMTCoq's example. **(real, SMTCoq README)**

```coq
From SMTCoq Require Import SMTCoq.
Section group.
  Variable e : Z.  Variable inv : Z -> Z.  Variable op : Z -> Z -> Z.
  Hypothesis associative : forall a b c, op a (op b c) =? op (op a b) c.
  Hypothesis identity : forall a, (op e a =? a).
  Hypothesis inverse : forall a, (op (inv a) a =? e).
  Add_lemmas associative identity inverse.

  Lemma inverse' : forall a : Z, (op a (inv a) =? e).
  Proof. smt. Qed.
End group.
```

Compared with Lean's `grind` (an SMT-style tactic inside Lean that produces proof terms directly, [Lean](../lean4/verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs)), Rocq's design is "external solver plus checker": the checker is verified once, solvers can be swapped, but each certificate format needs its own checker and the solvers' coverage limits what can be proved.

## MetaRocq: a verified model of the kernel

MetaRocq (Sozeau, Forster, Lennon-Bertrand, Tabareau, Winterhalter and others; *Coq Coq Correct!*, POPL 2020; JACM 2025) formalizes **PCUIC**, "a cleaned up version of the term language of Rocq and its associated type system, shown equivalent to the one of Rocq", proves its metatheory, and implements a checker proved **correct and complete** with respect to it. **(real, MetaRocq README)**

> "Implementation of a fuel-free and verified reduction machine, conversion checker and type checker for PCUIC. This relies on a postulate of strong normalization of the reduction relation of PCUIC on well-typed terms. The checker is shown to be correct and complete w.r.t. the PCUIC specification."

Properties proved for PCUIC: weakening, substitution, confluence, context conversion, subject reduction "(case/cofix reduction excluded)", principality, bidirectional typing, elimination restrictions, canonicity, "consistency under the assumption of strong normalization", weak call-by-value standardization. Coverage gap: the formal typing rules cover "all of Rocq except eta-expansion and template polymorphism".

What it does and does not change:

| Question | Answer |
| --- | --- |
| Is the Rocq kernel verified? | No. MetaRocq verifies a separate checker for a model of the same theory |
| Can its checker replace `rocqchk`? | `MetaRocq SafeCheck` runs it inside Rocq on single terms; CertiRocq can compile it (`bootstrap/`). Not a drop-in for whole libraries |
| What remains assumed | Strong normalization (unprovable inside the theory, by Gödel), that PCUIC matches the real kernel, and the extraction/compilation of the checker |
| What it found | The metatheory work drove kernel changes, e.g. on the representation of `match` ("The Curious Case of Case", WITS 2022) |

Lean's analogue is `lean4lean` (a Lean kernel written and partly verified in Lean); Agda has no counterpart of this size.

## Large verified systems and what they cost

| System | What is proved | Size and effort (as reported) | Notes |
| --- | --- | --- | --- |
| CompCert C compiler (Leroy et al.) | Semantic preservation from CompCert C to assembly for ARM, PowerPC, RISC-V, x86 | 2009: 42,000 lines of Rocq, about 3 person-years (CACM); compilation algorithms 14%, semantics 10%, rest proof. Later talks: 50k lines / 4 py (2011); a 2019 paper cites 100k / 6 py | Commercial (AbsInt); open parts LGPL; latest 3.18 (Aug 2026). Unverified: preprocessing, parts of elaboration, assembling and linking (about "10%" of algorithms) |
| CompCert under Csmith | Random testing found wrong-code bugs in every other compiler tested | "the under-development version of CompCert is the only compiler we have tested for which Csmith cannot find wrong-code errors" (Yang et al., PLDI 2011, about six CPU-years) | Csmith did find bugs in CompCert's unverified front end |
| Odd Order theorem (Gonthier et al., ITP 2013) | Feit–Thompson: every finite group of odd order is solvable | Over 150,000 lines, about 4,000 definitions and 13,000 theorems, six years, 15 authors; 4–5 SSReflect lines per informal line | Produced Mathematical Components |
| Four Colour Theorem (Gonthier, 2005) | The four colour theorem | (not measured here) | Pioneered SSReflect and reflection at scale |
| Fiat-Crypto (Erbsen, Philipoom, Gross, Sloan, Chlipala, S&P 2019) | Correct-by-construction field arithmetic for elliptic curves, generated as C/Rust/Go/Java | MIT's 2019 press release: about 90% of Chrome's HTTPS connections used the generated code via BoringSSL (estimate) | A Gallina program that generates code, proved correct; uses a reflective rewriter |
| CertiKOS / mC2 (Gu et al., OSDI 2016) | Functional correctness of a concurrent OS kernel (fine-grained locking) | 6,500 lines of C and x86 assembly; under 2 person-years for the concurrency extension; about 40k lines of definitions and 50k lines of proof scripts | Others later cite 3 py |
| VST (Appel et al.) | Separation logic for CompCert C, proved sound against CompCert's semantics | Verified SHA-256 and HMAC (OpenSSL), a generational GC, many examples | Program logic plus Floyd automation ([memory](memory.md#vst-separation-logic-for-c)) |
| Iris / RustBelt (Jung, Krebbers, Dreyer, Birkedal et al.) | Concurrent separation logic; soundness of λRust's type system and of `Arc`, `Rc`, `Cell`, `RefCell`, `Mutex`, `RwLock`… | (not measured here) | RustBelt Relaxed found a real data race in `Arc::get_mut` |
| CertiRocq | Gallina to Clight/Wasm | (not measured here) | Trusted base stated in its README ([runtime](runtime.md#4-certirocq-verified-compilation-to-c-and-wasm)) |
| Jasmin, bedrock2, Vellvm | Crypto compiler, low-level language and compiler, LLVM IR semantics | (not measured here) | In Rocq's CI (Jasmin, bedrock2) |

**seL4 is not a Rocq development** (it is verified in Isabelle/HOL); it is the usual comparison point for CertiKOS.

## Proof maintenance and breakage across versions

**Releases change things on purpose.** Every release's changelog marks potentially breaking changes "**Changed**", and many come with deprecation warnings first. Examples from 8.19–9.3: `replace … by tac` no longer tries hypotheses (8.19); `auto using` treats references differently (8.20); Ltac2 argument order of `fold_left2` changed (8.20); the standard library split and rename to `Stdlib` (9.0); sort-polymorphic instance syntax `@{s ; u}` (9.1); SSReflect `rewrite` renamed `rw` (9.3); custom entry names qualified (9.2).

**The CI contract keeps large libraries compiling.** About 80 external projects are built on every pull request to the prover; a change that breaks one must come with an **overlay** (a patch to that project) and the project owners must merge it within 7 days or lose their place ([tooling](tooling.md#ci-of-reverse-dependencies-as-a-stability-mechanism)).

**Survey evidence.** *QED at Large* (Ringer, Palmskog, Sergey, Gligoric, Tatlock, 2019) singles out proof maintenance as the largest gap between proof engineering and software engineering, one that "discourages experts from changing a system after verification". Proof repair tools built on Rocq (PUMPKIN PATCH, PUMPKIN Pi, "Proof repair across type equivalences", PLDI 2021) and AI agents are the current responses ([tooling](tooling.md#proof-repair-and-ai)).

## Testing as evidence

QuickChick (in the Rocq Platform "full" set) generates random tests for executable Gallina properties, with derived generators and shrinkers, and can prove generators complete. It is the usual way to test a specification before proving it.

## Rocq versus Lean 4

| | Rocq | Lean 4 |
| --- | --- | --- |
| Kernel | ≈36k lines OCaml incl. VM and native; termination and modules inside | Small C++ kernel; no termination checker, no modules |
| Independent checking | `rocqchk` (shares kernel code); MetaRocq's verified checker for a model | Several independent kernels via export |
| Trust audit | `Print Assumptions` (axioms + disabled checks; not VM/native) | `#print axioms` (incl. one axiom per `native_decide`) |
| Published bug history | `dev/doc/critical-bugs.md`, about 110 entries | No equivalent list found |
| Automation | Reflective decision procedures, external solvers with certificate checkers, CoqHammer reconstruction | `grind`, `omega`, `simp`, `bv_decide`, lean-smt (reconstruction) |
| Largest verified software | CompCert, Iris/RustBelt, Fiat-Crypto, CertiKOS, VST | (software verification is newer: `vcgen`, Velvet) |
| Largest verified mathematics | Odd Order, Four Colour, MathComp | Mathlib |

## Options and questions

- **An option is a trust report that includes everything** (axioms, disabled checks, and the evaluators used). Rocq's misses VM/native; Lean's misses nothing native but has no disabled-check flags to report.
- **An option is to keep termination checking out of the kernel** (Lean) or in a separately verified component: Rocq's guard condition alone produced about 21 critical bugs.
- **An independent checker should share no code with the kernel** if it is to catch kernel bugs; `rocqchk` mostly re-runs the same code.
- **"External solver plus verified certificate checker" versus "proof-producing solver"**: Rocq has the first (SMTCoq, Micromega), Lean the second (`grind`). The first lets solvers change freely; the second avoids per-format checkers.
- **Adversarial proofs.** If agents generate proofs, the kernel is facing an adversary, not a careful human. The 2026 bug wave suggests a design option: a minimal kernel for agent-produced proofs, with convenience features (guard extensions, VM casts, cumulativity) disabled or re-checked.
- **Question for a new language:** which checks (refinement discharge, IAM inference, Layer well-formedness) belong in the kernel, and which can be elaborations that produce kernel terms ([design §9.2](../../design.md#92-trust))?

## Sources

- Rocq source (master 2026-12-19): `dev/doc/critical-bugs.md` (read in full; counts computed with `awk` over the file), `kernel/` and `checker/` (file list and line counts), `doc/sphinx/practical-tools/coq-commands.rst` (`rocqchk` section, read in full), `doc/sphinx/proof-engine/vernacular-commands.rst` (`Print Assumptions`), `doc/sphinx/proofs/writing-proofs/equality.rst` (VM/native), `doc/sphinx/language/core/inductive.rst` (guard condition), `doc/sphinx/addendum/sprop.rst`, `doc/sphinx/addendum/program.rst`, `doc/sphinx/addendum/micromega.rst`, `doc/sphinx/proof-engine/ssreflect-proof-language.rst`, `doc/sphinx/changes.rst` (8.19–9.3), `doc/changelog/09-cli-tools/22609-axiom-free-checker-Added.rst`, `test-suite/output/PrintAssumptions.{v,out}`
- MetaRocq README (https://github.com/MetaRocq/metarocq): PCUIC properties, SafeChecker, papers
- Equations `examples/working_with_vectors.v`; SMTCoq README (https://github.com/smtcoq/smtcoq); CoqHammer README (https://github.com/lukaszcz/coqhammer)
- Leroy, *Formal verification of a realistic compiler*, CACM 52(7), 2009 (figures via search summary of the paper and the Cornell CS 6120 write-up): https://xavierleroy.org/publi/compcert-CACM.pdf
- https://compcert.org/ and https://compcert.org/motivations.html (release 3.18, Csmith quote, "about 90%" of algorithms verified)
- Yang, Chen, Eide, Regehr, *Finding and Understanding Bugs in C Compilers*, PLDI 2011: https://users.cs.utah.edu/~regehr/papers/pldi11-preprint.pdf (quote via compcert.org and search summary)
- Gonthier et al., *A Machine-Checked Proof of the Odd Order Theorem*, ITP 2013: https://www.cs.unibo.it/~asperti/PAPERS/odd_order.pdf (figures via search summary)
- Erbsen et al., *Simple High-Level Code for Cryptographic Arithmetic*, IEEE S&P 2019; MIT News, June 2019 (90% estimate, via search summary)
- Gu et al., *CertiKOS: An Extensible Architecture for Building Certified Concurrent OS Kernels*, OSDI 2016: https://www.usenix.org/system/files/conference/osdi16/osdi16-gu.pdf (figures via search summary)
- Ringer et al., *QED at Large*, Foundations and Trends in PL 5(2–3), 2019: https://dependenttyp.es/pdf/QEDatLarge.pdf (abstract and conclusion via search summary)
- Dang et al., *RustBelt Meets Relaxed Memory*, POPL 2020: https://plv.mpi-sws.org/rustbelt/rbrlx/paper.pdf (via search summary)
- Lean comparison: [Lean verification](../lean4/verification.md)
