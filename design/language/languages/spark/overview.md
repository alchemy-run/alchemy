# SPARK (and Ada)

> SPARK is a subset of Ada with contracts that one tool, GNATprove, checks before the program runs: data flow, absence of run-time errors, and as much functional correctness as you choose to write down. It is built around one idea: a specification is an ordinary Ada expression that can be proved statically *or* executed as a run-time check.

AdaCore (co-developed with Capgemini Engineering and Inria) · SPARK from 1987, SPARK 2014 released 2014; current SPARK Pro 26, SPARK 27 in development, community `gnatprove` 16.2.0 on Alire · compiles with GNAT (GCC) or GNAT-LLVM to native and bare-metal targets, on Ada 2022 (ISO/IEC 8652:2023) · actively developed, decades of industrial use in avionics, rail, defence and security firmware.

Snippets are labelled **(real)** when copied or lightly abridged from the SPARK User's Guide (UG) or the GNATprove test suite in `AdaCore/spark2014` (whose `test.out` files are the exact tool output the UG prints), and **(sketch)** when written for this page and not compiled. The full research assessment is on [assessment](assessment.md).

## The pitch in one program

A binary search, specified and proved free of run-time errors and correct against its postcondition. **(real, UG `ug__binary_search_final`, abridged: the body's intermediate `pragma Assert`s are cut)**

```ada
package Binary_Search with SPARK_Mode is              --  this unit is in the SPARK subset
   type Opt_Index is new Natural;                      --  a new integer type, distinct from Natural
   subtype Index is Opt_Index range 1 .. Opt_Index'Last - 1;   --  a range: a refinement
   No_Index : constant Opt_Index := 0;
   type Ar is array (Index range <>) of Integer;       --  bounds are part of every array value

   function Sorted (A : Ar) return Boolean is          --  a specification is just a Boolean function
     (for all I1 in A'Range =>
        (for all I2 in I1 .. A'Last => A (I1) <= A (I2)));

   function Search (A : Ar; I : Integer) return Opt_Index with
     Pre  => Sorted (A),                               --  callers must prove this
     Post => (if Search'Result in A'Range then A (Search'Result) = I
              else (for all K in A'Range => A (K) /= I));
end Binary_Search;

--  in the body:
while Left <= Right loop
   pragma Loop_Variant (Increases => Left, Decreases => Right);   --  proves the loop ends
   pragma Loop_Invariant (Left in A'Range and Right in A'Range);
   pragma Loop_Invariant (for all Index in A'First .. Left - 1 => A (Index) < I);
   pragma Loop_Invariant
     (for all Index in A'Range => (if Index > Right then I < A (Index)));
   Med := Left + (Right - Left) / 2;                   --  no overflow: proved, not hoped
   if A (Med) < I then Left := Med + 1;
   elsif A (Med) > I then Right := Med - 1;
   else return Med;
   end if;
end loop;
```

Without the invariants GNATprove says exactly what it cannot show and what to add **(real, `ug__binary_search_no_loopinv/test.out`)**:

```text
 medium: array index check might fail
--> binary_search.adb:28:16
   28 |             if A (Med) < I then
      |                   ^~~
      + reason for check: value must be a valid index into the array
      + possible fix: loop at line 23 should mention Med in a loop invariant
```

With them the run reports no unproved checks. GNATprove has proved every index in range, every arithmetic operation free of overflow (the classic `(Left + Right) / 2` bug is a failed check here), the loop terminating, and the postcondition holding for every sorted input. Compiled with `-gnata`, the same `Pre` and `Post` run as checks in tests; compiled with `-gnatp` after proof, no checks remain in the binary.

## What makes it different

### Contracts are Ada expressions, so they both prove and run

`Pre`, `Post`, `Contract_Cases`, `'Old` (value on entry) and `'Result` are attached to declarations as *aspects* (`with Name => Value`). GNATprove proves them; an Ada compiler can execute them. **(real, UG "Subprogram Contracts")**

```ada
procedure Add_To_Total (Incr : in Integer) with
  Pre            => Incr >= 0 and then Total in 0 .. Integer'Last - Incr,
  Contract_Cases => (Total + Incr < Threshold  => Total = Total'Old + Incr,
                     Total + Incr >= Threshold => Total = Threshold);

function Total_Above_Threshold (Threshold : in Integer) return Boolean with
  Post => Total_Above_Threshold'Result = (Total > Threshold);
```

The tool proved the cases disjoint and complete, and each one from the body. A proved unit can call a tested unit: the boundary rule is that the tested callee's postcondition must have been executed in tests ([verification](verification.md#11-executable-contracts-and-hybrid-verification)).

### Types carry ranges, and every range is a proof obligation

Numeric types are declared by range, modulus or precision, never mix implicitly, and every assignment, conversion and arithmetic operation becomes a check. **(real, UG "Type Contracts", except the last two lines, which are a sketch)**

```ada
type Nat is range 0 .. Integer'Last;                 --  a new integer type
subtype Percent is Integer range 0 .. 100;            --  same type, narrower values
subtype Count is Integer with Static_Predicate => Count /= 10 and Count /= 100;
type Prime is new Positive with
  Dynamic_Predicate => (for all Divisor in 2 .. Prime / 2 => Prime mod Divisor /= 0);

type Meters is new Float;  type Seconds is new Float;
V : Meters := D / T;       --  rejected by the compiler: no "/" between Meters and Seconds
```

Ada raises `Constraint_Error` when a range or predicate fails; SPARK turns each one into a verification condition (VC: a formula sent to an SMT solver), so silver-level code has none left to fail ([type-system](type-system.md#6-dependent-and-refinement-types-what-exists-instead)).

### Data flow is a checked effect declaration

`Global` lists every global a subprogram touches, with a mode; `Depends` says which inputs each output may depend on. GNATprove generates them from bodies when absent and checks them when present. **(real, `ug__swap_bad_depends`; output abridged to the first line of each message)**

```ada
procedure Swap_Bad_Depends (X, Y : in out Integer) with
  SPARK_Mode,
  Depends => (X => Y, Y => X)
is
begin
   X := Y;
   Y := X;     --  the bug: Y gets its own value back
end Swap_Bad_Depends;
```

```text
 warning: unused initial value of "X"
 medium: missing dependency "null => X"
 medium: missing self-dependency "Y => Y"
 medium: incorrect dependency "Y => X"
```

Flow analysis needs no values and no solver; it found the swap bug from the dependency contract alone ([effects](effects.md#depends-information-flow)).

### Functions are mathematical; side effects are marked

A plain function may not write globals, have `out` parameters, raise, or loop forever, because Ada leaves evaluation order unspecified and contracts treat functions as math. The few that need effects say so. **(real, explain code E0005)**

```ada
function F return Integer
  with Side_Effects
is
begin
   X := 1; -- ok
   return 2;
end F;

Y := F;       -- ok: a call with side effects only at the top of an assignment
Y := F + 1;   -- error
```

Stone level (valid SPARK) is exactly this kind of rule; GNATprove rejects the program before any proof starts.

### Pointers follow Rust-style ownership, so the prover never models a heap

Assigning into a named access type *moves* the pointer; a local of anonymous `access T` *borrows* it; `access constant T` *observes* it. Leaks are proof obligations. **(real, UG `ug__access1`)**

```ada
X : Int_Ptr := new Integer'(10);
Y : Int_Ptr;                --  Y is null by default
...
Y := X;                     --  ownership of X is transferred to Y
pragma Assert (X.all = 11); --  but X cannot, or we would have an alias
```

```text
 error: dereference from "X" is not readable
      + object was moved at line 6 [E0010]
```

Because nothing aliases, a pointer is modelled as "null or a value", so proofs about linked lists look like proofs about records ([memory](memory.md#5-aliasing-sharing-and-mutation)). The cost: no cycles or DAGs with plain pointers.

### Ghost code and lemmas instead of proof terms

Specification-only variables, functions and procedures are marked `Ghost`; the compiler can strip them and the tool checks they cannot affect the program. A lemma is a ghost procedure whose postcondition you "call" into the proof context. **(real, UG "Models of Control Flow" and "Manual Proof Using SPARK Lemma Library")**

```ada
type Mailbox_Status_Kind is (Empty, Full) with Ghost;
Mailbox_Status : Mailbox_Status_Kind := Empty with Ghost;

procedure Receive (X : out Message) with
  Pre  => Mailbox_Status = Full,
  Post => Mailbox_Status = Empty;          --  a protocol proved as a ghost state machine

R1 := X1 / Y;
R2 := X2 / Y;
Lemma_Div_Is_Monotonic (X1, X2, Y);        --  adds Post: X1 / Y <= X2 / Y
pragma Assert (R1 <= R2);
```

This is "auto-active" proof: you never write a proof term, you add assertions and lemma calls until the solvers succeed ([verification](verification.md#8-lemmas)).

### Failed proofs come with checked counterexamples

When a check fails, cvc5's model is replayed by executing the code before it is shown. **(real, `ug__counterex/test.out`)**

```text
 high: overflow check might fail, cannot prove lower bound for R + In2
--> counterex.adb:10:17
   10 |             R := R + In2;
      |                  ~~^~~~~
      + e.g. when In2 = Integer'First+1
      and R = Integer'First
      + reason for check: result of addition must fit in a 32-bits machine integer
```

A confirmed counterexample promotes the message from `medium` to `high` ([verification](verification.md#10-counterexamples)).

### Concurrency without data races, by construction

Tasking is restricted to the Ravenscar or Jorvik profiles (static tasks, protected objects). Tasks may share only synchronized objects, and the check is global over all tasks. **(real, `ug__bank1/test.out`)**

```text
 high: possible data race when accessing variable "account1.num_accounts"
--> bank1.ads:5:04
      + task "bank1.special_accounts" accesses "account1.num_accounts"
      + task "bank1.all_accounts" accesses "account1.num_accounts"
```

Priority ceilings are also proved, which rules out deadlock on one core ([effects](effects.md#concurrency-tasks-protected-objects-ravenscar-and-jorvik)).

### An adoption ladder, not a yes/no

Each level is a strict superset of the one before, and teams pick a target per unit. **(real, adoption guidance "Choosing an Assurance Target", and modes from UG level pages)**

```text
1. SPARK stone    - valid SPARK                               gnatprove --mode=check_all
2. SPARK bronze   - initialization and correct data flow      gnatprove --mode=flow
3. SPARK silver   - absence of run-time errors (AoRTE)        gnatprove --mode=all
4. SPARK gold     - proof of key integrity properties         gnatprove --mode=all
5. SPARK platinum - full functional proof of requirements     gnatprove --mode=all
```

`SPARK_Mode => Off` excludes a body from analysis, so Ada, SPARK and C coexist in one program ([levels](levels.md)).

## Ada underneath

Everything SPARK keeps is Ada: packages with separate specs and bodies, private types, discriminated records, generics, tasks and protected objects, exceptions, representation clauses down to the bit. Full Ada adds what SPARK excludes: unrestricted pointers, controlled types (RAII), storage pools, streams, full tasking with `select` and `abort`. **(sketch)**

```ada
package Stacks is                                   --  spec: the public contract (stacks.ads)
   type Stack (Capacity : Positive) is private;     --  discriminant sizes the object
   procedure Push (S : in out Stack; X : Integer);
   Overflow : exception;
private
   type Int_Array is array (Positive range <>) of Integer;
   type Stack (Capacity : Positive) is record
      Data : Int_Array (1 .. Capacity);             --  array sized by the discriminant, no heap
      Top  : Natural := 0;
   end record;
end Stacks;

protected type Counter is                           --  a monitor: mutual exclusion by the compiler
   procedure Incr;
   entry Wait_Until_Positive (V : out Natural);     --  blocks until the barrier is True
private
   N : Natural := 0;
end Counter;
```

Ada's design goals (readability over writability, no implicit conversions, stack allocation of run-time-sized arrays) are why SPARK can sit on it: most of SPARK's restrictions remove features, and its additions are aspects an Ada compiler either executes or ignores. The full syntax is on [syntax](syntax.md).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| No overflow, out-of-range index, null dereference or failed assertion, proved | Every Ada run-time check becomes a VC; ranges on types are free assumptions | Precise types, preconditions, loop invariants; nonlinear and float arithmetic often need lemmas |
| Contracts that serve tests and proof alike | Contracts are executable Ada expressions | Specs must be computable, or moved to a `Static` ghost level |
| A checked list of what each subprogram reads and writes | `Global`/`Depends` + flow analysis, generated when absent | Coarse when generated from non-SPARK code |
| Leak-free, alias-free pointer code with no GC | Ownership (move/borrow/observe) checked by the tool | No cycles, no DAGs, no doubly-linked lists without library escape hatches |
| A choice of how far to go, per unit | The stone-to-platinum ladder and `SPARK_Mode` | Gold and platinum need a SPARK expert; specs can outgrow the code |
| An auditable result | A per-check report, justifications with reasons, a published assumptions list | No proof certificate: you trust GNATprove, Why3 and the solvers |
| C-like speed after proof | `-gnatp` drops checks that were proved | Stack and secondary-stack exhaustion are not analysed |

## Where it falls short

- No dependent types, no type-level computation; refinements are predicates only ([type-system](type-system.md#6-dependent-and-refinement-types-what-exists-instead)).
- Generics are proved per instance, not once for all type arguments ([type-system](type-system.md#generics)).
- No closures; a function pointer may not touch global state except under special annotations ([metaprogramming](metaprogramming.md#higher-order-code)).
- No effect polymorphism, no async, no dynamic tasks; concurrency is Ravenscar/Jorvik only ([effects](effects.md#what-is-absent)).
- Almost no metaprogramming: no macros, no reflection, no deriving ([metaprogramming](metaprogramming.md#scorecard)).
- The trusted base is the whole tool chain plus a prose list of assumptions, with no independent proof checker ([verification](verification.md#14-the-trusted-base-and-the-assumptions-list)).
- Platinum-style specs on algorithmic code run 6 to 14 lines of spec per line of code in one study ([levels](levels.md#published-costs)).
- The community build tracks an intermediate commit, not a numbered release ([tooling](tooling.md#1-build-and-packages)).

## Try reading this

A small account package: abstract state refined in the body, flow contracts, functional postconditions, and an exceptional contract. **(sketch, built from forms in the UG's `Account` and `ug__exceptions` examples; not compiled or proved, and as written it would not reach silver: the relation `Running = sum of Balances` needs a ghost model and invariant, omitted here)**

```ada
package Accounts with
  SPARK_Mode,
  Abstract_State    => Ledger,                       --  a name for hidden state
  Initializes       => Ledger,
  Initial_Condition => Total = 0
is
   Max_Accounts : constant := 100;
   subtype Account_Id is Positive range 1 .. Max_Accounts;
   type Cents is range 0 .. 10**12;                  --  money as an exact integer type

   Insufficient_Funds : exception;

   function Total return Cents with Global => Ledger;
   function Balance (Id : Account_Id) return Cents with Global => Ledger;

   procedure Deposit (Id : Account_Id; Amount : Cents) with
     Global  => (In_Out => Ledger),
     Depends => (Ledger =>+ (Id, Amount)),
     Pre     => Amount <= Cents'Last - Total,
     Post    => Balance (Id) = Balance (Id)'Old + Amount
                and Total = Total'Old + Amount;

   procedure Withdraw (Id : Account_Id; Amount : Cents) with
     Global            => (In_Out => Ledger),
     Post              => Balance (Id) = Balance (Id)'Old - Amount,
     Exceptional_Cases => (Insufficient_Funds => Balance (Id)'Old < Amount);
end Accounts;

package body Accounts with
  SPARK_Mode,
  Refined_State => (Ledger => (Balances, Running))   --  the abstract name, refined
is
   type Balance_Array is array (Account_Id) of Cents;
   Balances : Balance_Array := (others => 0);
   Running  : Cents := 0;                             --  kept equal to the sum of Balances

   function Total return Cents is (Running) with Refined_Global => Running;

   function Balance (Id : Account_Id) return Cents is (Balances (Id))
     with Refined_Global => Balances;

   procedure Deposit (Id : Account_Id; Amount : Cents) is
   begin
      Balances (Id) := Balances (Id) + Amount;        --  proof obligation: no overflow
      Running := Running + Amount;
   end Deposit;

   procedure Withdraw (Id : Account_Id; Amount : Cents) is
   begin
      if Balances (Id) < Amount then
         raise Insufficient_Funds;                    --  allowed: listed in Exceptional_Cases
      end if;
      Balances (Id) := Balances (Id) - Amount;
      Running := Running - Amount;
   end Withdraw;
end Accounts;
```

The texture: specs in `.ads` files carry all the contracts, bodies in `.adb` files refine them (`Refined_State`, `Refined_Global`), types are declared by range rather than by machine size, and expression functions (`is (...)`) double as their own postconditions. Errors are exceptions, but a procedure may raise only those listed in `Exceptional_Cases`, each with a condition the tool proves. Tests are not a language form in Ada; GNATtest generates harnesses ([tooling](tooling.md#7-testing-and-adjacent-tools)).

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every Ada 2022 construct, then every SPARK aspect, pragma and attribute, as code |
| [assessment](assessment.md) | Status, what to take and leave for a new language, open questions, sources |
| [type-system](type-system.md) | Ranges, modular/fixed/decimal types, predicates, variant records, generics, what SPARK removes, soundness holes |
| [metaprogramming](metaprogramming.md) | Generics, aspects and attributes, the near-absence of macros and reflection, higher-order code |
| [effects](effects.md) | `Global`/`Depends`, side-effect functions, exceptions and `Exceptional_Cases`, termination, volatile state, Ravenscar |
| [runtime](runtime.md) | GNAT and GNAT-LLVM, run-time profiles down to "light", the secondary stack, C interop, `-gnatp` |
| [memory](memory.md) | Stack-first allocation, ownership (move/borrow/observe), leak proofs, formal containers, the pointer library |
| [verification](verification.md) | Flow analysis, AoRTE, contracts, loop invariants, ghost code, lemmas, counterexamples, the report, the trusted base |
| [levels](levels.md) | The stone-to-platinum ladder, tool modes, published effort figures |
| [tooling](tooling.md) | Alire, IDEs, gnatprove switches, caching and replay, explain codes, CI |
