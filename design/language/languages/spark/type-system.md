# SPARK (and Ada): type system

Ada's type system is nominal and strict: every numeric type is a distinct type with its own range (or modulus, or precision), there are no implicit conversions, records can carry discriminants that fix the shape and size of the rest of the record, and arrays are indexed by any discrete type with bounds the program can read. Ada 2012 added subtype predicates (refinements checked at run time) and type invariants on private types; SPARK turns those run-time checks into proof obligations. SPARK then removes the features that make proof hard (aliasing, side effects in functions, controlled types, unrestricted pointers) and adds ownership rules for access types. There are no dependent types, no sum types beyond variant records, no type classes, no literal or union types; polymorphism is generics (checked per instance) and tagged types (with Liskov substitution checked by proof).

Back to [overview](overview.md).

Snippets marked **(real)** are copied from the SPARK User's Guide (UG), the SPARK Reference Manual (SPARK RM) or the GNATprove test suite in `AdaCore/spark2014`; **(sketch)** snippets are written for this page and were not compiled. Messages are copied from the test suite's `test.out` files, which the UG includes verbatim.

---

## 1. Values and data

Ada separates *types* (sets of values with operations; distinct types never mix) from *subtypes* (a type plus a constraint such as a range or a predicate; subtypes of one type mix freely, with a check on assignment).

```ada
type Meters  is new Float;                    --  derived type: a nominal newtype
type Seconds is new Float;
subtype Altitude is Meters range 0.0 .. 20_000.0;   --  same type, narrower values

D : Meters  := 3.0;
T : Seconds := 2.0;
V : Meters  := D / T;          --  rejected: no "/" between Meters and Seconds
V : Meters  := D / Meters (T); --  explicit conversion compiles
```

**(sketch)** GNAT's rejection of mixed types reads as follows in the test suite **(real, `n08b.adb` in the GNATprove tests)**:

```text
n08b.adb:43:39: error: expected type "Standard.Integer"
n08b.adb:43:39: error: found type "ACI" defined at line 12
```

| Concept | Ada form | Note |
| --- | --- | --- |
| Newtype | `type T is new Integer;` | Distinct type, inherits operations, explicit conversion |
| Refinement of a type | `subtype S is T range ...` or `with Static_Predicate`/`Dynamic_Predicate` | Checked on assignment, conversion and calls |
| Record | `type R is record ... end record;` | Value semantics; assignment copies |
| Variant record (sum type) | Discriminant + `case` part | The only tagged union; discriminant checks guard field access |
| Array | `array (Index_Type range <>) of Element` | Bounds are part of the value (`A'First`, `A'Last`) |
| Private type | `type T is private;` + full view in the private part | Abstraction boundary; invariants and default initial conditions attach here |
| Limited type | `type T is limited private;` | No assignment, no copy: the closest Ada gets to a linear type |
| Tagged type | `type T is tagged record ...` | Single inheritance, dispatching, class-wide `T'Class` |

## 2. Numbers

### Ranges and new integer types

An integer type is declared by its range; the compiler picks a machine representation. Overflow raises `Constraint_Error` in Ada and is a proof obligation in SPARK. **(real, UG "Type Contracts")**

```ada
Total : Integer range 0 .. Integer'Last;
subtype Nat is Integer range 0 .. Integer'Last;
type Nat is new Integer range 0 .. Integer'Last;
type Nat is range 0 .. Integer'Last;
```

"All the variants above result in the same range checks both at run-time and in GNATprove." The prover uses the range as an assumption about every value of the type, which is why precise types are the main tool for reaching silver ([levels](levels.md)).

### Modular types

`mod` types wrap around (unsigned arithmetic). They are the only types without overflow checks; SPARK has an annotation to request overflow checks on them anyway, and another to handle them as integers in all provers (UG appendix "Additional Annotate Pragmas").

```ada
type Byte is mod 2**8;     --  255 + 1 = 0, by definition
type Word is mod 2**32;
```

**(sketch)**

### Fixed-point and decimal types

A fixed-point type has an exact `delta` (step); a decimal type has a decimal delta and a number of digits. Both are exact rational arithmetic in the language definition; GNATprove "supports a subset of fixed-point types and operations that ensures that the result of an operation always belongs to the *perfect result set*" (UG "Usage Scenarios").

```ada
type Volts is delta 0.125 range 0.0 .. 255.0;   --  binary fixed point
type Money is delta 0.01 digits 14;             --  decimal: cents, 14 digits
```

**(sketch)**

### Floating point

Floats are IEEE binary32/binary64/binary80. SPARK "considers the floating point values which represent positive, negative infinity or NaN as invalid. Proof obligations are generated that such values cannot occur", and assumes round-to-nearest-even and no fused multiply-add; the build must use `-ffp-contract=off` and must avoid `-ffast-math` (UG appendix "Semantics of Floating Point Operations", assumption `[SPARK_FLOATING_POINT]`). Elementary functions (`sin`, `exp`) are assumed deterministic, not specified ([verification](verification.md#14-the-trusted-base-and-the-assumptions-list)).

### Unbounded integers for specifications

`Ada.Numerics.Big_Numbers.Big_Integers` gives mathematical integers and rationals for contracts; alternatively the overflow mode `-gnato13` evaluates assertions with unbounded intermediates. **(real, SPARK RM "Mathematical Numbers and Arithmetic")**

```ada
Post => To_Big_Integer (X) = (To_Big_Integer (Y) + To_Big_Integer (Z)) / 100
```

### Text

`String` is `array (Positive range <>) of Character` (Latin-1); `Wide_Wide_String` holds 32-bit characters. Strings are fixed-length arrays; bounded and unbounded string packages exist, and SPARKlib has proved string and Unicode helpers (UG "SPARK Libraries", "Strings Libraries", "Unicode Library"). There is no text type in the sense of [design.md §5.3](../../design.md#53-text).

## 3. Algebraic data: enumerations, variant records, arrays

### Enumerations

Enumerations are ordered discrete types; they index arrays, drive `case` statements (which must be complete), and appear as `for` loop ranges.

```ada
type Log_Kind is (Min_Max_Values, Last_Values);
```

### Discriminated and variant records

A discriminant is a field fixed at object creation that selects a variant and can size an array component. It is the closest Ada comes to a dependent pair: the type of `Log_Data` depends on the value of `Capacity`. **(real, UG `ug__logging_discr/logging_discr.ads`)**

```ada
type Log_Type (Kind : Log_Kind; Capacity : Natural) is record
   case Kind is
      when Min_Max_Values =>
         Min_Entry : Integer;
         Max_Entry : Integer;
      when Last_Values =>
         Log_Data : Integer_Array (1 .. Capacity);
         Log_Size : Natural;
   end case;
end record;

subtype Min_Max_Log    is Log_Type (Min_Max_Values, 0);
subtype Ten_Values_Log is Log_Type (Last_Values, 10);

function Last_Entry (Log : Log_Type) return Integer with
  Pre => Log.Kind = Last_Values and then Log.Log_Size in 1 .. Log.Capacity;
```

Reading `Log_Data` on a `Min_Max_Values` log raises `Constraint_Error` in Ada; GNATprove turns it into a "discriminant check" obligation **(real, `test.out`)**:

```text
 info: discriminant check proved
--> logging_discr.adb:16:17
```

### Arrays with index types

Array bounds are part of the value and readable as `A'First`, `A'Last`, `A'Range`; every index is checked. Quantified expressions range over them. **(real, UG `ug__binary_search_final`)**

```ada
type Ar is array (Index range <>) of Integer;
function Sorted (A : Ar) return Boolean is
   (for all I1 in A'Range =>
      (for all I2 in I1 .. A'Last => A (I1) <= A (I2)));
```

Ada 2022 adds delta aggregates (`(Log'Old with delta Log_Size => Incr)`), iterated component associations, container aggregates and declare expressions; all are in SPARK (UG "Specification Features").

## 4. Unions and literals

Ada has no untagged union types, no literal types and no structural record types. The `Unchecked_Union` aspect exists for C interop (SPARK 27 lets ghost code read its absent discriminants). Enumeration literals and static predicates over enumerations cover the "string literal union" use case nominally:

```ada
type Method is (GET, PUT, DELETE);
subtype Safe_Method is Method with Static_Predicate => Safe_Method in GET;
```

**(sketch)**

## 5. Generics, tagged types and contracts on dispatch

### Generics

Generic units are parameterised by types (`type T is range <>`, `type T is private`, `type T (<>) is limited private`), objects, subprograms and packages. They are explicitly instantiated; there is no inference and no higher-rank use. **(real, UG `ug__instance_increment`)**

```ada
generic
   type T is range <>;
procedure Generic_Increment (X : in out T) with
  SPARK_Mode,
  Pre  => X < T'Last,
  Post => X = X'Old + 1;

procedure Instance_Increment is new Generic_Increment (Integer);
```

GNATprove "does not directly analyze the code of generics"; it analyses each instance and reports on the generic source with the instantiation attached **(real)**:

```text
 info: postcondition proved, in instantiation at instance_increment.ads:4
--> generic_increment.ads:6:11
```

The UG's advice for libraries: "choose extreme values for the generic parameters such that, if these instantiations are proved, any other choice of parameters will be provable as well." That is a testing argument, not a proof for all instances.

### Tagged types and Liskov substitution

Class-wide contracts (`Pre'Class`, `Post'Class`) are checked by proof against every overriding: "The class-wide precondition of an overriding operation should be weaker ... The class-wide postcondition ... should be stronger" (UG "Object Oriented Programming and Liskov Substitution Principle"). A specific `Pre` on a dispatching operation is not allowed in SPARK. **(real, UG)**

```ada
procedure Append_To_Log (Log : in out Log_Type; Incr : in Integer) with
  Pre'Class  => Log.Log_Size < Max_Count,
  Post'Class => Log.Log_Size = Log.Log_Size'Old + 1,
  Post       => Log.Log_Size = Log.Log_Size'Old + 1 and
                (if Incr = Special_Value then Special_Value_Logged = True);
```

## 6. Dependent and refinement types (what exists instead)

SPARK has no dependent function types, no type-level computation and no proofs as values. Refinement is done four ways, all of which are run-time checks in Ada and proof obligations in SPARK.

| Mechanism | Example | Checked when |
| --- | --- | --- |
| Range constraint | `subtype Percent is Integer range 0 .. 100;` | Assignment, conversion, parameter passing |
| `Static_Predicate` | `subtype Count is Integer with Static_Predicate => Count /= 10 and Count /= 100;` | Same; usable in `case` and `for` |
| `Dynamic_Predicate` | `type Prime is new Positive with Dynamic_Predicate => (for all Divisor in 2 .. Prime / 2 => Prime mod Divisor /= 0);` | Same, plus GNATprove checks component assignments Ada does not |
| `Type_Invariant` on a private type | `Type_Invariant => Is_Valid (Stack)` | At the package boundary only |
| Discriminant constraints | `subtype Ten_Values_Log is Log_Type (Last_Values, 10);` | Object creation, assignment |

**(real, all four examples from UG "Type Contracts")**

Two details matter for a designer. Predicates "cannot depend on variable input ... a predicate cannot mention a global variable", so a refinement is a pure function of the value. And Ada itself checks dynamic predicates only at conversions, returns of by-reference parameters and declarations, so "not all violations of the dynamic predicate are caught at run time", whereas GNATprove checks every assignment: the static check is stronger than the dynamic one.

Type invariants hold only outside the package that owns the type; inside, a value may break it and the prover inserts checks at the boundary (calls out of the package and returns from visible subprograms). **(real, UG)**

```ada
type Stack is record
   Content : Element_Array := (others => 0);
   Size    : My_Length := 0;
   Max     : Element := 0;
end record with
  Type_Invariant => Is_Valid (Stack);
```

A `Default_Initial_Condition` says what a default-initialised private object satisfies, and `Default_Initial_Condition => False` forbids default initialisation.

### What this gives and what it lacks, compared with dependent types

| Need | Dependent types ([lean4](../lean4/type-system.md)) | SPARK |
| --- | --- | --- |
| "a vector of length n" | `Vector α n` | `array (1 .. N) of T` with `N` a discriminant or a bound; length is a run-time attribute the prover reasons about |
| "a natural below 10" | `Fin 10` / subtype | `subtype Digit is Natural range 0 .. 9` |
| "a sorted array" | Subtype with an erased proof | `Dynamic_Predicate` or a `Pre`/`Post`; no proof object |
| Prove a lemma once, reuse it | Theorem term | Ghost procedure with `Pre`/`Post` (a lemma) called where needed, or `Automatic_Instantiation` ([verification](verification.md#8-lemmas)) |
| Types computed from values | Type-level functions | None; generics are instantiated with static values only |

## 7. Ownership and linearity in the types

Ownership is decided by the *kind* of access type, not by annotations on variables: assigning into a named access-to-variable type is a move; initialising an anonymous `access T` is a borrow; initialising an `access constant T` is an observe; named access-to-constant types are not subject to ownership (UG "Pointer Support, Ownership, and Dynamic Memory Management"). Limited types forbid copying altogether. Private types whose full view is outside SPARK can opt in with `Annotate => (GNATprove, Ownership)` and `"Needs_Reclamation"`, which makes a file handle a must-release resource. Details and Rosetta tasks are in [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types).

```ada
type File_Descriptor is limited private with
  Default_Initial_Condition => not Is_Open (File_Descriptor),
  Annotate => (GNATprove, Ownership, "Needs_Reclamation");
```

**(real, UG `ug__ownership_annotations/text_io.ads`)**

## What SPARK removes from Ada

**(real, UG "Language Restrictions", condensed)**

| Excluded or restricted | Reason given | State in 2026 |
| --- | --- | --- |
| Arbitrary aliasing of access values | Interference makes proof imprecise | Ownership policy (move/borrow/observe); SPARKlib pointer library for aliasing under proof |
| Side effects in expressions and functions | Evaluation order is unspecified; functions must be mathematical in specs | Allowed only for functions marked `Side_Effects`, called at the top of an assignment and (SPARK 27) in `return`, `if`/`elsif`, `case` selectors and `exit` conditions |
| Aliasing between parameters and globals | Interference | Checked: "formal parameter "Y" and global "X" are aliased (SPARK RM 6.4.2)" |
| Backward `goto` | Loops must be identifiable for invariants | Excluded |
| Controlled types (`Ada.Finalization`) | "implicit calls by the compiler" | Excluded (explain code E0021); hide behind `SPARK_Mode => Off` |
| Non-terminating functions | Functions are used as mathematical functions in VCs | Functions must terminate; procedures need `Always_Terminates` to be checked |
| Generic bodies | Contracts on formals would be long | Analysed per instance |
| User-defined storage pools | Not modelled | `System.Storage_Pools` not in SPARK (SPARK RM 3.10) |
| Exceptions | Historically excluded | Raise and handle are allowed for exceptions raised by `raise` statements and listed in `Exceptional_Cases`; run-time-check exceptions must be proved absent ([effects](effects.md#exceptions)) |
| Tasking outside Ravenscar/Jorvik | Analysability | Only the Ravenscar or Jorvik profile |

The SPARK RM's own introduction still lists "Raising and handling of exceptions is not currently permitted" among the principal restrictions, while its chapter 11 and the UG describe exception handlers and `Exceptional_Cases`. The chapter is current; the introduction is stale.

## Soundness and known holes

SPARK aims at DO-333 "sound analysis", defined in the SPARK RM as an analysis that "never asserts a property to be true when it is not true". The documented ways a proof can still be wrong:

| Hole | Where documented | Mitigation |
| --- | --- | --- |
| Infeasible contracts on functions not verified by SPARK can introduce false axioms | UG "Infeasible Subprogram Contracts" | Implicit guards ("function sandboxing", on by default), `--proof-warnings=on` |
| Code outside SPARK must honour its contracts (globals, termination, aliasing, initialisation) | UG "Complete List of Assumptions", `[ADA_SUBPROGRAMS]` etc. | Review, testing |
| `pragma Assume` and `pragma Annotate` justifications | `[SPARK_JUSTIFICATION]` | Review |
| Unchecked conversions, overlays, imprecise address clauses, strict-aliasing optimisation | `[SPARK_UNCHECKED_CONVERSION]`, `[SPARK_STRICT_ALIASING]` | Warnings, `-fno-strict-aliasing` |
| Float semantics depend on compiler and hardware flags | `[SPARK_FLOATING_POINT]`, `[SPARK_ELEMENTARY_FUNCTIONS]` | Build flags; "GNATprove does not check this requirement" |
| Memory exhaustion is not analysed | `[SPARK_STORAGE_ERROR]` | GNATstack, `No_Secondary_Stack` |
| Generics proved per instance | UG "Analysis of Generics" | Prove extreme instances |
| Procedures are partial-correctness only unless `Always_Terminates` | UG "Contracts for Termination" | Add the aspect |
| Prover bugs, Why3 or GNATprove bugs | Not listed as an assumption; the TCB is the tool chain | Several provers; qualification for EN 50128 ([verification](verification.md#14-the-trusted-base-and-the-assumptions-list)) |

## Scorecard

| Feature | SPARK |
| --- | --- |
| Nominal numeric types with exact semantics | **Strong**: ranges, modular, fixed, decimal; no implicit conversion |
| Sum types | **Partial**: variant records with discriminant checks; no pattern matching with bindings |
| Refinement types | **Strong (statically checked)**: ranges, static/dynamic predicates, invariants, discriminant constraints |
| Dependent types | **None** (discriminants and array bounds are the closest thing) |
| Literal / union / structural types | **None** |
| Parametric polymorphism | **Partial**: explicit generics, verified per instance |
| Behavioural subtyping | **Strong**: LSP checked by proof for class-wide contracts |
| Ownership in types | **Partial**: by access-type kind; limited types; ownership annotations for private types |

## What to take (options)

- **Exact numeric types with declared ranges, and no implicit conversions.** Each range is a free assumption for the prover, and a type error for the programmer; [§5.2](../../design.md#52-numbers) asks for distinct exact numeric types.
- **Refinements that are checked statically where the prover can, and executed otherwise, with the same text.** SPARK's predicates are the precedent for a refinement that degrades to a run-time check rather than to an error.
- **Boundary-scoped invariants** (hold outside the defining module, may be broken inside) as the semantics for domain aggregates' invariants.
- **LSP checked on contracts** if the language has any form of interface/implementation substitution (Layers implementing a service tag).

## What to leave (options)

- Generics verified per instance: the target wants laws proved once for all type arguments.
- Variant records as the only sum type: no exhaustive pattern matching with bindings and no nested patterns.
- Two parallel notions (types vs subtypes) whose difference users must learn; dependent types subsume both.

## Questions it raises

- SPARK's predicates must not read global state. Should the target's refinements be restricted the same way (pure in the value), or may they depend on effects such as a deploy-time configuration?
- Static predicates are usable in `case` and `for`, dynamic ones are not. Does the target need a "decidable by enumeration" class of refinements that tooling can iterate over?

## Sources

All read 2026-12-20.

- UG source (`AdaCore/spark2014`, `docs/ug/en/`): `spark_2014.rst`, `source/language_restrictions.rst` (full), `source/type_contracts.rst` (full), `source/object_oriented_programming.rst` (first 130 lines), `source/specification_features.rst` (Ghost Code through Quantified Expressions), `source/overflow_modes.rst`, `source/access.rst` (full), `usage_scenarios.rst` (portability and Storage_Error sections), `appendix/semantics_of_floating_point_operations.rst`, `source/how_to_use_gnatprove_in_a_team.rst` (assumptions list), `source/how_to_write_subprogram_contracts.rst` (generation, infeasible contracts).
- SPARK RM source (`docs/lrm/source/`): `introduction.rst` (formal analysis, executable contracts, strategic requirements, principal restrictions), `declarations-and-types.rst` (Access Types, 3.10), `exceptions.rst`.
- Test suite examples and outputs: `ug__logging_discr`, `ug__instance_increment`, `ug__binary_search_final`, `ug__ownership_annotations`, and `n08b.adb` output from `QA23-042__error_pointers/test.out` for the GNAT type error.
- Explain code `share/spark/explain_codes/E0021.md` (controlled types).
- SPARK 27 release notes (side-effect function call sites, `Unchecked_Union` discriminants in ghost code): https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/release_notes_27.html
- Ada 2022 Reference Manual (ISO/IEC 8652:2023), http://www.ada-auth.org/standards/22rm/html/RM-TTL.html: the server timed out on 2026-12-20, so the RM was **not** re-read for this page. The **(sketch)** snippets in §1, §2 and §4 (derived types, modular, fixed and decimal types, enumeration predicates) are written from general knowledge of RM §3.4, §3.5.4, §3.5.9 and §3.2.4 and are unverified against the 2022 text.
- learn.adacore.com, *Advanced Journey with Ada*, "Access Types" (pool-specific vs general access types, `Storage_Size`): https://learn.adacore.com/courses/advanced-ada/parts/resource_management/access_types.html
