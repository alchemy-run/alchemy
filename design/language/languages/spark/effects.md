# SPARK (and Ada): effects, errors, concurrency

SPARK has no effect system in the algebraic sense (no effect rows, no handlers, no continuations), but it does track effects, as checked declarations on every subprogram: `Global` lists the state a subprogram reads and writes with a mode for each item, `Depends` lists which inputs each output depends on, `Side_Effects` marks the few functions allowed to change state, `Exceptional_Cases` lists the exceptions a procedure may propagate with a postcondition for each, `Always_Terminates` and `Program_Exit` cover non-termination and abrupt exit, and volatile "external state" models hardware and other programs with four flags (`Async_Readers`, `Async_Writers`, `Effective_Reads`, `Effective_Writes`). Concurrency is Ada tasking restricted to the Ravenscar or Jorvik profile, where data races are excluded by construction plus flow analysis and deadlocks by the priority ceiling protocol. For a language that wants effect rows to double as IAM policies, `Global` with abstract state is the closest industrial precedent: an inferred, checked list of resources and access modes.

Back to [overview](overview.md).

Snippets marked **(real)** come from the SPARK User's Guide (UG), the SPARK Reference Manual (SPARK RM) or the GNATprove test suite (`testsuite/gnatprove/tests/ug__*`, whose `test.out` files are the outputs the UG prints). **(sketch)** marks code written for this page.

---

## Global: data effects as a checked list

A `Global` contract lists every global object a subprogram may touch, each with a mode. **(real, UG "Data Dependencies")**

```ada
procedure Add_To_Total (Incr : in Integer) with
  Global => (In_Out => Total);

function Get (X : T) return Integer with
  Global => null;                       --  touches no global state

function Get_Sum return Integer with
  Global => (Input => (X, Y, Z));
```

| Mode | Meaning | Analogy for an effect row |
| --- | --- | --- |
| `Input` | Read; must be initialised on entry | Read permission |
| `Output` | Written; must be fully initialised on exit; not read before written | Write-only permission |
| `In_Out` | Read and written (also: partially written) | Read-write permission |
| `Proof_In` | Read only in contracts and assertions | A ghost read: no permission needed at run time |

GNATprove checks that the body "only reads global inputs mentioned in its data dependencies, only writes global outputs mentioned ..., and always completely initializes global outputs that are not also inputs". When no `Global` is written, it is *generated* from the body: precisely for SPARK bodies, coarsely for bodies outside SPARK (any write becomes `In_Out`, anything reached through a pointer becomes a pseudo-object `__HEAP`). `--flow-show-gg` prints the generated contract **(real, UG "Printing Generated Globals")**:

```text
Generated contracts for Gen_Ada_Global.Set_Global_Twice
   Global =>
      In_Out =>
         V
   Refined_Global =>
      In_Out =>
         V
```

A wrong declaration is reported at the call site that breaks it **(real, `ug__data_initialization/test.out`)**:

```text
 high: "G3" is not an input in the Global contract of subprogram "Call_Proc" at data_initialization.ads:20
--> data_initialization.adb:23:07
   23 |          Proc (X1, X2, X3);
      |          ^~~~~~~~~~~~~~~~
      + either make "G3" an input in the Global contract or initialize it before use
```

### Abstract state: naming resources a caller cannot see

A package can name its hidden state (`Abstract_State => State`) and refine that name to concrete variables in its body; clients write contracts against the name. **(real, UG "State Abstraction")**

```ada
package Account with Abstract_State => (State, Internal_State) is ...
package body Account with
  Refined_State => (State => Total, Internal_State => (Log, Log_Size)) is ...

procedure Cash_Tickets (Tickets : Ticket_Array) with
  Global  => (Output => Account.State),
  Depends => (Account.State => Tickets);
```

GNATprove checks that refined contracts (`Refined_Global`, `Refined_Depends`, `Refined_Post`) are consistent with the abstract ones: an abstract `Output` must have *all* its constituents written, an abstract `Input` at least one read. This is a two-level permission system: coarse names at the API, precise variables inside.

### Modifies (SPARK 27)

`Modifies` refines `In_Out` to the parts of an object that may change, optionally under a guard evaluated on entry. **(real, UG "Modifies Clauses")**

```ada
procedure Write_G_If_B (B : Boolean) with
  Global   => (In_Out => G),
  Modifies => G when B;

procedure Write_G1_F1_And_G2_F2 (X : in out RR; B1, B2 : Boolean) with
  Modifies => (X.G1.F1 when B1, X.G2.F2 when B2);
```

## Depends: information flow

`Depends` states, for every output, the inputs its final value may depend on. It is checked by flow analysis (a dependence graph over the body, no values). **(real, UG "Flow Dependencies")**

```ada
procedure Add_To_Total (Incr : in Integer) with
  Depends => (Total =>+ Incr);   --  "+": Total depends on itself and on Incr

procedure Init_Total with
  Depends => (Total => null);    --  depends on no input
```

A swap with a wrong contract gets a warning and three check messages **(real, `ug__swap_bad_depends`; output abridged to the first line of each message)**:

```ada
procedure Swap_Bad_Depends (X, Y : in out Integer) with
  SPARK_Mode,
  Depends => (X => Y, Y => X)
is
begin
   X := Y;
   Y := X;
end Swap_Bad_Depends;
```

```text
 warning: unused initial value of "X"
 medium: missing dependency "null => X"
 medium: missing self-dependency "Y => Y"
 medium: incorrect dependency "Y => X"
```

`Depends` is how SPARK expresses non-interference properties (a key's value never flows into a log output): it is a security contract, not just documentation. Certification standards ask for "data coupling and input/output relations", which the UG says "can be achieved automatically with GNATprove provided the specifications are written as contracts".

## Functions are pure; `Side_Effects` marks the exceptions

Functions may not write globals, have `out` parameters, read volatile state with effective reads, raise exceptions or fail to terminate. The rule exists because Ada leaves sub-expression evaluation order unspecified. **(real, explain code E0005)**

```ada
X : Integer;

function F return Integer
  with Side_Effects
is
begin
   X := 1; -- ok
   return 2;
end F;

declare
   Y : Integer := F; -- error
begin
   Y := F; -- ok
   Y := F + 1; -- error
end;
```

SPARK 27 also allows such calls in `return` statements, `if`/`elsif` conditions, `case` selectors and `exit`/`continue` conditions (release notes). `Volatile_Function` is the other escape: a function whose result may differ between calls because it reads volatile state, allowed only in restricted contexts.

## Exceptions

Run-time-check exceptions (`Constraint_Error` from an overflow, an index, a range, a discriminant) are never handled in SPARK: they must be proved impossible. Explicitly raised exceptions may be propagated if listed in `Exceptional_Cases`, each with an exceptional postcondition. **(real, `ug__exceptions/exceptions.adb`)**

```ada
Overflow : exception;
Index    : Positive;

procedure Incr_All (A : in out Nat_Array) with
  Post =>
    (for all I in A'Range => A'Old (I) /= Natural'Last
       and then A (I) = A'Old (I) + 1),
  Exceptional_Cases =>
    (Overflow => Index in A'Old'Range and then A'Old (Index) = Natural'Last);

procedure Incr_All_Cond (A : in out Nat_Array; Success : out Boolean) is
begin
   Incr_All (A);
   Success := True;
exception
   when Overflow =>
      A := (others => 0);
      Success := False;
end Incr_All_Cond;
```

GNATprove proves the exceptional postcondition and that only expected exceptions escape **(real)**:

```text
 info: exceptional case proved
--> exceptions.adb:13:21
 info: only expected exception raised
--> exceptions.adb:38:07
```

Rules worth knowing for a designer:

| Rule | Consequence |
| --- | --- |
| An exception not listed (or listed with `False`) is "unexpected"; the `raise` must be proved unreachable | Exceptions are opt-in per subprogram, like an error row |
| Functions cannot propagate exceptions unless they have `Side_Effects` | Pure functions are total in the logic |
| After an exceptional exit, by-copy `out` parameters are preserved, by-reference ones are as written, unspecified-mode ones are uninitialised | The prover reports `value of "A" is unknown following exceptional exit` |
| Handlers may not have a choice parameter (`when E : others`) | No exception occurrence values |
| `raise` expressions in a precondition count as precondition failure | Lets code choose the exception a caller gets without weakening proof |

The default for procedures with no contract is `Exceptional_Cases => (others => False)`: an un-annotated procedure is assumed not to propagate. `Exit_Cases` (SPARK 26) partitions inputs by how the subprogram exits (`Normal_Return`, `Exception_Raised`, `(Exception_Raised => E)`, `Program_Exit`). **(real, UG note)**

```ada
procedure Might_Return_Abnormally (X : in out Integer) with
  Post => X'Old = 1,
  Exceptional_Cases =>
      (E1 => X'Old in 2 | 3,
       E2 => X'Old = 3),
  Program_Exit => X'Old not in 1 | 2 | 3;
```

## Termination and abrupt exit as effects

Functions must terminate (checked by proof). Procedures are partial-correctness only unless annotated: `Always_Terminates` (optionally with a condition) asks GNATprove to prove termination; `Subprogram_Variant` and `Loop_Variant` supply the measures. `Program_Exit` declares that a subprogram may end the whole program, with a condition that must hold when it does. **(real, `ug__possibly_nonterminating`)**

```ada
procedure Loop_Forever with
  No_Return,
  Always_Terminates => False,
  Exceptional_Cases => (others => False);

procedure Conditionally_Loop (Cond : Boolean) with
  Always_Terminates => not Cond;

procedure Bad_Terminating with
  Always_Terminates;
```

```text
 medium: call might not terminate
--> possibly_nonterminating.adb:25:07
   25 |          Conditionally_Loop (True);
      |          ^~~~~~~~~~~~~~~~~~~~~~~~
      + reason for check: procedure "Bad_Terminating" has an Always_Terminates aspect
```

Taken together, a SPARK procedure's signature can state: what it reads and writes (`Global`), how outputs depend on inputs (`Depends`), what it guarantees on return (`Post`), on each exception (`Exceptional_Cases`), on program exit (`Program_Exit`), and whether it terminates (`Always_Terminates`). That is a full effect signature, expressed as contract aspects rather than as a type.

## Volatile and external state

Hardware registers, sockets and other programs are modelled as volatile variables or external abstract state with four properties. **(real, UG "Properties of Volatile Variables")**

| Property | Meaning | Effect on analysis |
| --- | --- | --- |
| `Async_Writers` | Changed from outside at any time (a sensor) | Two reads may differ (proof) |
| `Async_Readers` | Read from outside at any time (a display) | Every write is observable (flow) |
| `Effective_Reads` | Reading consumes (an input stream) | A read is also a write; the object must be `In_Out` |
| `Effective_Writes` | Writing acts (an actuator) | Every write matters, even if overwritten |

```ada
package Account with
  Abstract_State => (State with External)
is ...
```

A volatile object may not appear inside a larger expression, so reads are sequenced explicitly **(real, `ug__account2/test.out`)**:

```text
 error: volatile object or volatile function call in interfering context is not allowed in SPARK (SPARK RM 7.1.3(9)) [E0004]
--> account2.adb:15:26
   15 |             Num_Accounts := Num_Accounts + 1;
      |                             ^~~~~~~~~~~~
```

For infrastructure code this is the vocabulary for "a call to a cloud API": the outside world as external state whose reads may differ (`Async_Writers`) and whose writes have effects (`Effective_Writes`), named by an abstract state that contracts can mention.

## Concurrency: tasks, protected objects, Ravenscar and Jorvik

Concurrency requires `pragma Profile (Ravenscar)` (or `Jorvik`) and `pragma Partition_Elaboration_Policy (Sequential)`. Ravenscar allows only library-level, non-terminating tasks, protected objects with at most one entry and a Boolean barrier, and absolute delays; Jorvik relaxes entries, queues, barriers and relative delays (UG "Concurrency and Ravenscar Profile").

```ada
pragma Profile (Ravenscar);
pragma Partition_Elaboration_Policy (Sequential);
```

### Data races are excluded by construction

Tasks may share only *synchronized* objects: atomics, protected objects, suspension objects, constants, and variables with `Constant_After_Elaboration`. An unsynchronized global may be used by exactly one task, declared `Part_Of` it. The check is global over all tasks **(real, `ug__bank1/test.out`)**:

```text
 high: possible data race when accessing variable "account1.num_accounts"
--> bank1.ads:5:04
    5 |       Special_Accounts : Account_Management;
      |       ^~~~~~~~~~~~~~~~
      + task "bank1.special_accounts" accesses "account1.num_accounts"
      + task "bank1.all_accounts" accesses "account1.num_accounts"
```

The UG is explicit that this removes *data races*, not *race conditions*: with an atomic counter, "two tasks may read the same value ... There is no data race in this program ... but there is by design a race condition". Protected objects fix the race; protected entries fix check-then-act. **(real, UG)**

```ada
protected type Protected_Natural is
   procedure Incr;                    --  exclusive read-write
   function Get return Natural;       --  concurrent read-only
private
   The_Data : Natural := 0;
end Protected_Natural;
```

### Deadlocks and blocking

On a single core, Ravenscar's priority ceiling protocol prevents deadlock: each protected object has a ceiling priority at least as high as every task that calls it. GNATprove uses flow analysis to find which tasks (transitively) call which protected objects and generates one verification condition per caller/object pair that the caller's priority is not above the ceiling (SPARK RM 9, rule 13). It also checks that no potentially blocking operation (an entry call, `delay until`, suspending) is reached from inside a protected action, and that no two tasks queue on the same entry or suspension object.

### What is absent

There is no async/await, no futures, no fibers, no structured concurrency, no cancellation (Ravenscar forbids `abort` and asynchronous transfer of control), no dynamic task creation, no message passing between tasks except through protected objects. Interrupt handlers are protected procedures; `Annotate => (GNATprove, Handler)` lets an access-to-procedure type hold handlers that touch synchronized globals, and GNATprove then forbids calling them from SPARK code.

## Resources

Ada's own cleanup mechanism, controlled types (`Finalize`), is excluded from SPARK. SPARK's options are: ownership annotations with `"Needs_Reclamation"` (the prover proves a resource is released before it goes out of scope), explicit `Close` with a postcondition, and since SPARK 26 the GNAT `finally` construct ("runs a sequence of statements after another completes, whether normally or abnormally"). SPARK "forbids all transfer of control from escaping finally sections" (SPARK RM 11). See [memory](memory.md#9-resources-that-are-not-memory).

## Comparison with effect systems

| Concern | SPARK | Effect rows + handlers (Koka, Effekt, the target) |
| --- | --- | --- |
| What state is touched | `Global` per object or abstract state, with modes | Row of effect labels |
| Inference | Generated from bodies; checked if written | Inferred; checked against annotations |
| Information flow | `Depends` | Usually absent |
| Who provides the effect | The package body that owns the state (static) | A handler installed at run time |
| Errors | Exceptions + `Exceptional_Cases` | Typed error effect |
| Non-termination | `Always_Terminates`, variants | Often a `div` effect |
| Effect polymorphism | None (generic formal subprograms carry no contracts on globals; access-to-subprogram may not touch globals) | Row polymorphism |
| Continuations | None | One-shot or multi-shot resumptions |

The gap that matters most is the last-but-one row: a SPARK higher-order function cannot be polymorphic in the effects of its argument. Access-to-subprogram values may not have globals at all, except under `Higher_Order_Specialization` (per-call specialisation) or `Handler` (never called from SPARK) ([metaprogramming](metaprogramming.md#higher-order-code)).

## What to take (options)

- **A read/write mode per resource in the effect description** (`Input`/`Output`/`In_Out`/`Proof_In`), generated from code and checked when declared. This is exactly the shape of a least-privilege policy; `Proof_In` maps to "needed only by the verifier, grant nothing".
- **Abstract state with refinement** as a model for resource groups: a public name (`Account.State`) for a set of private resources, with rules for how the coarse permission relates to the fine ones.
- **Information-flow contracts (`Depends`)** as an optional layer over effect rows, for secrets and audit logs.
- **External-state flags** (`Async_Readers` etc.) as a vocabulary for effects on the outside world that the prover must not optimise away.
- **Exit kinds as contracts** (`Exit_Cases`): one place that partitions inputs into normal return, each error, and abort.

## What to leave (options)

- Exceptions as the error channel; typed error effects cover the same ground with less special-casing.
- Ravenscar's static world (fixed tasks, no cancellation) as the concurrency model for cloud code.
- No effect polymorphism for higher-order code.

## Questions it raises

- Should an inferred effect row be shown to users the way `--flow-show-gg` prints generated globals, and should a project be able to demand that public functions declare theirs (SPARK's `--no-global-generation` warning)?
- SPARK separates data effects (flow analysis, no values) from functional contracts (proof). Would the target's IAM inference benefit from the same split: a cheap, value-free pass for "which resources" and the prover only for "which keys/ARNs"?

## Sources

All read 2026-12-20.

- UG source (`AdaCore/spark2014`, `docs/ug/en/source/`): `subprogram_contracts.rst` (full: Pre, Post, Contract_Cases, Global, Depends, abstraction, Exceptional_Cases, Program_Exit, Exit_Cases, Always_Terminates, Subprogram_Variant, Modifies), `package_contracts.rst` (state abstraction, volatile variables, external state), `concurrency.rst` (full), `how_to_write_subprogram_contracts.rst` (generation of dependency contracts, defaults, infeasible contracts), `language_restrictions.rst`.
- UG appendix `additional_annotate_pragmas.rst` ("Annotation for Handlers", "Annotation for Handling Specially Higher Order Functions").
- SPARK RM source (`docs/lrm/source/`): `exceptions.rst`, `tasks-and-synchronization.rst` (rules 12–15 on ceilings and blocking).
- Explain codes `share/spark/explain_codes/E0005.md` (functions with side effects), `E0004.md`.
- Test outputs: `ug__data_initialization`, `ug__swap_bad_depends`, `ug__exceptions`, `ug__possibly_nonterminating`, `ug__bank1`, `ug__account2`, `ug__gen_ada_global`.
- SPARK 26 and 27 release notes (Exit_Cases, Program_Exit, finally, Modifies, side-effect call sites): https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/index.html
