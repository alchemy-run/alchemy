# F*: verification

F* verifies programs mainly by generating verification conditions (VCs) and sending them to the Z3 SMT solver. The normalizer, tactics and hand-written lemmas handle what SMT cannot. Because SMT proofs produce no proof terms, F* has no small kernel that re-checks proofs, and its trusted computing base is large: the type checker, the encoding of VCs into SMT-LIB, Z3, the extractor and the C compiler. In November 2026 it shrank somewhat. A separate checker module ("Core", about 59k lines) became the only place VCs are generated, and the elaborator, unifier and tactics became untrusted. F* has verified more deployed code than any other dependently typed language: HACL* in Firefox, Linux and Python; EverParse in the Windows Hyper-V network stack; and code in the Windows kernel. The cost was a large expert team, years of proof maintenance, and a long fight with proof instability. Since 2026 the F* team reports agents writing proofs at the 100,000-line scale. Back to [overview](overview.md). Refinements, SMT patterns and the instability problem are on [type-system](type-system.md#11-proof-instability); Pulse's separation logic is on [memory](memory.md).

Snippets are **(real)** when copied from a cited source (paths relative to the F* repository at tag `v2026.12.20` unless stated), **(sketch)** when written for this page.

---

## 1. The proof workflow: SMT first

You write the specification as types (refinements, `requires`/`ensures`, `Lemma`). F* generates one obligation per leaf goal, and Z3 tries each. When Z3 fails, the programmer adds facts: assertions, calls to lemmas that are themselves proved by SMT, or `calc` chains. **(real, `doc/book/code/Part1.Lemmas.fst`)**

```fstar
let rec rev_involutive #a (l:list a)
  : Lemma (reverse (reverse l) == l)
  = match l with
    | [] -> ()
    | hd :: tl ->
      // (1) [reverse (reverse tl) == tl]
      rev_involutive tl;
      // (2) [reverse (append (reverse tl) [hd]) == h :: reverse (reverse tl)]
      snoc_cons (reverse tl) hd
      // These two facts are enough for Z3 to prove the lemma
```

A proof by induction is a recursive total function, and the recursive call is the induction hypothesis; "F* and Z3 cannot do proofs by induction automatically" (part1_lemmas.rst). The book describes the interactive loop: "At each point in your program or proof, you can use `assert` to check what the prover "knows" at that point" (part1_quicksort.rst).

| Proof route | When F* users reach for it |
| --- | --- |
| SMT (refinements, `assert`, lemma calls, `SMTPat`) | Default; linear arithmetic, equalities, case splits, quantifiers with good triggers |
| Normalization (`assert_norm`, `normalize_term_spec`, `compute ()`) | Ground computations (`pow2 19 == 524288`), interpreter-style tests |
| `calc` chains | Equational reasoning step by step; each step is a separate goal, which helps stability |
| Tactics (Meta-F*) | Nonlinear arithmetic normalization, AC rewriting, bit-vector conversion, separation-logic framing, lambda-heavy goals |
| Pulse's checker | Heap reasoning: symbolic execution with many small SMT queries |

The intro is frank about the limits of the default: "F*'s use of an SMT solver for proof automation is unique among languages with dependent types, though in return, one needs to also trust the combination of F* and Z3".

---

## 2. The trusted computing base

The **trusted computing base** (TCB) is everything that must be correct for "verified" to mean anything.

| Component | Trusted? | Notes |
| --- | --- | --- |
| Parser, desugarer, elaborator (`TcTerm`), unifier (`Rel`), type-class resolution | Not for proofs since Nov 2026 | "TcTerm runs once … It proves nothing: the guards it builds are discarded" (`core_typechecking.md`) |
| Core checker (`FStarC.TypeChecker.Core`) | **Yes** | "the only generator of verification conditions"; "127 / 59k" modules/lines in its closure after PR #4605 |
| SMT encoding (F* terms → SMT-LIB) | **Yes** | No proof reconstruction; 2026 bugs included SMT-LIB injection through real literals |
| Z3 (5.3.0 by default) | **Yes** | "we have yet to find a soundness bug in Z3 triggered by the proof of an F★ program" (Everest) |
| Tactics | No | "Core trusts nothing a tactic produces" |
| Normalizer | **Yes** (used by Core for conversion) | Includes native "primitive steps" (bit vectors, integers) |
| `assume`, `admit`, `assume val`, `--admit_smt_queries`, `--__no_positivity` | Escape hatches | `--report_assumes error` forbids `assume` and `admit` |
| Extraction (Custard), KaRaMeL, OCaml/C compilers | **Yes** | KaRaMeL has a paper proof for a small first-order core only (see section 7) |
| PulseCore semantics and native compilation of Pulse | **Yes** | "The definition of run is part of our trusted computing base … This native compilation of Pulse is part of our trusted computing base" (PulseCore paper) |

### Core: the 2026 move to a smaller checker

Core began in 2023 (0.9.7.0) as a memoizing checker for unification solutions. In November 2026 (PR #4605, "Use the Core typechecker as F*'s only VC generator; Rel computes no guards") it became the sole source of VCs. **(real, `doc/ref/core_typechecking.md` §1)**

```
`FStarC.TypeChecker.Core` is the only generator of verification conditions
(VCs) in F*. Every term of a top-level declaration is checked in two steps:
1. **Elaboration.** `TcTerm` runs once, with `env.admit` set. It infers
   implicit arguments, universes and types, inserts coercions and monadic
   annotations, and runs the tactics that produce terms. It proves nothing:
   the guards it builds are discarded. The result is a fully elaborated
   term with no unification variables.
2. **Checking.** Core checks the elaborated term as it is, and computes its
   VC, which is discharged by the SMT solver (or by tactics).
Core is a checker, not an elaborator. It does no unification and no
inference of implicits, and it does not depend on `Rel`, `TcTerm` or
`TcUtil`. It is a small, self-contained basis for a more trustworthy core
of F*.
```

It is not a Lean-style kernel. It still generates SMT goals rather than checking proof terms, it is tens of thousands of lines rather than ~6k ([Lean verification](../lean4/verification.md#kernel-trust)), and it is "not entirely independent of TcTerm. A few `Env` callbacks used by shared modules dispatch to TcTerm at runtime" (§10). There is no external re-checker and no proof export. The Everest retrospective states the gap plainly: "F★ lacks a kernel checker and also trusts both the encoding of verification conditions to the SMT solver and the SMT solver itself". It recalls that "a prior version of F★ did use a formally certified core typechecker" (2012) and that Fine, a predecessor, "did support proof reconstruction from Z3 … though … proof reconstruction was slow".

### Soundness bugs

"In total, we have found 26 soundness bugs in F★, including three open issues that are undergoing repair. … Most soundness bugs in F★ have been due to implementation bugs (e.g., due to incorrect or missing checks), but three issues were more conceptual" (Everest perspectives §4.2). The 2026 fixes are listed on [type-system](type-system.md#13-soundness-record). One of them was found by an AI model: PR #4378 reports "We ran Opus 5 to find unsoundnesses in this PR: it found 2 preexisting ones, and 4 new ones. All of them are fixed."

### Comparison

| | F* (2026) | Lean 4 ([verification](../lean4/verification.md)) | Rattle ([verification](../rattle/verification.md)) |
| --- | --- | --- | --- |
| Proof objects | None for SMT steps | Kernel terms for everything | AnTT terms, generated obligations |
| Checker of record | Core (~59k lines) + SMT encoding + Z3 | ~6k-line kernel; external kernels | AnTT kernel; proved backend |
| SMT | Default, trusted | Optional (lean-smt replays; lean-auto trusts) | None |
| External trust tracked | `assume`/`admit` reportable; no axiom list per theorem | `#print axioms`, one axiom per `native_decide` | Ledger of assumptions |
| Compiled code proved? | No (KaRaMeL paper proof of a core only) | No | Backend MIR → x86 proved on a model |

---

## 3. What the SMT encoding does

Every F* term becomes an SMT `Term`. Types become `HasType` predicates, functions become uninterpreted symbols with equations triggered by patterns, recursive functions carry fuel, and inductive types use a custom encoding instead of Z3's datatype theory. **(real, `under_the_hood/uth_smt.rst`)**

```smt2
(declare-fun SMTEncoding.add3 (Term Term Term) Term)
(assert (! (forall ((@x0 Term) (@x1 Term) (@x2 Term))
                   (! (= (SMTEncoding.add3 @x0 @x1 @x2)
                         (Prims.op_Plus (Prims.op_Plus @x0 @x1) @x2))
                    :pattern ((SMTEncoding.add3 @x0 @x1 @x2))
                    :qid equation_SMTEncoding.add3))
        :named equation_SMTEncoding.add3))
```

The consequences users meet:

- **Only first-order.** "This encoding comes with some loss in precision, particularly for lambda terms": two syntactically identical lambdas in different places are not provably equal (part1_quicksort.rst).
- **Arrows have no congruence.** "F*'s SMT encoding gives arrow types no congruence, since each arrow is encoded as its own constant" (`simplified_effect_system.md` §13.5).
- **Background size.** The default prelude (Prims, Pervasives) is "about 150,000 lines of SMT2 definitions and comments".
- **Weak hypotheses.** A `squash p` hypothesis is weaker than a refinement `_:unit{p}`, "and the hypothesis is then silently useless" on large goals (`simplified_effect_system.md` §13.2).

Since August 2026 each leaf goal is checked separately (`(push) (assert (not goal)) (check-sat) (pop)`), and a failure prints `Failed to prove: …` with its context.

---

## 4. Meta-F\*: tactics when SMT is not enough

Meta-F* (2018–2019) lets proofs and code generators be written in F* itself ([metaprogramming](metaprogramming.md#3-meta-f-tactics-and-metaprograms-in-f)). Its role in verification is surgical: "we will use the SMT for the things it can do well, and mostly write tactics to "preprocess" obligations and make them easier for the solver". The Everest retrospective lists what it was used for: "many proofs involved reasoning about non-linear arithmetic, which is poorly automated by SMT solvers. However, many proofs are streamlined simply by rewriting terms into a normal form by associativity and commutativity—we relied on tactics for such proof steps. Similarly, we developed tactics to convert reasoning about operations on bounded machine integers into properties of bit vectors, and then used Z3's bit vector solver." Steel's separation-logic framing was also a tactic, "avoid[ing] using the SMT solver for heap reasoning". **(real, `doc/book/code/Part5.Mapply.fst`)**

```fstar
let test () : Lemma (requires p) (ensures s) =
  assert s by (
    mapply (`qr_s);
    focus (fun () ->
      mapply (`p_q);
      smt());
    focus (fun () ->
      mapply (`p_r);
      smt());
    ()
  )
```

The ESOP 2019 paper (arXiv 1803.06547) measured this on a Poly1305 lemma that "requires 41 steps of rewriting for associativity-commutativity". Run against 200 random seeds, SMT alone succeeded 0.5% of the time at the default resource limit and 24% at 100×. A canonicalizing tactic followed by SMT succeeded 100% of the time, and native compilation of the tactic made it "about 5x" faster. **(real, Meta-F* paper, evaluation table)**

| Setup | Success rate (200 seeds) | Tactic time (s) | Total (s) |
| --- | --- | --- | --- |
| smt1x | 0.5% | – | 2.937 |
| smt100x | 24% | – | 8.550 |
| interpreted tactic | 100% | 1.156 | 4.003 |
| native tactic | 100% | 0.212 | 3.071 |

Its trust argument follows LCF: "Using LCF style makes the primitives part of the TCB. However, given the primitives are sound, any combination of them also is, and any user-provided metaprogram must be safe due to the abstraction imposed by the Tac effect". It also states the limit: "Unlike these hammers, Meta-F⋆ does not aim to reconstruct SMT proofs, gaining efficiency at the cost of trusting the SMT solver."

---

## 5. Proof engineering and maintenance cost

### What was verified, and at what size

| Artifact | Size | Deployed in | Source |
| --- | --- | --- | --- |
| Project Everest, total | ~1.3M lines of F* source; ~66,000 SMT queries; ~622,000 obligations; ~4,200 checked files | — | Everest perspectives §1 |
| HACL* (Low*) + ValeCrypt | ~245,000 lines of F* and Vale → ~135,000 lines of verified C and assembly; elsewhere "212,000 lines of F★ code … generating 101,000 lines of C code" for HACL* alone | Firefox (NSS), Linux kernel (WireGuard), Python `hashlib` (3.12+), mbedTLS, Tezos, ElectionGuard | Everest perspectives; fstar-lang.org |
| EverParse / 3D | Windows network virtualization: "around 30,000 lines of verified C code from about 5,000 lines of heavily commented 3D specification" (PLDI 2022: 5,026 `.3d` lines → 22,393 lines of C, checked and generated in 82.1 s); "more than a hundred different kinds of messages spanning four different protocols" | Hyper-V virtual network stack ("in production for 5 years now, without incident … never been patched directly"), eBPF for Windows; the whole toolchain ships in the Windows build | Everest perspectives §3.3; EverParse3D (PLDI 2022) Fig. 4 |
| EverParse (2019) | TLS 1.0–1.3 message formats, 293 datatypes: 1,601 lines of spec → 69,534 lines of F* → 192,229 lines of C, verified in 46 min | miTLS (high-level), mbedTLS (PKCS #1) | EverParse (USENIX Security 2019) Table 1 |
| Low* code by hand | "more than 100,000 lines of code were written and verified in Low★ by hand" | — | Everest perspectives §2.1.3 |
| Noise* | 59 protocol variants proved once in ~40,000 lines of generic code | — | Everest perspectives §2.1.7 |
| PulseCore + evaluation | ~15,000 lines (logic), 31,791 lines of Pulse (task pools, DPE, data structures) | DPE: Rust and C | PulseCore paper |
| EverCBOR / EverCDDL / COSE | 6k spec + 26k impl/proof lines (CBOR); 6k + 23k (CDDL) | C and safe Rust | EverCBOR paper |

### Cost

The retrospective gives no person-year total. It gives a team size ("21 researchers and engineers at Microsoft Redmond and Cambridge, three from INRIA (Paris), and one from LRI (Orsay)" at the start, later three institutions in five locations, plus interns and students), a duration (2016–2021, "slated to take 5 years"), and a ratio: "in projects like HACL★ that focused on producing executable C and assembly code, our proof-to-code ratio of 2:1 compares quite favorably with other verification efforts". Its other cost statements:

| Cost | Quote (Everest perspectives) |
| --- | --- |
| Pointer data structures in Low* | "a doubly-linked-list library took one team member more than six months to complete, requiring many layers of abstractions to tame reasoning about memory footprints" |
| Upgrading a large proof base | HACL* was pinned in 2017–2018; upgrading it to the latest F* "took nearly a year" |
| Fragile code rewritten by hand | HACL* streaming APIs were "almost entirely rewritten in a very manual style, performing memory reasoning entirely by explicitly calling lemmas, disabling non-linear arithmetic, pruning the context … and adding verbose intermediate assertions" |
| Migrating to better logics | "porting all our Low★ code to Steel was too labor intensive to attempt seriously" |
| Expertise | Team members had to master "the protocol standard; the low-level system design; the Hoare-style program logic and how to write scalable, stable proofs … No one person in the team was expert in all of this" |
| Verdict | "Formally verifying industrial-grade software at scale is feasible, though it still requires considerable effort" |

### Maintenance practice

SMT proofs tolerate many edits: "reordering the clauses in a conjunct, strengthening a precondition or weakening a postcondition, switching between specification styles … are handled seamlessly, in the vast majority of cases" (Everest §4.3.1). The expensive part is instability, covered in full on [type-system](type-system.md#11-proof-instability): small rlimits, `calc`, abstraction, context pruning, disabling nonlinear arithmetic, `--quake`, and moving brittle steps to tactics. The CI practice was a set of pinned commit hashes advanced four times a day once all projects built together (§2.1.8).

---

## 6. AI-assisted proof

The F* team built the largest public dataset of SMT-assisted proofs and then, in 2026, used agents to write large verified systems.

| Work | Result as reported | Source |
| --- | --- | --- |
| *Towards Neural Synthesis for SMT-Assisted Proof-Oriented Programming* (ICSE 2025) | 600K lines of F* (~32K definitions), extended to 940K lines / 54K definitions; "the largest corpus of SMT-assisted program proofs coupled with a reproducible program-fragment checker"; best model solved ~35% of lemmas, 41% of dependently typed definitions, 61% of simply typed goals | arXiv 2405.01787; figures as summarized in Everest perspectives §5.3 |
| Book, part 7 (2026) | "starting in late 2025, with the availability of models such as Claude Opus 4.5 and GPT-5.2 … the promise of AI automation for proofs has largely become a reality" | `agentic/agentic.rst` |
| `rev` + involution proof | "cost around $0.33 with Claude Sonnet 4.6, producing a 43 line file" | `agentic_getting_started.rst` |
| AlgoStar / AutoCLRS | "more than 50 algorithms and data structures from … CLRS … functional correctness and worst-case complexity analysis", agent-written | `agentic_sorting_algorithms.rst`; AlgoStar README |
| Verified generational GC for OCaml (Pulse → C) | "about 80,000 lines of F* and Pulse"; "about 2,000 lines of verified C"; "At no stage did I provide any proof hints or write any code"; 1.01×–2.34× slower than stock OCaml 4.14 on 8 benchmarks, "very preliminary" | RiSE blog, 2026-08-21 |
| Calculator service | "about 4,500 lines of F* and Pulse code, but we do not need to inspect any of it"; "about 300 lines of C" | `agentic_state_machines.rst` |
| TLS 1.3 client and server | "about 2 weeks of agentic programming … around $3000 in tokens using GPT-5.5"; ">130,000 lines" of implementation; "about 45,000 lines of C" that interoperate with OpenSSL; no cryptographic security proof; "not … production ready" | `agentic_tls.rst` |
| EverParse refactoring | "a 253 commit pull request … changing 100s of files. The dependently typed rubric ensured that the result is correct" | `agentic_rubrics_templates_audits.rst` |
| *Proofs Promptly* (ICFP 2026 experience report) | "three experts, over the course of two weeks, completed case studies" estimated at "roughly half a year" by hand: verified data structures, translating unverified code with inferred specifications, porting proofs to new frameworks | Abstract via the ICFP table of contents (full text not accessible) |
| *Misquoted No More* artifact (ICFP 2026) | Of "over 900 top-level definitions … for around 80 of them the actual definition was produced by Claude" (Opus 4.6+), "extremely good at doing F★ proofs with minimal human guidance" | arXiv 2602.19973 |

The methodology (rubrics, templates, audits, SPOTs) is summarized on [tooling](tooling.md#5-agents-as-users). The F* team's warnings about it:

- On specifications: "Auditing specifications is the main bottleneck" (GC blog).
- On algorithmic fidelity: "agents are prone to cheating in this regard, e.g., producing an implementation of insertion sort and claiming that it is quicksort. For this, we offer nothing more than a plain old code review" (book).
- On models versus code: "a proof about a model does not automatically verify the original implementation" (website).

One rubric technique shows what F*'s types can enforce. The comparison function is passed only as an `erased` value together with an instrumented version, so "from parametricity, … the sorting algorithm is forced to use the instrumented total order for comparisons … every comparison must tick the counter", and the complexity bound becomes part of the type (`agentic_sorting_algorithms.rst`).

---

## 7. What is not verified: extraction and the runtime

| Step | Status |
| --- | --- |
| Erasure and extraction to OCaml/F#/C (Custard) | Unverified whole-program compiler written in F* (2026) |
| KaRaMeL (C, Rust) | "we formalized the input language to KaRaMeL as a minimalist first-order fragment of C, and proved on paper the correctness of a translation … though the implementation of the KaRaMeL compiler was in unverified OCaml" (Everest §2.1.5); six miscompilation bugs found by testing, including C integer promotion (`(255uy + 1uy)/2uy`) and `NULL+0` |
| Refinements at the boundary | Erased: unverified callers can violate preconditions ("the OCaml compiler will not complain", part1_execution.rst) |
| Quotation of shallowly embedded IO programs | *Misquoted No More* (ICFP 2026) gives a framework (SEIO★) in which a metaprogram generates a typing derivation for the quoted program, and a verified syntax generation function produces a deep embedding with a robust relational hyperproperty preservation guarantee; one assumption remains in the derivation-generating metaprogram, per its artifact |
| Pulse concurrency on real hardware | Interleaving semantics with sequentially consistent atomics; native compilation trusted |

The Everest team's explicit position is pragmatic: "The academic community has also focused more on foundational results that minimize the trusted computing base, whereas our focus was more pragmatic and focused on automation at scale with transpilers & SMT solvers" (§4.6).

---

## 8. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| SMT as the default prover with no proof terms | Proofs at the scale of a million lines; proofs survive many refactorings | Large TCB; instability; no independent re-check |
| A separate, small VC generator (Core) with an untrusted elaborator, unifier and tactics | Narrows trust to one module; tactics need no trust | Still trusts the SMT encoding and Z3; not a kernel |
| Proof reconstruction from SMT into a kernel (as Fine did, as lean-smt does) | Small TCB | "proof reconstruction was slow" (Everest), even at Fine's scale |
| Escape-hatch reporting (`--report_assumes error`) | Agents cannot silently admit | Coarse: no per-theorem axiom list like Lean's `#print axioms` |
| Rubrics as dependently typed interfaces for agent work | Review a type, not 100k lines | Writing a good rubric needs an expert; models can still be unfaithful to the algorithm |
| Generated C at hand-written quality, plus a paper-proved core translation | Adopters can read and even hot-patch output; key to Windows and Firefox deployments | The translation is not proved end to end; miscompilations found only by tests |

## Sources

- F* repository, tag `v2026.12.20`: `doc/ref/core_typechecking.md` (§1, §5, §6.9, §10, §11), `doc/ref/simplified_effect_system.md` (§13, §14), `CHANGES.md`, book chapters `part1/*.rst`, `part5/part5_meta.rst`, `under_the_hood/uth_smt.rst`, `agentic/*.rst`, code `doc/book/code/Part1.Lemmas.fst`, `Part5.Mapply.fst`: https://github.com/FStarLang/FStar
- PR descriptions: #4378, #4605
- Ahman et al., *Project Everest: Perspectives from Developing Industrial-Grade High-Assurance Software*, ACM TOPLAS 48(2), 2026, read in full for §1–§5: https://project-everest.github.io/assets/everest-perspectives-2025.pdf
- Ebner et al., *PulseCore*, PLDI 2025: https://fstar-lang.org/papers/pulsecore-indirection-2025.pdf (numbers and TCB quotes via reading notes)
- Ramananandro et al., *Secure Parsing and Serializing with Separation Logic Applied to CBOR, CDDL, and COSE*, CCS 2025: https://arxiv.org/abs/2505.17335 (via reading notes)
- Martínez et al., *Meta-F\**, ESOP 2019: https://arxiv.org/abs/1803.06547 (abstract)
- Chakraborty et al., *Towards Neural Synthesis for SMT-Assisted Proof-Oriented Programming*, ICSE 2025: https://arxiv.org/abs/2405.01787 (abstract)
- Ioannidis et al., *Proofs Promptly*, ICFP 2026: https://dl.acm.org/doi/10.1145/3828709 (search summary only)
- Andrici et al., *Misquoted No More*, ICFP 2026: https://arxiv.org/abs/2602.19973 (search summary)
- RiSE blog, *A Verified Generational GC for OCaml* (2026-08-21): https://risemsr.github.io/blog/2026-08-21-gc/
- F* website front page and agent guide: https://fstar-lang.org/, https://fstar-lang.org/agent-guide.txt
- AlgoStar README: https://github.com/FStarLang/AlgoStar
