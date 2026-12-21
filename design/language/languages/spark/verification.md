# SPARK (and Ada): verification

GNATprove runs two analyses over SPARK code. **Flow analysis** works on a dependence graph without values: it proves every variable is initialised before it is read, checks `Global` and `Depends` contracts, and rejects aliasing between parameters and globals. **Proof** translates each subprogram to WhyML (the language of the Why3 platform), generates one verification condition (VC) per run-time check and per contract, and sends them to SMT solvers (cvc5 by default, then Z3, Alt-Ergo, COLIBRI) with a time or step budget. The default useful target is proof of **absence of run-time errors** (AoRTE): no overflow, no out-of-range index, no failed range, discriminant, null or predicate check, no failed assertion. Functional contracts, loop invariants, ghost code and lemma procedures take a program further, to key properties or full functional correctness. Contracts are executable Ada, so the same contract can be proved in one unit and tested in the next. There is no small proof kernel and no proof certificate: the trusted base is GNATprove, Why3, the provers and a written list of assumptions, and the deliverable is a per-check report.

Back to [overview](overview.md). The assurance levels (stone to platinum) and their costs are on [levels](levels.md).

Snippets marked **(real)** are copied from the SPARK User's Guide (UG), the SPARK Reference Manual (SPARK RM), or the GNATprove test suite (`testsuite/gnatprove/tests/ug__*/`), whose `test.out` files are the exact outputs the UG prints. **(sketch)** marks code written for this page. Nothing was compiled or run for this page.

---

## 1. Pipeline

| Stage | Component | Trusted? |
| --- | --- | --- |
| Parse, type-check, expand | GNAT front end (shared with the compiler) | Yes: the meaning of the source |
| SPARK legality (`--mode=check_all`) | `gnat2why` marking pass | Yes: what is excluded |
| Flow analysis (`--mode=flow`) | `gnat2why`, `src/flow/` | Yes |
| Translation to WhyML | `gnat2why`, `src/why/` | Yes: the Ada semantics encoded as Why3 theories |
| VC generation and splitting | Why3 (a submodule "with SPARK-specific changes"), driven by `gnatwhy3` | Yes |
| Proving | cvc5, Z3, Alt-Ergo, COLIBRI (shipped); any Why3-supported prover via a config file; Coq 8.11 for manual proof | Yes: any prover's "valid" is accepted |

Paths are from the repository's `AGENTS.md`. Modes select how far the pipeline runs **(real, UG "How to Run GNATprove")**:

```text
check      partial SPARK legality (fast)
check_all  full SPARK legality, including no side effects in functions
flow       check_all + initialisation, Global/Depends
prove      check_all + initialisation part of flow + proof of run-time checks and contracts
all        flow + prove (default)
```

`--level=0..4` picks provers and budgets: level 0 is `--prover=cvc5 --timeout=1`, level 2 `--prover=cvc5,z3,altergo --timeout=5 --counterexamples=on`, level 4 adds `--timeout=60 --memlimit=2000`. "Using `--level` does not provide results that are reproducible" because timeouts depend on the machine; `--steps` (prover reasoning steps) gives reproducible results.

## 2. Flow analysis

Flow analysis needs no contracts to find uninitialised reads, ineffective statements and unused variables, and checks `Global`/`Depends` when written ([effects](effects.md#global-data-effects-as-a-checked-list)). SPARK's parameter modes are stricter than Ada's: `out` means "fully initialised on return", `in` means "fully initialised on entry". **(real, `ug__data_initialization/test.out`, excerpt)**

```text
 high: "P2.Num" is not initialized in "Proc"
--> data_initialization.ads:13:07
   13 |          P2 :    out Data;
      |          ^~
      + reason for check: OUT parameter should be fully initialized on return
      + possible fix: initialize "P2.Num" on all paths, make "P2" an IN OUT parameter or annotate it with aspect Relaxed_Initialization
```

`Relaxed_Initialization` moves initialisation from flow analysis to proof, with an `'Initialized` ghost attribute to state which parts are set; `Potentially_Invalid` (SPARK 26) lets objects hold out-of-type values with validity checks on read. Both cost proof effort and are the documented exceptions to bronze's guarantees ([levels](levels.md)).

Flow analysis also enforces absence of interference (SPARK RM 6.4.2): two mutable parameters may not alias, and a mutable parameter may not alias a global the subprogram uses. **(real, `ug__ownership_transfer_at_call/test.out`)**

```text
 high: formal parameter "Y" and global "X" are aliased (SPARK RM 6.4.2)
--> ownership_transfer_at_call.adb:18:10
   18 |       Proc (X);  --  illegal
      |             ^
```

## 3. Absence of run-time errors

Every Ada run-time check becomes a VC: overflow, range, index, length, division by zero, discriminant, null dereference, predicate, invariant, tag, accessibility (where applicable), and failed assertions. The SPARK RM states that VC generation "is unaffected by the suppression of checks ... or the disabling of assertions": a suppressed check is still proved. Once proved, the checks can be removed from the binary with `-gnatp`, "which results in very efficient code comparable to what can be achieved in C or assembly" (UG, silver level; a vendor claim, see [runtime](runtime.md#performance-evidence)).

A binary search without loop invariants fails two checks **(real, `ug__binary_search_no_loopinv/test.out`)**:

```text
 medium: array index check might fail
--> binary_search.adb:28:16
   28 |             if A (Med) < I then
      |                   ^~~
      + reason for check: value must be a valid index into the array
      + possible fix: loop at line 23 should mention Med in a loop invariant
   23 |          while Left <= Right loop
      |                              ^

 medium: postcondition might fail, cannot prove A (Index) /= I
--> binary_search.ads:21:49
```

Messages carry a severity (`low`, `medium`, `high`), a reason, and often a "possible fix" naming the contract or invariant to add.

## 4. Functional contracts

### Pre, Post, Contract_Cases, `'Old`, `'Result`

**(real, UG "Subprogram Contracts")**

```ada
procedure Add_To_Total (Incr : in Integer) with
  Contract_Cases => (Total + Incr < Threshold  => Total = Total'Old + Incr,
                     Total + Incr >= Threshold => Total = Threshold);

function Total_Above_Threshold (Threshold : in Integer) return Boolean with
  Post => Total_Above_Threshold'Result = (Total > Threshold);
```

`Contract_Cases` must be disjoint and complete; GNATprove proves both. Verification is modular: callers see only the contract, except for local subprograms without contracts, which are analysed in the context of each call ("contextual analysis", i.e. inlining for proof), and expression functions, whose body is their implicit postcondition.

### Specifications are expressions

Contracts are ordinary Ada Boolean expressions: quantified expressions (`for all`, `for some` over ranges and containers), conditional and case expressions, declare expressions, delta aggregates. Functions used in contracts are ordinary (or ghost) functions. **(real, `ug__exceptions`)**

```ada
Post =>
  (for all I in A'Range => A'Old (I) /= Natural'Last
     and then A (I) = A'Old (I) + 1)
```

Because contracts execute, overflow inside a contract is itself a check. `Big_Integers` or the overflow mode `-gnato13` (unbounded intermediates in assertions) avoid it ([type-system](type-system.md#unbounded-integers-for-specifications)).

### Abstraction and refinement

`Refined_Post` gives a body-level postcondition used inside the package, while callers outside see the abstract `Post`; GNATprove checks that the refined one implies the abstract one "without looking at its body". `Hide_Info`/`Unhide_Info` annotations prune what the prover sees.

## 5. Loops

Each loop needs an invariant unless GNATprove unrolls it (for-loops over a range with at most 20 iterations, no invariant, only scalar locals). `Loop_Invariant` is checked on entry and preserved by each iteration; `'Loop_Entry` refers to values at loop entry; `Loop_Variant` proves termination. **(real, `ug__binary_search_final/binary_search.adb`)**

```ada
while Left <= Right loop
   pragma Loop_Variant (Increases => Left, Decreases => Right);
   pragma Loop_Invariant (Left in A'Range and Right in A'Range);
   pragma Loop_Invariant
     (for all Index in A'First .. Left - 1 => A (Index) < I);
   pragma Loop_Invariant
     (for all Index in A'Range =>
        (if Index > Right then I < A (Index)));
   Med := Left + (Right - Left) / 2;
   ...
end loop;
```

With these invariants the test produces no unproved messages. The UG's warning about invariants is the *frame condition*: "it is usually necessary to state explicitly the preservation of unmodified object parts ... it is very common to forget to write them". SPARK 27 adds `'Loop_Index` so `for E of A` loops can have inductive invariants, and `'At (Label)` to name values at a labelled point.

## 6. Termination

Functions must terminate (proved by default, with `Subprogram_Variant` for recursion); procedures need `Always_Terminates`. Structural variants rely on ownership: "due to the Memory Ownership Policy of SPARK, the data-structures cannot contain cycles". **(real, `ug__recursive_subprograms-structural`)**

```ada
function Length (L : List) return Big_Natural is
  (if L = null then Big_Natural'(0) else Length (L.Next) + 1)
with Subprogram_Variant => (Structural => L);
```

```text
 info: implicit aspect Always_Terminates on "Length" has been proved, subprogram will terminate
 info: subprogram variant proved
```

## 7. Ghost code and assertion levels

Ghost entities (functions, variables, types, procedures, packages, generic formals) exist for specification and proof; GNATprove checks that they "cannot have an effect on the behavior of the program". **(real, UG "Ghost Variables", "Models of Control Flow")**

```ada
Last_Incr : Integer := Integer'First with Ghost;

procedure Add_To_Total (Incr : in Integer) with
  Pre => Incr >= Last_Incr;

type Mailbox_Status_Kind is (Empty, Full) with Ghost;
Mailbox_Status : Mailbox_Status_Kind := Empty with Ghost;

procedure Receive (X : out Message) with
  Pre  => Mailbox_Status = Full,
  Post => Mailbox_Status = Empty;
```

The mailbox example is a protocol (a state machine) proved as a ghost model: the same technique gold-level users apply for "transitions between states follow a specified safety automaton".

Since SPARK 26, ghost code and assertions can be attached to **assertion levels**. Two are predefined: `Runtime` (always enabled) and `Static` (never executed, for non-computable specifications). Users declare levels with dependencies; enabling a level enables what it depends on, and GNATprove rejects uses that would stop compiling when a level is disabled. **(real, UG "Assertion Levels")**

```ada
pragma Assertion_Level (Silver);
pragma Assertion_Level (Gold, Depends => Silver);
pragma Assertion_Level (Platinum, Depends => [Gold, Static]);

X : Integer := 12 with Ghost => Static;
pragma Assert (Static => X = 12);
```

GNAT removes ignored ghost code entirely and prefixes surviving names with `___ghost_`, so "one only needs to check that the substring `___ghost_` does not appear" in `nm` output to show no ghost code shipped: a cheap audit for certification.

## 8. Lemmas

A lemma is a ghost procedure with `Global => null`, a precondition and a postcondition; calling it adds its postcondition at the call site. The SPARK lemma library covers non-linear arithmetic that provers struggle with. **(real, UG "Manual Proof Using SPARK Lemma Library")**

```ada
procedure Lemma_Div_Is_Monotonic
  (Val1  : Int;
   Val2  : Int;
   Denom : Pos)
with
  Global => null,
  Pre  => Val1 <= Val2,
  Post => Val1 / Denom <= Val2 / Denom;

R1 := X1 / Y;
R2 := X2 / Y;
Lemma_Div_Is_Monotonic (X1, X2, Y);
pragma Assert (R1 <= R2);
```

A lemma body can be a ghost loop that performs induction **(real, UG "Performing Induction")**:

```ada
procedure Prove_Sorted (A : Nat_Array) with Ghost is
begin
  for K in 0 .. A'Length loop
    pragma Loop_Invariant
      (for all I in A'Range => (for all J in A'Range =>
          (if I > J and then I - J <= K then A (I) > A (J))));
  end loop;
end Prove_Sorted;
```

`Annotate => (GNATprove, Automatic_Instantiation)` turns a lemma into an axiom available whenever its associated function is in the proof context. Existential goals are discharged by writing a ghost function that returns the witness. When automation fails, a VC can be proved in Coq (only Coq 8.11 is supported), or the lemma can be left with a `pragma Assume` body, which is then a recorded assumption.

This is "auto-active" verification (Chapman, Dross, Matthews, Moy, CACM 2024): the user never writes a proof term; they add assertions, ghost code and lemma calls until the SMT solvers succeed.

## 9. Ownership lets the prover ignore the heap

The pointer support (SPARK Pro 20.1, described by Dross and Kanig at CAV 2020) uses Rust-style ownership so that the verification model "avoid[s] modeling the heap completely": an access value is modelled as "either null, or ... a value", addresses are not modelled, and "the predefined equality on access types [is] rejected unless one of the operands is known to be `null`" (UG). Allocation needs no "fresh address" effect, so functions can allocate. Deep copies can be used in contracts. **(real, UG "Pointer Value and Predefined Equality")**

```ada
function Deep_Copy (X : Int_Acc) return Int_Acc is
   (new Integer'(X.all));

procedure Swap (X, Y : in out Int_Acc) with
  Post => X.all = Deep_Copy (Y)'Old.all;
```

Borrows create a *borrow relation* between borrower and borrowed object, which the tool tracks; when it loses precision (inside a traversal function or a loop), the user states it with a ghost identity function annotated `At_End_Borrow`, which GNATprove reads as a **prophecy variable** (the value the expression will have when the borrow ends, without look-ahead). **(real, UG "Annotation for Referring to a Value at the End of a Local Borrow")**

```ada
function At_End_Borrow (E : access constant List_Acc) return access constant List_Acc is
  (E)
with Ghost,
  Annotate => (GNATprove, At_End_Borrow);

declare
   Y : access List := X;
begin
   Y := Y.Next.Next; -- reborrow
   pragma Assert (At_End_Borrow (X).Val = 1);           --  proved: frozen part
   pragma Assert (At_End_Borrow (X).Next.Next.Val = 3); --  incorrect
```

The CAV 2020 paper called these annotations *pledges*, a name it takes from Prusti. Its comparison: "Both tools [SPARK and Prusti] provide similar guarantees and require similar annotations"; RustHorn presents "a new calculus specifically tailored to Rust references", whereas SPARK keeps a standard weakest-precondition calculus; Frama-C WP and VerCors model the heap, while SPARK does not. The stated limits: no cycles, no DAGs, no conditional choice of what to borrow, no iterative traversals that need a stack. The SPARKlib pointer library (SPARK 27 line) lifts the aliasing limit with an explicit memory model where the user wants one ([memory](memory.md#8-cyclic-and-shared-data)).

## 10. Counterexamples

When a check fails, cvc5 is asked for a model; GNATprove then *checks* the candidate by executing the subprogram on it (and, if cvc5's is dropped, by fuzzing input values from type bounds) before showing it, and may promote a `medium` message to `high` once the counterexample is confirmed. **(real, `ug__counterex`)**

```ada
procedure Counterex (Cond : Boolean; In1, In2 : Integer; R : out Integer) with
  SPARK_Mode,
  Pre => In1 <= 25 and In2 <= 25
is
begin
   R := 0;
   if Cond then
      R := R + In1;
      if In1 < In2 then
         R := R + In2;
         pragma Assert (R < 42);
      end if;
   end if;
end Counterex;
```

```text
 high: overflow check might fail, cannot prove lower bound for R + In2
--> counterex.adb:10:17
   10 |             R := R + In2;
      |                  ~~^~~~~
      + e.g. when In2 = Integer'First+1
      and R = Integer'First
      + reason for check: result of addition must fit in a 32-bits machine integer

 high: assertion might fail
--> counterex.adb:11:25
   11 |             pragma Assert (R < 42);
      |                            ^~~~~~
      + e.g. when R = 42
```

GNAT Studio can turn a counterexample into an executable test, or hand candidate generation to GNATtest/GNATfuzz. Counterexamples are not guaranteed feasible (missing contracts, resource limits, `per_check` mixing paths); the UG lists the four cases.

## 11. Executable contracts and hybrid verification

The SPARK RM makes executability a strategic requirement: "SPARK shall have executable semantics for assertion expressions. Such expressions may be executed, proven or both." `-gnata` or `pragma Assertion_Policy` enables run-time checking; a common production setting keeps only preconditions.

```ada
pragma Assertion_Policy (Pre => Check);
```

**(real, UG "Preconditions")**

Mixing proof and test happens at the subprogram boundary (SPARK RM "Combining Formal Verification and Testing"):

| Call direction | What proof gives | What testing must supply |
| --- | --- | --- |
| Tested `T` calls proved `P` | `P` is correct given its precondition | Execute `P`'s precondition during `T`'s tests |
| Proved `P` calls tested `T` | `T`'s precondition holds at the call | Execute `T`'s postcondition during tests; "a necessary but not necessarily sufficient condition" since frame effects are not checked dynamically |

The RM's stated goal for the mix is modest: "to reach a level of confidence at least as good as the level reached by testing alone". DO-178C with its DO-333 supplement accepts *unit proof* in place of unit testing; the UG says SPARK use "has been qualified in an EN 50128 context" and that DO-178 qualification plans exist.

Non-executable specifications (logical equality, unbounded quantification, models of the file system) go under the `Static` assertion level or in ghost functions marked `Import`, so they can never be enabled at run time.

## 12. Justifying what is not proved

Two mechanisms, both reviewable. **(real, UG "Justifying Check Messages")**

```ada
return (X + Y) / (X - Y);
pragma Annotate (GNATprove, False_Positive,
                 "divide by zero", "reviewed by John Smith");
```

`Annotate` silences one message matching a pattern, with a category (`False_Positive` or `Intentional`) and a free-text reason that appears in the report. `pragma Assume (Cond, "reason")` adds a fact the prover may use anywhere after it, so the UG recommends `Annotate` for single checks and `Assume` only to concentrate an external assumption in one place:

```ada
External_Find (A, E, X);
pragma Assume (X = 0 or (X in A'Range and A (X) = E),
               "because of the documentation of External_Find");
```

An `Annotate` that justifies nothing produces a warning, and with `--warnings=error` fails the run, so stale justifications cannot accumulate silently.

## 13. The proof report as an auditable artifact

`gnatprove.out` starts with a summary table per check category and per technique **(real, UG "The Analysis Results Summary File")**:

```text
SPARK Analysis results        Total          Flow   Interval                         Provers   Justified   Unproved
Data Dependencies               281           281          .                               .           .          .
Flow Dependencies               228           228          .                               .           .          .
Initialization                  693           692          .                               .           1          .
Non-Aliasing                      .             .          .                               .           .          .
Run-time Checks                 474             .          .      458 (CVC5 95%, Trivial 5%)          16          .
Assertions                       45             .          .      45 (CVC5 82%, Trivial 18%)           .          .
Functional Contracts            304             .          .     302 (CVC5 82%, Trivial 18%)           2          .
LSP Verification                  .             .          .                               .           .          .
Termination                       .             .          .                               .           .          .
Concurrency                       .             .          .                               .           .          .
Total                          2025    1201 (59%)          .                       805 (40%)     19 (1%)          .
```

| Report element | What it records |
| --- | --- |
| Category rows | Which property class each check belongs to (maps onto the levels) |
| `Flow` / `Interval` / `Provers` / `Justified` / `Unproved` columns | Which technique closed each check; prover attribution as percentages |
| `max steps used for successful proof: N` | A step bound that reproduces the run independent of machine speed |
| `--output-header` | Date, tool version, host, full command line, project switches |
| `--report=provers` (SPARK 27) | Per check: which prover, and whether the result came from a local or memcached cache |
| Per-unit and per-subprogram statistics | Which units were flow-analysed, proved, or incomplete |
| `gnatprove.sarif` (SPARK 26) | The same results in SARIF for CI and IDEs |
| Unproved messages (SPARK 27) | Whether the prover hit a time, step or memory limit, or "gave up before completing the proof" |
| Session files (`why3session.xml`) / proof manifests (`.toml`, SPARK 27) | What it takes to replay each proof (`--replay`, `--proof-manifest-dir`) |

Compared with the verdict devices collected in [perspectives/verification.md](../../perspectives/verification.md#35-recording-trust-axioms-verdicts-soundness-logs): SPARK's report is per *check* and per *technique*, not per *property* with a strength grade. Ship's four grades (`Proved`/`Checked`/`Sampled`/`Unknown`) say how strongly one invariant is established; SPARK's columns say which engine established each low-level check. Rattle's soundness log records every wrong "yes" found; SPARK publishes no such log (bugs go through AdaCore's tracker; the public repository shows regression tests named by ticket). Lean's `#print axioms` lists trust per theorem; SPARK lists justifications per check and states its global assumptions in prose.

## 14. The trusted base and the assumptions list

There is no proof object and no independent checker: a VC is accepted when any configured prover says "valid". The UG instead publishes a "Complete List of Assumptions", each with a tag, that a project must discharge by other means. **(real, UG "Managing Assumptions", tags and one-line summaries)**

| Tag | What the proof assumes |
| --- | --- |
| `[SPARK_JUSTIFICATION]` | Every `Annotate` and `Assume` has been reviewed |
| `[SPARK_EXTERNAL]`, `[SPARK_ALIASING_ADDRESS]`, `[SPARK_EXTERNAL_VALID]` | Hardware and address-mapped objects are modelled correctly and hold valid values |
| `[SPARK_STORAGE_ERROR]` | Stack and heap are large enough ("GNATprove does not issue messages about possible memory exhaustion") |
| `[SPARK_TARGET_AND_RUNTIME]`, `[SPARK_COMPILATION_SWITCHES]` | Analysis and compilation use the same target, runtime and switches |
| `[SPARK_FLOATING_POINT]`, `[SPARK_ELEMENTARY_FUNCTIONS]` | IEEE-754 semantics; deterministic `sin`/`exp`; no `-ffast-math` ("GNATprove does not check this requirement: all checks can be proved even though the executable behaves differently") |
| `[SPARK_STRICT_ALIASING]` | No reliance on aliases the optimiser assumes cannot exist |
| `[SPARK_UNCHECKED_CONVERSION]` | Integer-to-pointer conversions return valid, unaliased pointers |
| `[ADA_SUBPROGRAMS]`, `[ADA_CALLS]` | Non-SPARK code honours the contracts (globals, termination, aliasing, initialisation, exceptions) used to analyse it |
| `[ADA_TASKING]`, `[ADA_RECURSIVE_TYPES]`, `[ADA_ELABORATION]`, ... | Non-SPARK tasks, structures and elaboration respect SPARK's rules |
| `[PARTIAL_GLOBAL]`, `[PARTIAL_TERMINATION]`, `[PARTIAL_ACYCLIC_ANALYSIS]` | When a program is analysed in pieces, cross-unit contracts are present and mutually dependent units are analysed together |
| `[GNAT_PEDANTIC]`, `[GNAT_PORTABILITY]` | When compiling with another Ada compiler |

The list is the most complete published statement of a deductive verifier's trust base that this research found. Its limit is that it is prose: nothing ties a project's verdict to the subset of assumptions it actually relies on, except warnings such as "imprecisely supported address specification" and "assumed Global null" that are "guaranteed to be issued in cases where review is required".

Other entries in the trusted base, not in the list: GNATprove itself (front end, flow analysis, `gnat2why` translation), Why3, and the provers. Multiple provers reduce dependence on one solver's bugs but do not cross-check one another: the first "valid" wins. Infeasible contracts on functions that GNATprove does not verify can inject false axioms; "function sandboxing" guards limit the damage and are on by default.

## 15. Comparison with other contract verifiers

| | SPARK | Dafny ([dafny](../dafny/overview.md)) | Prusti / Creusot / Verus (Rust) ([rust](../rust/overview.md)) | Lean `vcgen` ([lean4](../lean4/verification.md)) |
| --- | --- | --- | --- | --- |
| Spec language | Executable Ada expressions + ghost code | Ghost/compiled split; `function`/`lemma` | Rust expressions with prophecies (`^x`) or ghost code | Lean propositions |
| Aliasing story | Ownership (move/borrow/observe) checked by the tool; heap not modelled | Dynamic frames (`reads`/`modifies`) | Rust's borrow checker; prophecies or permission ghost state | Monadic state; no aliasing |
| Backend | Why3 → cvc5/Z3/Alt-Ergo/COLIBRI | Boogie → Z3 | Viper (Prusti), Why3 (Creusot), Z3 (Verus) | Kernel-checked terms |
| Trust | Tools + provers + assumptions list | Tools + Z3 | Tools + solver | Kernel |
| Industrial record | Decades (avionics, rail, security firmware) | Growing (AWS authorization) | Research to early industrial | Mathematics, some systems |
| Run-time execution of specs | Yes (same text) | No (ghost erased) | No | No |

(Comparison columns for Dafny and Rust are summaries from general knowledge, not re-read for this page; see the linked folders for sourced details.)

## What to take (options)

| Option | Cost |
| --- | --- |
| **AoRTE as a named, default verification target** ("no crash, no overflow, no out-of-range") that most code reaches with types and simple preconditions | Requires precise types and loop invariants; nonlinear arithmetic and floats remain hard for SMT |
| **Executable contracts with a per-boundary rule for mixing proof and test**: a proved caller requires the callee's postcondition to have been executed in tests | Executability restricts specs; non-executable parts need a `Static`-like level |
| **Assertion levels with dependencies** (`Gold depends on Silver`, `Static` never runs) for ghost code and contracts | Another configuration axis users must learn |
| **A per-check report with technique and prover attribution, step bounds for replay, cache provenance, and an explicit "why the prover stopped" field** | Report size grows with check count; needs stable check identities |
| **A published, tagged list of assumptions** that verdicts are conditional on | Valuable only if verdicts reference the tags they depend on, which SPARK does not do |
| **Prophecy-style "value at end of borrow" annotations** as the user-facing way to specify in-place mutation through borrows | Only needed if the language has borrows |
| **Counterexamples that are validated by execution before being shown** | Requires an interpreter for the checked code |

## What to leave (options)

- **Trusting the first SMT "valid" with no certificate.** The target asks for kernel checking or recorded trust per SMT call ([§9.2](../../design.md#92-trust), [open question 4](../../design.md#open-question-4-smt-trust)); SPARK records which prover answered but cannot replay the reasoning.
- **Proving generics per instance**, and higher-order code only under specialisation.
- **Manual proof through an old interactive prover** (Coq 8.11): effectively abandoned; lemmas in SPARK itself are the working path.

## Questions it raises

1. SPARK's AoRTE is a fixed, language-defined property set. What is the equivalent for a pure functional language: totality plus no failed refinement checks? Should it have a name and a dedicated report line?
2. Should the target's verdict for a law carry the list of assumption tags it depends on (floats, external effects honouring contracts, a solver), turning SPARK's prose list into data?
3. SPARK's counterexample checker executes code to confirm a model. The target's `Checked`/`Sampled` engines could serve the same purpose for SMT failures: is a solver model "confirmed by the interpreter" its own grade?

## Sources

All read 2026-12-20.

- UG source (`AdaCore/spark2014`, `docs/ug/en/`): `source/subprogram_contracts.rst` (full), `source/specification_features.rst` (Ghost Code, Assertion Levels, Removal of Ghost Code), `source/manual_proof.rst` (lemma library, user lemmas, ghost code, induction; Coq section headings), `source/how_to_run_gnatprove.rst` (modes, levels, provers, `--proof` strategies), `source/how_to_view_gnatprove_output.rst` (summary table, SARIF, message categories, counterexamples), `source/how_to_use_gnatprove_in_a_team.rst` (justification, session files, manifests, cache, complete list of assumptions), `source/how_to_write_subprogram_contracts.rst` (defaults, generation, infeasible contracts), `source/how_to_write_loop_invariants.rst` (unrolling, frame conditions), `source/access.rst` (pointer value and equality), `source/stone_level.rst` … `gold_level.rst`, `appendix/additional_annotate_pragmas.rst` (At_End_Borrow, Automatic_Instantiation, Higher_Order_Specialization, Handler, Ownership), `appendix/alternative_provers.rst`.
- SPARK RM source (`docs/lrm/source/`): `introduction.rst` (formal analysis, executable contracts, strategic requirements, combining verification and testing).
- Repository `AGENTS.md` (component layout: `gnat2why`, `src/flow`, `src/why`, `why3` submodule).
- Test outputs: `ug__data_initialization`, `ug__ownership_transfer_at_call`, `ug__binary_search_no_loopinv`, `ug__binary_search_final`, `ug__recursive_subprograms-structural`, `ug__counterex`, `ug__exceptions`.
- SPARK 26 and 27 release notes (assertion levels, SARIF, success message, `--report=provers` cache provenance, "why provers stopped", staggered provers, manifests, `'At`, `'Loop_Index`): https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/index.html
- Dross & Kanig, "Recursive Data Structures in SPARK", CAV 2020, LNCS 12225: https://pmc.ncbi.nlm.nih.gov/articles/PMC7363197/ (borrow relation, pledges, limitations, related work).
- Jaloyan, Moy, Paskevich, "Borrowing Safe Pointers from Rust in SPARK", arXiv 1805.05576 (2018): https://arxiv.org/abs/1805.05576 (µSPARK formalisation; abstract and listing only).
- Maalej, Taft, Moy, "Safe Dynamic Memory Management in Ada and SPARK", Ada-Europe 2018, LNCS 10873: https://link.springer.com/chapter/10.1007/978-3-319-92432-8_3 (bibliographic record and summary only).
- Chapman, Dross, Matthews, Moy, "Co-Developing Programs and Their Proof of Correctness", CACM 67(3), 2024: https://dl.acm.org/doi/10.1145/3624728 (record and AdaCore blog summary only; the full text returned HTTP 403).
- Dross & Moy, "Auto-Active Proof of Red-Black Trees in SPARK", NFM 2017, LNCS 10227 (via citing works; not read).
- Creuse, Garion, Hugues, Huguet, "SPARK by Example", Ada Letters 38(2): https://dl.acm.org/doi/abs/10.1145/3375408.3375415 (abstract only).
