# SPARK (and Ada): metaprogramming

Ada and SPARK have almost no metaprogramming. There are no macros, no quotation, no compile-time execution of user code beyond static expressions, no type-level computation, no derivation of new types from old, and no runtime reflection beyond a handful of attributes (`'Image`, `'Size`, `'First`, `'Last`, `'Tag`, `'Valid`). Abstraction is done with **generics** (explicitly instantiated, verified per instance in SPARK) and **aspects** (declarative annotations on declarations, which is how all of SPARK's contracts are written). Higher-order code exists through access-to-subprogram values with contracts; in SPARK such values may not touch global state except under two special annotations. The contrast with the target language's six goals is stark, and the page ends with the scorecard.

Back to [overview](overview.md).

**(real)** marks code copied from the SPARK User's Guide (UG) or the GNATprove test suite in `AdaCore/spark2014`; **(sketch)** marks code written for this page.

---

## 1. Type-level computation

None. Types cannot be computed from values or from other types. The nearest things are static expressions (computed by the compiler) used as bounds, and discriminants that fix a record's shape when an object is created ([type-system](type-system.md#discriminated-and-variant-records)).

```ada
Max : constant := 2**10;                         --  static named number
type Buffer is array (1 .. Max) of Byte;         --  bound computed at compile time
```

**(sketch)**

## 2. Derived structural types

None in the TypeScript sense (`Partial<T>`, `Pick<T, K>`, mapped types). Ada's "derived types" are nominal copies (`type T2 is new T1`), not structural transformations. Generic packages can produce families of types from parameters, but only by instantiation, not by inspecting a type's fields.

## 3. Generics

Generic units take formal types (`type T is private`, `type T is range <>`, `type T (<>) is limited private`), formal objects, formal subprograms and formal packages. SPARK adds **ghost generic formals**, so a generic can be specified against ghost models passed in at instantiation. **(real, UG "Ghost Generic Formal Parameters")**

```ada
generic
   type T is private with Ghost;
   Var_Input  : T with Ghost;
   Var_Output : in out T with Ghost;
   with function F return T with Ghost;
   with procedure P (X : in out T) with Ghost;
   with package Pack is new Gen with Ghost;
package My_Generic with
  SPARK_Mode
is
```

SPARKlib's containers are generics instantiated with an element type and, for proofs, with an equality and models. Verification happens only per instance: "Generic code is not analyzed directly. Doing so would require lengthy contracts on generic parameters" (UG "Language Restrictions").

## 4. Aspects and attributes

Aspects attach properties to declarations with `with Name => Value`. Ada defines many (`Pre`, `Post`, `Type_Invariant`, `Size`, `Convention`, `Import`); GNAT and SPARK add more (`Global`, `Depends`, `Ghost`, `Contract_Cases`, `Relaxed_Initialization`, `Side_Effects`, `Annotate`). They are a fixed vocabulary interpreted by the compiler and the prover, not user-definable.

```ada
procedure Add_To_Total (Incr : in Integer) with
  Pre     => Incr >= 0 and then Total in 0 .. Integer'Last - Incr,
  Post    => Total = Total'Old + Incr,
  Global  => (In_Out => Total),
  Depends => (Total =>+ Incr);
```

**(real, UG, combined from "Subprogram Contracts")**

`pragma Annotate (GNATprove, ...)` is the open-ended channel: a tool-specific annotation whose first argument names the consumer. SPARK uses it for justifications, ownership on private types, `At_End_Borrow`, `Automatic_Instantiation`, `Higher_Order_Specialization`, `Handler`, `Inline_For_Proof`, `Logical_Equal`, `Iterable_For_Proof`, `Hide_Info`. It is the extension point other tools could use, but it carries strings and names, not code.

Attributes (`X'First`, `T'Image (V)`, `X'Old`, `F'Result`, `A'Loop_Entry`, `X'At (L)`) are built-in functions on entities; again a fixed set.

## 5. Compile-time execution

Only static expressions (arithmetic, comparisons and some attributes on static values) are evaluated by the compiler. There is no `comptime`, `constexpr` function or user code run at build time. GNATprove does evaluate expression functions symbolically for proof, and unrolls small loops, but that is proof, not code generation.

## 6. Macros, quoting, staging

None. Ada has no preprocessor in the language (GNAT has a `gnatprep` preprocessor outside the language). Code generators are external: RecordFlux generates SPARK from message specifications; AdaCore's tools (GNATtest) generate harnesses; Libadalang (an AdaCore library) parses and analyses Ada for tool writers.

## 7. Runtime type and code reflection

| Capability | Ada | In SPARK |
| --- | --- | --- |
| Value to text | `T'Image (V)`, `V'Image` (Ada 2022 for all types), user-defined `Put_Image` | Allowed; the `'Image` of non-scalar types depends on `Put_Image` |
| Scalar bounds | `T'First`, `T'Last`, `T'Range`, `T'Size` | Allowed; `Size` known to the prover only for scalars unless a representation clause fixes it |
| Validity | `X'Valid`, `X'Valid_Scalars` | Assumed `True` except for `Potentially_Invalid` objects |
| Dynamic type | `X'Tag`, `Ada.Tags.External_Tag` | Allowed with restrictions on class-wide types |
| Streams | `T'Write`, `T'Read`, `T'Output`, `T'Input` | **Not in SPARK** (SPARK RM 13.13) |
| Field enumeration, type structure | None | None |
| Code as data | None | None |

There is no way for a program to enumerate a record's fields, obtain its own syntax tree, or inspect a subprogram's body.

## 8. Derivation

No deriving mechanism. Equality, `'Image`, and stream attributes are predefined per type and can be overridden; anything else (JSON codecs, hashing) is hand-written or generated by an external tool.

## Higher-order code

Access-to-subprogram types give function values without closures. In SPARK a designated subprogram "cannot currently have global inputs or outputs" (UG "Pointer Support"), so a local function that reads an enclosing variable cannot be passed. Contracts may be attached to the access type (Ada 2022), and GNATprove checks at each `'Access` that the target's contract refines the type's: "precondition of target might not be strong enough to imply precondition of source". **(real, UG "Contracts for Subprogram Pointers")**

```ada
type Update_Proc is not null access procedure (X : in out Natural) with
  Pre  => In_Range (X),
  Post => Relation (X'Old, X);
```

`Higher_Order_Specialization` lifts the no-globals rule per call: the callee is re-analysed for each actual function, so a local function that reads a parameter of its parent can be passed. **(real, UG "Annotation for Handling Specially Higher Order Functions")**

```ada
function Map
  (A : Nat_Array;
   F : not null access function (N : Natural) return Natural)
   return Nat_Array
with
  Annotate => (GNATprove, Higher_Order_Specialization),
  Post => Map'Result'First = A'First and Map'Result'Last = A'Last
    and (for all I in A'Range => Map'Result (I) = F (A (I)));

function Divide_All (A : Nat_Array; N : Natural) return Nat_Array is
   function Divide (E : Natural) return Natural is
     (E / N)
   with Pre => N /= 0;
begin
   return Map (A, Divide'Access);
end Divide_All;
```

SPARKlib's "Higher Order Function Library" (`Map`, `Fold`, `Sum`, `Count`) is built on this annotation, with automatically instantiated lemmas.

## 9. DSL support

None in the language. DSLs live outside and generate SPARK (RecordFlux for binary protocols; model-based tools such as QGen for Simulink, not researched here). The SPARK "aspect language" (contracts, ghost code, quantified expressions) is itself the main embedded specification language.

## Scorecard

| Goal | SPARK | Why |
| --- | --- | --- |
| Dependent types | **None** | Discriminants and array bounds give value-indexed shapes; no types computed from values |
| Mapped types | **None** | No type-level iteration over fields |
| Runtime type reflection | **None to Partial** | `'Image`, `'Tag`, bounds and sizes; no field enumeration; streams excluded from SPARK |
| Runtime code reflection | **None** | No ASTs, no quotation |
| Literal types | **None** | Enumerations and static predicates as a nominal substitute |
| Derived structural types | **None** | Derived types are nominal copies; no deriving |

## What to take (options)

- **Aspects as the single place for contracts and properties** on a declaration, with a tool-namespaced escape (`Annotate => (GNATprove, ...)`) for tool-specific facts. Cost: a fixed vocabulary; new aspects need compiler changes.
- **Ghost generic formals**: parameterising a library by the *models* used to specify it, not only by the types used to implement it.
- **Specialisation of higher-order functions per call for proof**, as a fallback when effect-polymorphic specifications are too hard.

## What to leave (options)

- Everything else on this page as a model: SPARK shows what verification looks like when the language deliberately has no metaprogramming. The target's goals (derivation, reflection, comptime, DSLs) push the other way, and SPARK offers no evidence about how to verify such features.

## Questions it raises

- SPARK's lack of macros and reflection is part of why its proofs are tractable: everything the prover sees is written by the user. How does the target keep generated code (derived codecs, comptime expansions) equally visible to its prover and to its reports?

## Sources

All read 2026-12-20.

- UG source (`AdaCore/spark2014`, `docs/ug/en/`): `source/language_restrictions.rst` (generics), `source/specification_features.rst` (ghost generic formals, expression functions), `source/access.rst` (subprogram pointers, contracts on access-to-subprogram types), `appendix/additional_annotate_pragmas.rst` (Higher_Order_Specialization, Handler, the list of annotations), `source/spark_libraries.rst` (Higher Order Function Library headings).
- SPARK RM `docs/lrm/source/representation-issues.rst` (13.13 streams), `the-standard-library.rst` (A.12).
- RecordFlux: AdaCore blog https://www.adacore.com/blog/the-end-of-binary-protocol-parser-vulnerabilities and User's Guide https://docs.adacore.com/live/wave/recordflux/pdf/recordflux_ug/user_guide.pdf (via web search summary; not opened).
- Ada 2022 features named here (`'Image` for all types, `Put_Image`, contracts on access-to-subprogram types) are from the UG's "Supported in Ada 2022" markers and general knowledge; the Ada RM was not reachable on 2026-12-20.
