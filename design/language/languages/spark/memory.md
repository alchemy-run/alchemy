# SPARK (and Ada): memory model

SPARK manages memory without a garbage collector and, for ordinary code, without reference counting: values live on the stack (including arrays whose size is only known at run time), results of unknown size come back on a compiler-managed **secondary stack** (a second, LIFO stack), and the heap is reached only through **access types** (Ada's pointers), which SPARK subjects to an **ownership policy** borrowed from Rust: an assignment into a named access type **moves** the pointer, initialising an anonymous `access T` **borrows** it for a scope, and initialising an `access constant T` **observes** it (shared, read-only). Deallocation is explicit (`Ada.Unchecked_Deallocation`), and GNATprove *proves* there is no leak, no use after move, no use after free and no null dereference. The price is that cyclic and shared structures (doubly-linked lists, parent pointers, DAGs) cannot be built with plain pointers; they are built with array indices, formal containers, or a SPARK library of pointer units that put an explicit memory model (or reference counting) under proof. Ada's own tools for memory (controlled types for RAII, user-defined storage pools and subpools) exist but are excluded from SPARK.

| | |
| --- | --- |
| Mechanism | Stack + secondary stack by default; heap through access types with ownership (move/borrow/observe) and explicit, proved-leak-free deallocation |
| Decided when | Ownership and aliasing: compile time (a borrow checker in GNATprove). Leaks, null dereference, use after free: proof (also before run time). Stack and heap exhaustion: not checked |
| GC? | No |
| RC? | Not in the language. SPARKlib's `SPARK.Pointers.Auto_Reclaimed` units implement reference counting as a library, with weak handles for cycles |
| Annotations the programmer writes | The *kind* of access type chosen (named, anonymous, `constant`) decides move/borrow/observe; `Unchecked_Deallocation` instances; `Annotate => (GNATprove, Ownership, "Needs_Reclamation")` on private types; `At_End_Borrow` ghost functions for proofs through borrows. No lifetimes |
| What can go wrong at run time | `Storage_Error` from stack, secondary-stack or heap exhaustion (not analysed); leaks in non-SPARK code or through named access-to-constant allocations; reference cycles in `Auto_Reclaimed` (not verified). Use-after-free, double free, null dereference and data races are excluded in verified SPARK code |

Snippets marked **(real)** are copied from the SPARK User's Guide (UG), the SPARK Reference Manual (SPARK RM), the GNATprove developer guide, or the GNATprove test suite in `AdaCore/spark2014` (commit `a9c89d7`, 2026-12-18), whose `test.out` files hold the exact tool output. **(sketch)** marks code written for this page; it was not compiled or proved. Nothing was run for this page.

Back to [overview](overview.md).

---

## 1. The model in one example

A pointer to a pointer, freed by a user-written recursive `Free` whose contract says what it does. **(real, UG `ug__access6/test.adb`)**

```ada
with Ada.Unchecked_Deallocation;

procedure Test is
   type Int_Ptr is access Integer;          --  named pool-specific: assignment moves
   type Int_Ptr_Ptr is access Int_Ptr;

   procedure Free is new Ada.Unchecked_Deallocation (Object => Integer, Name => Int_Ptr);

   procedure Free (X : in out Int_Ptr_Ptr) with
     Depends => (X => null,
                 null => X),
     Post => X = null
   is
      procedure Internal_Free is new Ada.Unchecked_Deallocation
        (Object => Int_Ptr, Name => Int_Ptr_Ptr);
   begin
      if X /= null and then X.all /= null then
         Free (X.all);                       --  free the inner cell first
      end if;
      Internal_Free (X);                     --  then the outer cell; X becomes null
   end Free;

   Y : Int_Ptr     := new Integer'(11);      --  heap cell #1, owned by Y
   Z : Int_Ptr_Ptr := new Int_Ptr'(Y);       --  heap cell #2; Y is MOVED into it
begin
   Free (Z);
end Test;
```

**(real, `test.out`)**

```text
 info: flow dependencies proved
 info: postcondition proved
 info: pointer dereference check proved
 info: absence of resource or memory leak proved
--> test.adb:20:07
 info: absence of resource or memory leak at end of scope proved
--> test.adb:23:04
 info: absence of resource or memory leak at end of scope proved
--> test.adb:24:04
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `Y`, `Z` (the pointer variables) | `Test`'s stack frame | Popped when `Test` returns |
| `Integer'(11)` | Heap, in the storage pool of `Int_Ptr` | `Free (X.all)` inside `Free (Z)`; proved not leaked |
| `Int_Ptr'(Y)` | Heap, pool of `Int_Ptr_Ptr` | `Internal_Free (X)`; proved not leaked |

What the tool checked: after `Z := new Int_Ptr'(Y)`, `Y` has been moved and holds no ownership, so its end of scope is not a leak; `Z` is null after `Free (Z)` (the postcondition), so its end of scope is not a leak either. Nothing at run time counts or traces anything.

## 2. Where values live

| Place | What goes there | How the programmer controls it |
| --- | --- | --- |
| Primary stack | Local scalars, records, arrays, *including arrays whose bounds are only known at run time* (`A : Nat_Array (1 .. N);`) | Declaration in a subprogram or block |
| Secondary stack | Function results whose size the caller cannot know in advance (an unconstrained `String`, an array whose bounds depend on the inputs) | Implicit; GNAT allocates in the callee and releases at the caller's scope exit. `pragma Restrictions (No_Secondary_Stack)` forbids it |
| Static data | Library-level (package) objects; constants | Declaration in a package |
| Heap | Objects created by `new` through an access type | Access types; each access type has a storage pool |
| Registers / memory-mapped hardware | Volatile objects with `Address` clauses | Representation aspects |

Ada's stack-first design is the reason SPARK programs often use no heap at all. The AdaCore paper "Memory Safety in Ada, SPARK, and Rust" puts it as: "variables on the stack can have sizes that are not determined at compile time, unconstrained types can be returned without relying on dynamic memory". A function returning a computed string needs no allocation the programmer sees. **(sketch)**

```ada
function Repeat (C : Character; N : Natural) return String is
  (1 .. N => C);                     --  result goes to the secondary stack

S : constant String := Repeat ('*', Width);   --  S lives in the caller's frame
```

### Layout control

Records and arrays are values: no hidden boxing, no header word, no pointer per component. Representation clauses fix layout exactly (`Size`, `Object_Size`, `Component_Size`, `Pack`, record representation clauses down to the bit), which is how Ada programs describe hardware registers and wire formats. GNATprove knows `'Size` only for scalars unless a confirming clause fixes it, and checks `Unchecked_Conversion` and address overlays for equal sizes and no unused bits (UG "Sizes of Objects", "Data Validity").

```ada
type R is record
   X, Y : Integer;
end record
  with Size => 64;
```

**(sketch, following the UG's `ug__uc` example)**

### Value types and parameter passing

Assignment of a record or array copies it. Parameters are passed by copy (scalars, access values) or by reference (tagged, limited, `aliased` parameters); for other composites the compiler chooses. SPARK's anti-aliasing rules make the choice unobservable ([§5](#5-aliasing-sharing-and-mutation)).

## 3. Who frees, and when

| Storage | Freed by | When | Cost |
| --- | --- | --- | --- |
| Stack frame | Return from the subprogram or exit from a block | Scope exit | A stack-pointer adjustment |
| Secondary stack | Code GNAT inserts (mark at scope entry, release at exit) | Scope exit of the caller | A pointer reset |
| Heap cell | An instance of `Ada.Unchecked_Deallocation` called by the program | When the program calls it; GNATprove proves it is called before the owner is lost | One call to the pool's deallocator |
| A pool's remaining cells (Ada) | Ada finalizes a pool when its access type's scope ends, if the pool is local or has a `Storage_Size` | Type's scope exit | Pool-dependent |

There is no automatic heap reclamation in SPARK. What SPARK adds is a proof obligation at three places **(real, UG "Deallocation")**: "On each assignment, GNATprove checks that the left-hand side is not leaking memory"; "On each declaration, GNATprove checks that the object is not leaking memory at the end of its lifetime"; "On each call to an instance of `Ada.Unchecked_Deallocation`, GNATprove checks that the underlying memory is not itself owning memory." All three appear in one test **(real, `ug__access5`)**:

```ada
X : Int_Ptr     := new Integer'(10);  -- memory leak at end of scope
Y : Int_Ptr     := new Integer'(11);
Z : Int_Ptr_Ptr := new Int_Ptr'(Y);
begin
Z.all := X;  -- memory leak on assignment
X := new Integer'(12);
Free (Z);    -- memory leak on deallocation
```

```text
 medium: resource or memory leak might occur at end of scope
--> test.adb:9:04
 medium: resource or memory leak might occur
--> test.adb:13:10
 medium: resource or memory leak might occur
--> test.adb:15:04
```

The kinds of access type decide what can be freed **(real, UG table "Ownership Semantics of Ada Access Types in SPARK")**:

| Kind of access type | Semantics on copy | Supports deallocation? |
| --- | --- | --- |
| Named pool-specific access-to-variable (`access T`) | Move | Yes |
| Named general access-to-variable (`access all T`) | Move | No (allocations through it are flagged as leaks) |
| Named access-to-constant (`access constant T`) | Not subject to ownership | No |
| Anonymous access-to-variable | Borrow | No (the original owner frees) |
| Anonymous access-to-constant | Observe | No |
| Access-to-subprogram | N/A | N/A |

Two consequences a designer would not guess. Memory allocated through a named access-to-constant type can never be reclaimed in SPARK ("As of now, SPARK provides no way to reclaim the memory designated by an access-to-constant type, so such allocations leak", UG "Auto-Reclaimed Pointers"), so shared immutable heap data needs the library's `Auto_Reclaimed.Immutable`. And the heap is optional: the SPARKlib unit `SPARK.Pointers.Static_Allocation` provides an owning pointer to a statically allocated object, usable under `No_Allocators`.

### What Ada offers that SPARK excludes

Ada has **controlled types** (`Ada.Finalization.Controlled`, with `Initialize`, `Adjust`, `Finalize` called by the compiler at creation, assignment and scope exit: RAII), **user-defined storage pools** (`System.Storage_Pools`, a custom allocator per access type) and, since Ada 2012, **subpools** (`System.Storage_Pools.Subpools`, a region you can free in one call). SPARK excludes all three: controlled types because of "implicit calls by the compiler" (explain code E0021), storage pools because "User-defined storage pools are not in SPARK; more specifically, the package System.Storage_Pools, Storage_Pool aspect specifications, and the Storage_Pool attribute are not in SPARK" (SPARK RM 3.10). Code that needs them lives in a `SPARK_Mode => Off` package body behind a SPARK specification.

## 4. Static vs runtime: what is checked when

| Property | Ada | SPARK |
| --- | --- | --- |
| Out-of-bounds index | Run time (`Constraint_Error`) | Proof (no run-time check needed) |
| Null dereference | Run time | Proof |
| Use after move | Not a concept | Compile time (GNATprove borrow checker), error E0010 |
| Use after free | Erroneous (undefined) after `Unchecked_Deallocation` | Proof: the deallocated pointer is null, dereference is a failed check |
| Double free | Erroneous | Proof (deallocated pointer is null; freeing null is a no-op) |
| Memory leak | Not checked | Proof (assignment, end of scope, deallocation of owning memory) |
| Dangling pointer to a stack object | Compile time (accessibility rules) and run time (`Program_Error` for dynamic accessibility checks) | Ownership: `'Access` of a general access-to-variable type moves a *local* variable's ownership into the pointer; accessibility still applies |
| Aliasing between mutable parameters, or a parameter and a global | Partly compile time (scalars "known to denote the same object") | Flow analysis (SPARK RM 6.4.2) |
| Uninitialised read | Not checked (may read garbage) | Flow analysis; proof with `Relaxed_Initialization` |
| Data race | Not checked | Compile time (Ravenscar + synchronized-object rules + global analysis) |
| Stack, secondary-stack, heap exhaustion | Run time (`Storage_Error`) | Not checked (assumption `[SPARK_STORAGE_ERROR]`); GNATstack for the primary stack |
| Reference cycles in `Auto_Reclaimed` pointers | — | Not checked ("This is not verified by GNATprove") |

## 5. Aliasing, sharing and mutation

### Mutation is ordinary

SPARK is imperative: variables, records and arrays are mutated in place with assignment and `in out` parameters. There is no "immutable value reused in place" optimisation because values are mutable to begin with. What SPARK controls is **interference**: "Except for overlays ..., an assignment to a variable in SPARK cannot change the value of another variable" (UG "Absence of Interferences"). The rules for calls **(real, UG summary of SPARK RM 6.4.2)**:

```text
* Two mutable parameters should never be aliased.
* An immutable and a mutable parameter should not be aliased, unless the
  immutable parameter is always passed by copy.
* A mutable parameter should never be aliased with a global variable
  referenced by the subprogram.
* An immutable parameter should not be aliased with a global variable
  referenced by the subprogram, unless the immutable parameter is always
  passed by copy.
```

### Moves, borrows, observes

A **move** transfers ownership; the source can neither be read nor written until reassigned. **(real, `ug__ownership_transfer`)**

```ada
X := new Integer'(1);
X.all := X.all + 1;
Y := X;
Y.all := Y.all + 1;
X.all := X.all + 1;  --  illegal
```

```text
 error: dereference from "X" is not writable
--> ownership_transfer.adb:13:06
   13 |       X.all := X.all + 1;  --  illegal
      |       ~~^~~
      + object was moved at line 11 [E0010]
   11 |       Y := X;
      |            ^
      + launch "gnatprove --explain=E0010" for more information
```

A **borrow** (a local of anonymous `access T`) gives temporary read-write access; the lender is unusable in the borrower's scope and regains ownership at its end. **(real, `ug__ownership_borrowing`)**

```ada
declare
   B : access Integer := X;
begin
   B.all := B.all + 1;
   X.all := X.all + 1;  --  illegal
end;
X.all := X.all + 1;     --  fine again
```

```text
 error: object was borrowed at line 9
--> ownership_borrowing.adb:12:09
```

An **observe** (a local of anonymous `access constant T`) shares read access; the observed object can be read but not written. **(real, `ug__ownership_observing`)**

```ada
declare
   B : access constant Integer := X;
begin
   Tmp   := B.all;
   Tmp   := X.all;
   X.all := 1;          --  illegal
end;
```

```text
 error: object was observed at line 9
```

Borrowers can be moved deeper into a structure (a *reborrow*) but never sideways: "a borrower can only go deeper in the data structure, it is not allowed to jump to a distinct object or distinct part of the same standalone object". That is enough for in-place loops over linked lists. **(real, UG "Borrowing")**

```ada
procedure Replace_Element (L : access List; N : Positive; E : Element) is
   X : access List := L; --  X borrows the ownership of L
   P : Positive := N;
begin
   while X /= null loop
      if P = 1 then
         X.Value := E; --  We use X to modify L arbitrarily deeply
         return;
      end if;
      X := X.Next; --  X now designates the tail of the list
      P := P - 1;
   end loop;
end Replace_Element;
```

Functions can return borrowers or observers of their first parameter (*traversal functions*), which is how containers hand out references without copying.

### How the rules are stated

The SPARK RM defines ownership on *paths* (an object followed by component selections, constant indexings and dereferences), each marked at each program point as Persistent, Observed, Borrowed or Moved; "This is a compile-time notion; no mapping of any sort is maintained at runtime" (SPARK RM 3.10). The borrow checker is "a separate AST analysis" (`src/why/gnat2why-borrow_checker.adb`) that runs after flow analysis and before proof; "Ownership errors stop processing before proof" (developer guide, "Ownership Checking"). The RM is explicit about the consequence for data structures: "a doubly-linked list (unlike a singly-linked list) typically requires being able to refer to a list element both from its predecessor element and from its successor element; that would violate the 'single owner' rule."

### What is still impossible with plain pointers

From the UG and the CAV 2020 paper: no cycles or shared substructures; no moving out of an `in out` parameter without restoring it ("insufficient permission for "Y" when returning from "Move""); the borrow checker "is imprecise on arrays, and does not know which component has been moved"; "borrowing one of two structures depending on a condition" is forbidden; and "more complex traversals, involving stacks for example, cannot be written iteratively".

## 6. Linearity, affinity, uniqueness in the types

There are no linearity annotations on variables and no lifetimes. Ownership semantics are inferred from the type of the *target* of an assignment: "SPARK *infers* the ownership semantics of a copy operation based on the kind of access type of the destination access-type object" (UG). Every owning pointer is an **affine** value (usable at most once without reassignment) whose disposal is a proof obligation, which makes it effectively **linear** (used exactly once) in verified code: dropping it is a reported leak.

| Mechanism | Discipline | How written |
| --- | --- | --- |
| Named access-to-variable | Affine with a must-free obligation (effectively linear) | `type T_Ptr is access T;` |
| Anonymous `access T` | Scoped, exclusive borrow | `B : access T := X;` or a parameter of that type |
| Anonymous `access constant T` | Scoped, shared observe | `C : access constant T := X;` |
| `limited` types | No copy, no assignment (affine) | `type F is limited private;` |
| Ownership annotation on a private type | Move semantics for a type whose pointer is hidden | `Annotate => (GNATprove, Ownership)` |
| `"Needs_Reclamation"` | Linear: must be reclaimed (as decided by an `Is_Open`/`Is_Reclaimed` function or a `Reclaimed_Value` constant) before end of scope | `Annotate => (GNATprove, Ownership, "Needs_Reclamation")` |

A non-pointer type can be put under ownership, and the error is the same as for pointers. **(real, `ug__ownership_annotations/simple_ownership.adb` and `test.out`)**

```ada
type T is private with
  Default_Initial_Condition,
  Annotate => (GNATprove, Ownership);
...
pragma Assert (Read (X)); -- OK
Y := X;
pragma Assert (Read (X)); -- Error, X has been moved
```

```text
 error: "X" is not readable
--> simple_ownership.adb:23:25
   23 |       pragma Assert (Read (X)); -- Error, X has been moved
      |                            ^
      + object was moved at line 21 [E0010]
```

There is no polymorphism over ownership: a generic formal type is either private (copyable) or limited private (not copyable), and that is all.

## 7. Closures

Ada has no closures. A nested subprogram can read and write its enclosing subprogram's variables (through a static link), and can be passed *down* as an anonymous access-to-subprogram parameter; accessibility rules prevent such a pointer from outliving the frame. In SPARK, a subprogram designated by an access value "cannot currently have global inputs or outputs" (UG "Pointer Support"), which forbids exactly the capturing case.

| Question | Answer |
| --- | --- |
| What does a closure capture? | Nothing; there are none. A nested subprogram reads its parent's frame, which SPARK treats as global data |
| Where does it live? | Nowhere: an access-to-subprogram value is a code pointer (plus a static link in Ada for nested ones) |
| Can it be copied or called twice? | Access-to-subprogram values are not subject to ownership; they can be copied and called any number of times |
| Can it be sent elsewhere? | Only within accessibility limits; not serialised |
| SPARK escape | `Higher_Order_Specialization`: the callee is re-verified per actual function, so a local function that reads a parameter of its parent may be passed ([metaprogramming](metaprogramming.md#higher-order-code)) |
| Compile-time alternative | A generic with a formal subprogram: instantiation is a static "closure" |

## 8. Cyclic and shared data

Plain access types cannot build cycles or sharing, which also gives SPARK a guarantee: recursive structures are trees, so structural recursion terminates ("due to the Memory Ownership Policy of SPARK, the data-structures cannot contain cycles", UG "Subprogram Variant"). For graphs, SPARK offers four routes.

| Route | How | Memory management | What is proved |
| --- | --- | --- | --- |
| Array indices | Nodes in an array, links as indices | The array (stack or heap) | Everything, at the cost of modelling "pointers" as indices; SPARKlib's "Linked Structures in Arrays" (SPARK 27) gives reachability lemmas |
| Formal containers | `SPARK.Containers.Formal.Doubly_Linked_Lists`, `Formal.Trees` (n-ary, with `Parent`), maps, sets | Bounded ones use no heap; unbounded ones use controlled storage inside a non-SPARK body | Client code against the containers' functional models |
| `SPARK.Pointers.Explicit_Reclamation` | Aliasable pointers with an explicit `Memory_Map` model, `Allocates`/`Deallocates`/`Writes` footprints; `Separate_Memory` gives disjoint memory objects under ownership | Manual `Dealloc`; leaks of a `Separate_Memory` object reported | Absence of dangling dereferences ("Pointers can only be dereferenced if they designate a cell of the memory") |
| `SPARK.Pointers.Auto_Reclaimed` | Aliasable pointers with reference counting; weak handles break cycles; `Immutable` variant for shared immutable data | Reference counting, invisible in the model ("cells never disappear from the model") | Absence of dangling dereferences; cycles not verified |

The explicit-reclamation contract for `Dealloc` shows the style: memory is a ghost map and every operation states its footprint. **(real, UG "Pointers with Explicit Reclamation")**

```ada
procedure Dealloc (P : in out Pointer)
with
  Global  => (In_Out => Memory),
  Pre     =>
    P = Null_Pointer
    or else
      (In_Memory (Model (Memory), P)
       and then Is_Reclaimed (Get (Model (Memory), P).all)),
  Post    =>
    P = Null_Pointer
    and then Allocates (Model (Memory)'Old, Model (Memory), None)
    and then
      (if P'Old = Null_Pointer
       then Deallocates (Model (Memory)'Old, Model (Memory), None)
       else Deallocates (Model (Memory)'Old, Model (Memory), Only (P'Old)))
    and then Writes (Model (Memory)'Old, Model (Memory), None);
```

Aliasing with reference counting, proved **(real, `ug__pointers_auto_reclaimed/aliasing.adb`)**:

```ada
X, Y : Pointer;
begin
Create_Int (1, X);
Y := X;
--  Y and X designate the same memory cell

Assign (X, 2);
pragma Assert (Deref (Y) = 2);

--  The cell is reclaimed automatically when X and Y go out of scope
```

The UG justifies modelling reclamation as never happening: "Modelling the memory as if reclamation never happened is sound, even though cells are physically reclaimed. A cell is only reclaimed once the last pointer designating it disappears, so by construction no pointer to a reclaimed cell is ever left in the program." The `Auto_Reclaimed` units require `pragma Extensions_Allowed (On)`. These pointer units appear in the development User's Guide; this page could not confirm which numbered SPARK Pro release first ships them (they are not among the SPARK 26 or 27 release-note highlights).

Shared *immutable* data is easy when it is a library-level constant (no heap, readable by anyone, including concurrent tasks) and hard when it is heap-allocated (named access-to-constant allocations cannot be reclaimed; `Auto_Reclaimed.Immutable` is the answer).

## 9. Resources that are not memory

Ada's RAII mechanism (controlled types) is not in SPARK. SPARK's replacement is the same ownership machinery as for memory: annotate the handle type as owned and needing reclamation, and give the predicate that says when it has been released. **(real, `ug__ownership_annotations/text_io.ads`)**

```ada
package Text_IO with
  SPARK_Mode,
  Always_Terminates
is
   type File_Descriptor is limited private with
     Default_Initial_Condition => not Is_Open (File_Descriptor),
     Annotate => (GNATprove, Ownership, "Needs_Reclamation");

   function Is_Open (F : File_Descriptor) return Boolean with
     Global => null,
     Annotate => (GNATprove, Ownership, "Needs_Reclamation");
   function Read_Line (F : File_Descriptor) return String with
     Global => null,
     Pre => Is_Open (F);

   function Open (N : String) return File_Descriptor with
     Global => null,
     Post => Is_Open (Open'Result);
   procedure Close (F : in out File_Descriptor) with
     Global => null,
     Post => not Is_Open (F);

private
   pragma SPARK_Mode (Off);
   type Text;
   type File_Descriptor is access all Text;
end Text_IO;
```

The UG: "the package `Text_IO` defines a limited type `File_Descriptor` and uses ownership annotations to force GNATprove to verify that all file descriptors are closed before being finalized."

On error paths: an exception raised inside a borrow's scope ends the borrow on the way to the handler, and leak checks apply at the end of the owner's scope whichever way it is left (GNATprove test `130__flow_exception`, files `reclaim_raise_*`). Since SPARK 26, GNAT's `finally` construct runs cleanup on every exit; SPARK forbids exceptions escaping a `finally` section. **(real, GNATprove test `gnat-519_finally/example.adb`, using full Ada `Text_IO`)**

```ada
pragma Extensions_Allowed (All_Extensions);
with Ada.Text_IO; use Ada.Text_IO;

procedure Example is
   F         : File_Type;
   File_Name : constant String := "simple.txt";
begin
   Create (F, Name => File_Name);
   Put_Line (F, "Hello World #1");
finally
   Put_Line ("Closing file");
   Close (F);
end Example;
```

```text
example.adb:9:04: medium: unexpected exception might be raised [reason for check: "Example" allows propagating no exceptions] [possible explanation: "Name_Error" and "Use_Error" might be unexpectedly raised]
```

When a subprogram ends the whole program (`Program_Exit`), "GNATprove does not enforce initialization, reclamation, nor alias freedom on such outputs".

## 10. Effects, continuations and async

Not applicable in the usual sense: SPARK has no effect handlers, no continuations (one-shot or multi-shot), no async/await, no fibers and no cancellation. The interactions that do exist:

| Feature | Memory interaction |
| --- | --- |
| Exceptions | Unwinding pops stack frames; borrows end; by-copy `out` parameters keep their old value, unspecified-mode ones become uninitialised ("value of "A" is unknown following exceptional exit"); owners must still be reclaimed |
| `finally` | Runs on every exit; may not raise |
| Program exit | Outputs need not be reclaimed or initialised |
| Tasks (Ravenscar) | Library-level and non-terminating: their stacks live for the whole program; no task is created or destroyed dynamically |

## 11. Concurrency

Tasks share memory but may share only *synchronized* objects (atomics, protected objects, suspension objects, constants, `Constant_After_Elaboration` variables); a variable used by a single task is declared `Part_Of` it. Heap data needs no extra rule, because "allocated objects are treated like components of their owners ... the same SPARK language rules which prevent unsafe concurrent access to non-allocated variables also provide the same safeguards for allocated objects" (SPARK RM 3.10). The tool reports the conflicting tasks by name ([effects](effects.md#data-races-are-excluded-by-construction)). There is no atomic reference counting in the language, and no cross-task transfer of ownership other than through protected objects.

## 12. Escape hatches

| Hatch | What it allows | What SPARK does |
| --- | --- | --- |
| `SPARK_Mode => Off` on a body or private part | Full Ada: controlled types, storage pools, aliasing, streams | Analyses callers against the spec; the body must honour assumptions `[ADA_SUBPROGRAMS]`, `[ADA_PRIVATE_TYPES]` ("copying it around shall not create visible aliasing and ... its finalization shall not leak resources or memory") |
| `Unchecked_Conversion` | Reinterpreting bits; integer or address to general access type | Size and validity checks; integer-to-access results are assumed valid and unaliased with a warning (`[SPARK_UNCHECKED_CONVERSION]`) |
| Address clauses and overlays | Two objects on one storage | Precise for `X'Address` of a known object; otherwise assumptions and warnings; SPARK 27 adds precise overlays for zero-copy parsing |
| `Import`/`Export` with C | Foreign memory | Contracts assumed; `SPARK.C.Strings` puts C strings under ownership |
| `pragma Assume`, `pragma Annotate` | Silence a check | Listed in the report; must be reviewed |
| SPARKlib pointer units | Aliasing under an explicit model | Proved use; cycles in RC units unverified |
| `Potentially_Invalid`, `Relaxed_Initialization` | Out-of-type or partially initialised data | Moves validity and initialisation checks to proof |

There are no raw pointer arithmetic, no `'Unchecked_Access` and no custom allocators inside SPARK code.

## 13. What can still go wrong

| Failure | In verified SPARK | Ruled out by |
| --- | --- | --- |
| Use after free / use after move | No | Borrow checker + proof (deallocated pointer is null) |
| Double free | No | Proof |
| Null dereference | No | Proof |
| Buffer overflow | No | Proof of index checks |
| Memory leak | No for owning pointers; yes for named access-to-constant allocations (flagged), for non-SPARK code, and for RC cycles in `Auto_Reclaimed` | Leak proofs |
| Stack overflow (deep recursion, large frames) | Possible | Nothing in SPARK; GNATstack measures the primary stack |
| Secondary-stack exhaustion | Possible | `No_Secondary_Stack` restriction |
| Heap exhaustion (`Storage_Error`) | Possible | Nothing; the UG shows a wrapper that turns `Storage_Error` into an invalid pointer, unverifiable in SPARK |
| GC pauses | None | No GC |
| Fragmentation | Possible in the heap allocator | Light runtimes and static allocation avoid the heap |
| Data races | No | Ravenscar + synchronized objects |

## 14. Proofs and erasure

The prover knows about memory only through ownership, and that is the point: "Access values are modeled by their designated values, without addresses or a shared heap. Updating a designated value is a functional update of the access value, just like updating a component of a record" (developer guide, "Translation to Why3"). The WhyML representation of `type Ptr is access Natural;` **(real, developer guide)**:

```whyml
type __rep =
  { rec__p__ptr__is_null_pointer : bool;
    rec__p__ptr__pointer_value   : natural }
```

Equality on that representation compares null-ness and values, never addresses, which is why SPARK rejects `X = Y` on access values unless one side is `null`. (The CAV 2020 paper described access objects as also carrying an address used for comparison; the current developer guide says there are no addresses in the model.) Moves are tracked with a ghost `__is_moved_or_reclaimed` predicate per type.

Erasure: ghost variables, ghost functions and non-executable assertion levels (`Static`) produce no code; GNAT prefixes any ignored ghost entity that survives with `___ghost_` so a symbol scan proves it was removed. Leak checks are not emitted in ghost code that cannot be enabled at run time (SPARK 26). Proofs about mutation through borrows use `At_End_Borrow` *prophecies* ([verification](verification.md#9-ownership-lets-the-prover-ignore-the-heap)); contracts can allocate (`Deep_Copy (Y)'Old`) because allocation is not an effect in the model.

## 15. Other targets

None that change the model. GNAT-LLVM compiles the same semantics through LLVM; there is no JavaScript target and no maintained WebAssembly runtime ([runtime](runtime.md#1-compilation-pipeline)). On bare metal, the "light" runtime has a trivial allocator, and SPARKlib's unbounded containers and `SPARKlib_Logic` models need finalization that light does not provide.

## 16. Performance evidence

| Claim | Source | How far to trust it |
| --- | --- | --- |
| No run-time memory management cost beyond explicit allocation calls (no GC, no RC in plain SPARK) | Language design | Structural fact |
| After proof of AoRTE, `-gnatp` removes all checks, "comparable to what can be achieved in C or assembly" | UG, silver level | Vendor statement without a benchmark |
| NVIDIA found generated assembly for SPARK modules "almost identical" to C equivalents | DevClass, 2022, reporting an AdaCore event | Secondary report |
| SPARKNaCl (proved free of run-time errors) signs in 25.69 M cycles on a 32-bit RISC-V core at `-O3`, "well ahead of the best results that we've seen for TweetNaCl" | Chapman, AdaCore blog, 2021 | Author's measurements, one board |

No measurement of the secondary stack's cost or of `Auto_Reclaimed` reference counting was found.

## 17. What it costs the programmer

**Annotation burden is low for memory, high for proofs through pointers.** There are no lifetimes, no reference types to choose between, no `'a` parameters: the access-type kind does the work. The cost moves to three places.

First, restructuring: pointer-heavy Ada must be rewritten to the ownership policy or hidden ("Pointer-heavy code needs to be rewritten to follow the ownership policy or to hide pointers from SPARK analysis, which may be difficult", UG stone level). Second, the forbidden patterns: a procedure may not move out of its `in out` parameters **(real, UG)**:

```ada
procedure Move (X : in out Int_Ptr_Holder; Y : in out Int_Ptr_Holder) is
begin
   X := Y; --  ownership of Y.Content is moved to X.Content
end Move;
```

```text
insufficient permission for "Y" when returning from "Move"
object was moved at line 7
```

Third, specifications through borrows need prophecy annotations in loop invariants. Error messages name the rule, the location where ownership was lost, and an explain code with an illegal example and fixes (E0010 for moved objects, E0020 for borrowing something that is not part of a named object).

Borrowing the result of an allocator is rejected **(real, explain code E0020)**:

```ada
type Int_Access is access Integer;
X : access Integer := new Integer'(12); --  error
--  Attempt to borrow the result of an allocator; this should be a move
```

## 18. Rosetta: six small tasks

### 1. In-place map: double every element of a uniquely held array

Arrays are mutable values; an `in out` parameter is updated in place with no allocation. The closest real example increments rather than doubles **(real, `ug__exceptions/exceptions.adb`, the increment loop)**:

```ada
for I in A'Range loop
   if A (I) = Natural'Last then
      Index := I;
      raise Overflow;
   end if;

   A (I) := A (I) + 1;
   pragma Loop_Invariant
     (for all J in A'First .. I => A'Loop_Entry (J) < Natural'Last);
   pragma Loop_Invariant
     (for all J in A'First .. I => A (J) = A'Loop_Entry (J) + 1);
end loop;
```

The doubling version **(sketch)**:

```ada
type Nat_Array is array (Positive range <>) of Natural;

procedure Double_All (A : in out Nat_Array) with
  Pre  => (for all E of A => E <= Natural'Last / 2),
  Post => (for all I in A'Range => A (I) = 2 * A'Old (I))
is
begin
   for I in A'Range loop
      A (I) := 2 * A (I);
      pragma Loop_Invariant
        (for all J in A'First .. I => A (J) = 2 * A'Loop_Entry (J));
      pragma Loop_Invariant
        (for all J in I + 1 .. A'Last => A (J) = A'Loop_Entry (J));
   end loop;
end Double_All;
```

Memory: the array stays where the caller put it (stack, static or heap); nothing is allocated. For a linked list, a borrowing loop like `Replace_Element` in [§5](#5-aliasing-sharing-and-mutation) updates each node in place.

### 2. Call a closure twice

There are no closures. With an access-to-function parameter and per-call specialisation **(sketch)**:

```ada
function Apply_Twice
  (F : not null access function (X : Integer) return Integer;
   X : Integer) return Integer
is (F (F (X)))
with Annotate => (GNATprove, Higher_Order_Specialization);

function Scale_Twice (Factor : Positive_Ptr; X : Integer) return Integer is
   function Scale (Y : Integer) return Integer is (Y * Factor.all)  --  reads the heap via the parent
     with Pre => ...;                                                --  overflow bounds needed
begin
   return Apply_Twice (Scale'Access, X);
end Scale_Twice;
```

Whether GNATprove accepts a specialised function that dereferences an owning pointer of its parent was not verified; the UG's example only reads a scalar parameter of the parent (`Divide_All` in [metaprogramming](metaprogramming.md#higher-order-code)). Without the annotation, the program is rejected because `Scale` has a global input. The robust alternative is a generic with a formal function, instantiated at compile time, or passing the heap value as an explicit parameter. Memory: nothing is allocated for the "closure"; `Factor` stays owned by the caller and is observed during the call.

### 3. Tree with parent pointers (or a doubly-linked list): build and free

Rejected with plain access types. A node owned by its parent's child list cannot also be designated by the child's `Parent` field: assigning the parent pointer into the child moves it out of wherever it was owned. **(sketch, shape of the rejected code)**

```ada
type Node;
type Node_Ptr is access Node;
type Node is record
   Value  : Integer;
   Child  : Node_Ptr;
   Parent : Node_Ptr;     --  a second owner: not expressible
end record;

Root := new Node'(1, null, null);
Root.Child := new Node'(2, null, Root);   --  moves Root into Root.Child.Parent;
                                          --  Root is then unreadable (E0010)
```

The supported ways are a formal tree container, whose nodes live in one array indexed by cursors with `Parent`, `First_Child`, `Next_Sibling` (SPARK 27 `SPARK.Containers.Formal.Trees`, bounded, no heap), or `Auto_Reclaimed` pointers with weak handles for back edges. **(sketch, names from the UG's description of the formal trees API; signatures not checked)**

```ada
package Int_Trees is new SPARK.Containers.Formal.Trees
  (Element_Type => Integer, Way_Type => Direction);   --  Direction: (Left, Right)
use Int_Trees;

T : Tree (Capacity => 100);
...
Insert_Root (T, 1);
Insert_Child (T, Root (T), Left, 2);
P := Parent (T, First_Child (T, Root (T)));   --  back edge by cursor, not by pointer
```

Freeing: the bounded tree is a value on the stack (or wherever `T` lives) and disappears at scope exit; there is no per-node free. With `Auto_Reclaimed` handles, cells are reference counted and the weak parent edges keep the cycle collectable; GNATprove does not verify that every cycle has a weak edge.

### 4. Open a file, use it, guarantee it is closed, including on failure

With the ownership-annotated `Text_IO` from [§9](#9-resources-that-are-not-memory) **(sketch)**:

```ada
procedure Process_File (Name : String) with SPARK_Mode is
   F : File_Descriptor := Open (Name);
begin
   begin
      Handle (Read_Line (F));        --  may raise Bad_Data (listed in its Exceptional_Cases)
   finally
      Close (F);                     --  runs on normal and exceptional exit
   end;
end Process_File;
```

If `Close` were missing, GNATprove would report a leak at the end of `F`'s scope, with the same message as for memory ("resource or memory leak might occur at end of scope", the text used for both in the test suite). Whether the leak check is discharged through a `finally` section on the exceptional path was not checked against a test; the test suite contains `finally` tests for exceptions, frame conditions and borrows (`799__finally_*`), but none combining `finally` with `Needs_Reclamation`. Without `finally`, the alternative is a handler that closes and re-raises, or making `Handle` exception-free by proof.

### 5. Share a large immutable value between two concurrent tasks without copying

A library-level constant (or a variable marked `Constant_After_Elaboration`) is a synchronized object any task may read; it lives in static memory and is never copied. **(sketch)**

```ada
pragma Profile (Ravenscar);
pragma Partition_Elaboration_Policy (Sequential);

package Shared with SPARK_Mode is
   Table : constant Big_Table := Build_Table;     --  computed during elaboration
   task Reader_1;
   task Reader_2;
end Shared;

package body Shared with SPARK_Mode is
   task body Reader_1 is
   begin
      loop
         Use_Entry (Table (Next_Index_1));       --  read in place
      end loop;
   end Reader_1;
   task body Reader_2 is ...                     --  same
end Shared;
```

Tasks start only after elaboration (`Sequential`), so `Table` is fully built before either reads it. A heap-allocated immutable value would need `Auto_Reclaimed.Immutable` or a named access-to-constant type (never reclaimed).

### 6. Use after free / use after move

Use after move is a compile-time error. **(real, UG `ug__access1`)**

```ada
procedure Test is
   type Int_Ptr is access Integer;
   X : Int_Ptr := new Integer'(10);
   Y : Int_Ptr;                --  Y is null by default
begin
   Y := X;                     --  ownership of X is transferred to Y
   pragma Assert (Y.all = 10); --  Y can be accessed
   Y.all := 11;                --  both for reading and writing
   pragma Assert (X.all = 11); --  but X cannot, or we would have an alias
end Test;
```

```text
 error: dereference from "X" is not readable
--> test.adb:9:21
    9 |       pragma Assert (X.all = 11); --  but X cannot, or we would have an alias
      |                      ~~^~~
      + object was moved at line 6 [E0010]
    6 |       Y := X;                     --  ownership of X is transferred to Y
      |            ^
      + launch "gnatprove --explain=E0010" for more information
```

Use after free is a proof failure, not a compile error: `Unchecked_Deallocation` sets its argument to `null`, so a later dereference is a failed null check. **(sketch; message text as GNATprove prints it for null dereferences in `ug__ownership_transfer_at_call/test.out`)**

```ada
Free (Y);
Y.all := 12;   --  medium: pointer dereference check might fail
```

In plain Ada (outside SPARK) the same code raises `Constraint_Error` at run time for the null; copying `Y` to another variable before freeing and using the copy would be erroneous (undefined), which SPARK rules out because the copy is a move.

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| **Ownership as a proof device, not only a safety device**: forbid aliasing of mutable data so the verifier can model pointers as values | First-order verification conditions, no separation logic, no heap model; proofs about pointer code look like proofs about records | No cycles or shared mutable structure without library escape hatches; a pure functional language gets the same simplification by having no mutation |
| **Infer move/borrow/observe from the kind of reference type** instead of lifetime annotations | Near-zero annotation burden; errors name the move or borrow site | Less expressive than lifetimes (no returning borrows of non-first parameters, no conditional borrows) |
| **Leak freedom as a proof obligation** at assignment, end of scope and deallocation, extended to arbitrary resources via a "needs reclamation" predicate | Deterministic, GC-free resource safety that the prover checks, including files and sockets | Explicit `Close`/`Free` calls; error paths must reclaim too |
| **A library of verified aliasing models** (explicit memory map with footprints, RC with weak handles, poisoned values for partial moves) layered on a strict core | Graphs and caches without giving up the strict default | Users must choose a model and write footprint contracts |
| **Stack-first values, including runtime-sized arrays and results returned on a secondary stack** | Most programs need no heap at all | A second stack to size; no analysis of its exhaustion |
| **Prophecy annotations (`At_End_Borrow`) for specifying in-place mutation through borrows** | Contracts for traversal functions and loops over borrowed structures | Another concept for users; only needed where borrows exist |
| **No closures** | Nothing to capture, nothing to free | Rules out closure serialization and higher-order Layers; the target needs the opposite |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- **The SPARK assignment brief** (`/tmp/design-language-memory/ASSIGNMENTS.md`, `## spark`) lists "storage pools and subpools (user allocators)" and "controlled types (RAII)" under SPARK memory. Both are Ada features that SPARK *excludes* (SPARK RM 3.10: "User-defined storage pools are not in SPARK"; UG: "The use of controlled types is not permitted"). They are described here as Ada facilities behind `SPARK_Mode => Off`.
- **The same brief** cites "Recursive data structures in SPARK" / "Borrowing Safe Pointers from Rust in SPARK" (CAV 2020) as one item. They are two papers: Dross and Kanig, "Recursive Data Structures in SPARK", CAV 2020; and Jaloyan, Moy and Paskevich, "Borrowing Safe Pointers from Rust in SPARK", arXiv 1805.05576 (2018). A third, Maalej, Taft and Moy, "Safe Dynamic Memory Management in Ada and SPARK" (Ada-Europe 2018), is the language-design paper.
- **AdaCore's white paper "Memory Safety in Ada, SPARK, and Rust"** (2024) says SPARK "avoids [use after free] by not supporting dynamic memory allocation and deallocation in its safe subset" and that "The language design forbids the use of null pointers". The SPARK User's Guide contradicts both: SPARK supports allocation and `Unchecked_Deallocation` under ownership, and null pointers exist (null dereference is a proof obligation). This page follows the User's Guide.
- **AdaCore's adoption guidance** (`docs/guidance/main.rst`, based on SPARK Pro 19) says "pointers to the stack are not allowed". The current UG allows `'Access` on aliased local variables for general access-to-variable types (a move of the local's ownership) and for anonymous access types (borrow/observe).
- **The CAV 2020 paper** describes access objects in the proof model as carrying an address used for comparison; the current developer guide says access values are modelled "without addresses".
- **`memory-concepts.md` §12.10** presents Prusti, Creusot, RustHornBelt, Verus and Aeneas as the examples of ownership helping a prover. Not a contradiction, but an omission: SPARK has used ownership for exactly that purpose in an industrial tool since SPARK Pro 20.1 (2020), with an explicit statement that it avoids a heap model, and its CAV 2020 paper compares itself with Prusti and RustHorn.
- **The SPARK RM's own introduction** lists "Raising and handling of exceptions is not currently permitted" as a principal restriction; its chapter 11 and the UG allow handlers and `Exceptional_Cases`. Noted on [type-system](type-system.md#what-spark-removes-from-ada).

## Sources

All read 2026-12-20 unless noted.

- SPARK repository, shallow clone of https://github.com/AdaCore/spark2014 at commit `a9c89d7` (2026-12-18):
  - UG `docs/ug/en/source/access.rst` (full: ownership table, moving, observing, borrowing, deallocation, traversal functions, `'Access` cases, subprogram pointers, pointer equality); `language_restrictions.rst` (full: excluded features, data initialization policy, memory ownership policy, absence of interferences); `spark_libraries.rst` lines 406–1365 (formal containers including trees, pointers library: static allocation, explicit reclamation, auto-reclaimed, poisoned, handles); `subprogram_contracts.rst` (exceptional contracts and initialization on exceptional exit, program exit, structural variants); `concurrency.rst`; `specification_features.rst` (ghost code removal, assertion levels).
  - UG appendix `additional_annotate_pragmas.rst` (At_End_Borrow, Ownership annotation, Higher_Order_Specialization, Handler); `how_to_use_gnatprove_in_a_team.rst` (assumptions list); `usage_scenarios.rst` ("Dealing with Storage_Error", portability).
  - SPARK RM `docs/lrm/source/declarations-and-types.rst` §3.10 Access Types (ownership rationale, paths, markers, storage pools exclusion); `introduction.rst` (principal restrictions).
  - Developer guide `docs/develguide/ownership_checking.rst` (borrow checker phase), `translation_why3.rst` lines 2030–2120 (value-based representation of access values, WhyML record).
  - Explain codes `share/spark/explain_codes/E0010.md`, `E0020.md`, `E0021.md`.
  - Test suite: `ug__access1`, `ug__access4`, `ug__access5`, `ug__access6`, `ug__ownership_transfer`, `ug__ownership_borrowing`, `ug__ownership_observing`, `ug__ownership_transfer_at_call`, `ug__ownership_annotations` (`text_io.ads`, `simple_ownership.adb`), `ug__pointers_auto_reclaimed`, `ug__pointers_static_allocation`, `ug__exceptions`, `gnat-519_finally`, `799__finally_proof`, `130__flow_exception` (`reclaim_raise_*`).
- SPARK 26 and 27 release notes: https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/index.html (finally, leak checks in ghost code, overlays, access-type conversions in SPARKlib, trees).
- Dross & Kanig, "Recursive Data Structures in SPARK", CAV 2020: https://pmc.ncbi.nlm.nih.gov/articles/PMC7363197/ (model, borrow relation, pledges, limitations, comparison with Prusti/RustHorn/Frama-C/VerCors).
- Jaloyan, Moy, Paskevich, "Borrowing Safe Pointers from Rust in SPARK", arXiv 1805.05576: https://arxiv.org/abs/1805.05576 (abstract only).
- Maalej, Taft, Moy, "Safe Dynamic Memory Management in Ada and SPARK", Ada-Europe 2018: https://link.springer.com/chapter/10.1007/978-3-319-92432-8_3 (record only).
- AdaCore, "Memory Safety in Ada, SPARK, and Rust" (tech paper, 2024): https://www.adacore.com/uploads/papers/Memory-Safety-in-Ada-SPARK-and-Rust-V3.pdf (read in full via text extraction; source of the contradicted claims above and of the stack-first quote).
- learn.adacore.com, Advanced Ada, "Access Types" and "Anonymous Access Types" (pool-specific vs general access, accessibility levels and `Program_Error` from dynamic checks; the latter via search summary): https://learn.adacore.com/courses/advanced-ada/parts/resource_management/access_types.html, https://learn.adacore.com/courses/advanced-ada/parts/resource_management/anonymous_access_types.html
- Chapman, "Doubling the Performance of SPARKNaCl (again...)", 2021: https://www.adacore.com/blog/doubling-the-performance-of-sparknacl-again
- Not verified: Ada RM text for subpools (13.11.4), pool finalization (13.11) and accessibility (3.10.2); ada-auth.org timed out on 2026-12-20. Statements about them come from general knowledge and the learn.adacore.com summaries.
