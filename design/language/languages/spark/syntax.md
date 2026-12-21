# SPARK (and Ada): syntax

Describes Ada 2022 (ISO/IEC 8652:2023) as compiled by GNAT, then the SPARK additions as of the SPARK 26 release and the SPARK 27 development line (repository `AdaCore/spark2014` at commit `a9c89d7`, 2026-12-18).
Checked against the [Ada 2022 Reference Manual](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-TTL.html) (Annex P is the collected grammar), the SPARK Reference Manual and SPARK User's Guide sources in the SPARK repository, and the [GNAT Reference Manual, "GNAT language extensions"](https://docs.adacore.com/gnat_rm-docs/html/gnat_rm/gnat_rm/gnat_language_extensions.html).

Part I covers Ada, which every SPARK program is. Part II covers what SPARK removes and adds. Blocks are labelled **(real)** when copied from the Ada RM, the SPARK User's Guide (UG), the SPARK RM or the GNATprove test suite, and **(sketch)** when composed for this page from documented forms; nothing here was compiled. "(unverified)" marks a form not checked against a reference on 2026-12-20. Version tags: "Ada 95", "Ada 2005", "Ada 2012", "Ada 2022" for the standard that introduced a form; "GNAT extension" for forms behind `pragma Extensions_Allowed`; "SPARK 26/27" for SPARK releases.

See also: [overview](overview.md) for the tour, [type-system](type-system.md), [effects](effects.md), [verification](verification.md), [memory](memory.md).

---

## Part I: Ada 2022

### 1. Lexical structure

```ada
--  A comment runs from "--" to the end of the line. There are no block comments.
--  GNAT style puts two spaces after "--". There is no doc-comment syntax in the
--  language; GNATdoc reads the comment directly after (or before) a declaration.

X : Integer := 0;   --  trailing comment
```

Identifiers: a letter followed by letters, digits and single underscores; no leading, trailing or doubled underscore; **case-insensitive** (`Total`, `TOTAL` and `total` are one name). Ada 2005 allows non-ASCII letters (GNAT: `-gnatW8` for UTF-8 source). Conventional style is `Mixed_Case_With_Underscores` for names and lower case for reserved words.

```ada
Max_Count  : constant := 100;      --  OK
Résumé     : String := "...";      --  OK since Ada 2005 (UTF-8 source)
_Hidden    : Integer;              --  illegal: leading underscore
Two__Under : Integer;              --  illegal: doubled underscore
```

Layout: free-form. Whitespace and line breaks are insignificant; every declaration and statement ends with `;`. Constructs close with `end` plus, usually, the construct keyword or name: `end if;`, `end loop;`, `end case;`, `end record;`, `end Proc_Name;`, `end Pkg_Name;`.

Reserved words, the complete Ada 2022 list (RM 2.9, 74 words; case-insensitive) **(real)**:

```text
abort      abs        abstract   accept     access     aliased    all        and
array      at         begin      body       case       constant   declare    delay
delta      digits     do         else       elsif      end        entry      exception
exit       for        function   generic    goto       if         in         interface
is         limited    loop       mod        new        not        null       of
or         others     out        overriding package    parallel   pragma     private
procedure  protected  raise      range      record     rem        renames    requeue
return     reverse    select     separate   some       subtype    synchronized tagged
task       terminate  then       type       until      use        when       while
with       xor
```

Added over time: `abstract aliased protected requeue tagged until` (Ada 95), `interface overriding synchronized` (Ada 2005), `some` (Ada 2012), `parallel` (Ada 2022). There are no contextual keywords: aspect names (`Pre`, `Global`), pragma names (`Assert`) and attribute names (`First`, `Old`) are ordinary identifiers interpreted in context. Five reserved words double as attribute designators: `X'Access`, `T'Delta`, `T'Digits`, `A'Range`, `T'Mod`.

Delimiters (RM 2.2):

```text
single:   &  '  (  )  *  +  ,  -  .  /  :  ;  <  =  >  @  [  ]  |
compound: =>  ..  **  :=  /=  >=  <=  <<  >>  <>
```

`@` (target name) and `[ ]` (aggregates) are Ada 2022.

### 2. Literals

```ada
--  Integers: decimal, with "_" separators; based literals in bases 2..16
1_000_000
2#1010_1010#          --  binary 170
8#777#                --  octal
16#FF#                --  hex, case-insensitive digits
1E6                   --  an integer literal may have a non-negative exponent

--  Reals: a literal with a point
3.141_592_6
1.0E-6
16#F.FF#E+2           --  based real literal

--  No suffixes: literals are "universal" and take their type from context
X : Long_Long_Integer := 10;    --  no "10L"
D : Duration          := 0.5;   --  Duration is a fixed-point type (seconds)
```

```ada
--  Characters and strings
C  : Character := 'A';
Q  : Character := ''';                  --  a quote character
S  : String    := "He said ""hi""";     --  "" inside a string is one quote; there are no escapes
NL : String    := "line 1" & ASCII.LF & "line 2";   --  no multi-line literals: concatenate
W  : Wide_Wide_String := "λ";           --  32-bit characters

--  Interpolation (GNAT extension, curated set, Extensions_Allowed (On)):
Put_Line (f"The name is {Name} and the sum is {X + Y}.");   --  (real, GNAT RM)
```

```ada
--  Booleans and null
B : Boolean := True;                   --  True/False are enumeration literals of Boolean
P : Int_Ptr := null;                   --  null access value
type Empty is null record;             --  record with no components ("unit")
```

Aggregates are the collection and record literals:

```ada
Pt  : Point     := (X => 1, Y => 2);             --  named record aggregate
Pt2 : Point     := (1, 2);                       --  positional
V   : Vec (1 .. 5) := (others => 0);             --  all components
V2  : Vec (1 .. 5) := (1 .. 3 => 1, others => 0);
V3  : Vec       := [1, 2, 3];                    --  square brackets (Ada 2022)
E   : Vec       := [];                           --  empty array aggregate (Ada 2022)
Sq  : Vec       := [for I in 1 .. 10 => I * I];  --  iterated component association (Ada 2022)
M   : Matrix    := ((1, 0), (0, 1));             --  nested, for a 2-D array
P2  : Point     := (Pt with delta Y => 5);       --  delta aggregate (Ada 2022): copy with change
A2  : Vec       := (V with delta 2 => 9);        --  delta aggregate on an array
C3  : Colored_Point := (Pt with Color => Red);   --  extension aggregate (tagged types)
C4  : Child     := (Parent_Obj with null record);
```

```ada
--  Container aggregates (Ada 2022), for types with the Aggregate aspect  (real, RM 4.3.5)
S := [1, 2];
M := [12 => "house", 14 => "beige"];
V := [1 => "this", 2 => "is", 3 => "a", 4 => "test"];
```

```ada
--  Ranges are not values, but appear in declarations, loops, memberships, slices
1 .. 10        A'Range        Integer range 1 .. 10        A (2 .. 4)   --  slice
```

User-defined literals (Ada 2022): a type opts in to integer, real or string literals with aspects. **(sketch)**

```ada
type Big is private with Integer_Literal => From_String;   --  From_String (S : String) return Big
X : Big := 123_456_789_012_345_678_901;
```

None: regex, byte-string, duration-unit, symbol/atom literals. Durations are written as `Duration` values or with `Ada.Real_Time.Milliseconds (10)`.

### 3. Bindings and declarations

```ada
X     : Integer;                    --  variable, uninitialised (Ada does not check reads; SPARK does)
Y     : Integer := 42;              --  variable with initial value
A, B  : Float := 0.0;               --  several at once (each gets its own copy of the initialiser)
K     : constant Integer := 10;     --  constant (may be computed at run time)
Pi    : constant := 3.141_59;       --  named number: universal, static, no type
Big   : constant := 2**64;          --  named numbers may exceed any machine type
R     : Integer renames Y;          --  renaming: an alias for an existing object
Obj   : aliased Integer := 0;       --  may be designated by 'Access
Arr   : Vec (1 .. N);               --  size known only at run time: still on the stack
```

Declarations live in declarative parts: before `begin` of a subprogram, block, package body, or in a package spec. A `declare` block opens a nested scope:

```ada
declare
   Tmp : constant Integer := X;     --  visible only in this block
begin
   X := Y;
   Y := Tmp;
end;
```

```ada
--  Declare expression (Ada 2022): local constants inside an expression
Post => (declare Old_Len : constant Natural := V'Old'Length;
         begin Length (V) = Old_Len + 1)
```

Scoping is lexical; an inner declaration hides an outer one of the same name (the outer one stays reachable by expanded name, e.g. `Outer_Proc.X`). Overloading is allowed for subprograms and enumeration literals, resolved by parameter and result types. There is no destructuring of records or tuples. `constant` objects of a by-reference type are read-only views.

GNAT extension (curated): declarations directly among statements, without a `declare` block. **(real, GNAT RM)**

```ada
Squared : constant Integer := X**2;
```

### 4. Functions

Two kinds of subprogram: `procedure` (no result, called as a statement) and `function` (returns a value, called in expressions).

```ada
procedure Swap (A, B : in out Integer);              --  declaration (spec)

procedure Swap (A, B : in out Integer) is            --  body
   T : constant Integer := A;
begin
   A := B;
   B := T;
end Swap;

function Max (A, B : Integer) return Integer is
begin
   if A > B then
      return A;
   else
      return B;
   end if;
end Max;

function Square (X : Integer) return Integer is (X * X);   --  expression function (Ada 2012)
procedure Do_Nothing (X : Integer) is null;               --  null procedure (Ada 2005)
```

Parameter modes:

```ada
procedure P (A : Integer;            --  "in" (default): read-only
             B : in Integer;         --  same, explicit
             C : out Integer;        --  write; value on entry is undefined (SPARK: must be set)
             D : in out Integer;     --  read and write
             E : access Integer;     --  anonymous access parameter
             F : aliased in out T);  --  explicitly aliased parameter (Ada 2012)
```

Defaults and named association:

```ada
procedure Put (Item : String; Width : Natural := 0; Pad : Character := ' ');
Put ("x");                                --  defaults used
Put ("x", Pad => '.');                    --  named association after positional
Put (Width => 3, Item => "x");            --  any order when all named
```

Return forms:

```ada
return X + 1;                             --  simple return
return;                                   --  from a procedure
return Result : Buffer (1 .. N) do        --  extended return (Ada 2005): build in place
   Result := (others => 0);
end return;
```

Operators are functions with quoted names and can be overloaded (not invented; see §9):

```ada
function "+" (L, R : Vector) return Vector;
function "=" (L, R : Key) return Boolean;          --  "/=" follows automatically
V3 := "+" (V1, V2);                                --  prefix call of an operator
V3 := V1 + V2;                                     --  infix
```

Subprogram values are access-to-subprogram types; there are no lambdas or closures:

```ada
type Int_Fn is access function (X : Integer) return Integer;
function Twice (X : Integer) return Integer is (2 * X);
F : Int_Fn := Twice'Access;
Y : Integer := F (3);                              --  implicit dereference; F.all (3) also works

procedure Apply (G : not null access function (X : Integer) return Integer);  --  anonymous type
```

Nested subprograms may read and write the enclosing subprogram's locals (no closure is created; they cannot escape the frame). Other forms:

```ada
procedure Fatal (Msg : String) with No_Return;     --  never returns normally
overriding procedure Draw (S : Circle);            --  overriding indicator (Ada 2005)
not overriding procedure Init (S : in out Circle);
procedure Draw (S : Shape) is abstract;            --  abstract primitive of an abstract type
procedure Process (Data : T) is separate;          --  body in a separate file (subunit)
Obj.Draw;                                          --  prefixed (dot) call on a tagged object (Ada 2005)
V.Add_Element (42);                                --  dot call on an untagged type (GNAT extension, curated)
```

None: partial application, pipelines, variadic parameters (except importing C variadics, §16), implicit parameters. Recursion and mutual recursion need no special form (a forward declaration allows mutual recursion).

### 5. Types

Annotations go after the name: `Name : Type`. Every type is nominal; two type declarations with the same structure are different types.

```ada
--  Integer types
type Small    is range -128 .. 127;                  --  signed, compiler picks representation
type Byte     is mod 2**8;                           --  modular: wraps around
type Count    is new Natural;                        --  derived type: a distinct copy
subtype Index is Integer range 1 .. 10;              --  same type, constrained
--  Predefined: Integer, Natural, Positive, Long_Integer, Long_Long_Integer, Short_Integer, ...

--  Real types
type Temp     is digits 6 range -273.15 .. 1.0E6;   --  floating point, 6 decimal digits
type Volts    is delta 0.125 range 0.0 .. 255.0;    --  ordinary fixed point
type Money    is delta 0.01 digits 14;               --  decimal fixed point
--  Predefined: Float, Long_Float, Long_Long_Float, Duration

--  Enumeration types
type Color    is (Red, Green, Blue);
type Hex_Char is ('0', '1', '2', '3');               --  character literals as enumerators
subtype Warm  is Color range Red .. Green;
--  Predefined: Boolean, Character, Wide_Character, Wide_Wide_Character
```

```ada
--  Arrays
type Vec    is array (Positive range <>) of Integer;     --  unconstrained: bounds per object
type Grid   is array (1 .. 8, 1 .. 8) of Boolean;        --  constrained, two-dimensional
type Counts is array (Color) of Natural;                 --  indexed by an enumeration
subtype Vec10 is Vec (1 .. 10);
--  String is array (Positive range <>) of Character

--  Records
type Point is record
   X, Y : Integer := 0;                                  --  default values
end record;

--  Discriminated and variant records (the sum type)
type Shape_Kind is (Circle, Rect);
type Shape (Kind : Shape_Kind := Circle) is record
   case Kind is
      when Circle => Radius : Float;
      when Rect   => W, H   : Float;
   end case;
end record;
type Buffer (Size : Natural) is record
   Data : String (1 .. Size);                             --  discriminant sizes a component
end record;
```

```ada
--  Access (pointer) types; see §12
type Int_Ptr    is access Integer;                 --  pool-specific
type Int_Ref    is access all Integer;             --  general: may point at aliased objects
type Int_CRef   is access constant Integer;        --  read-only
type Node_Ptr   is not null access Node;           --  null excluded

--  Private and limited types (in a package spec; full view in the private part)
type Stack is private;
type File  is limited private;                     --  no assignment, no predefined "="
type T (<>) is private;                            --  unknown discriminants: must be initialised

--  Incomplete type, for recursive structures
type Node;
type Node_Ptr2 is access Node;
type Node is record
   Value : Integer;
   Next  : Node_Ptr2;
end record;
```

```ada
--  Function types: access-to-subprogram types
type Callback is access procedure (Code : Integer);
type Pred     is not null access function (X : Integer) return Boolean;

--  Class-wide types: T'Class covers T and all its descendants
procedure Show (S : Shape_Root'Class);             --  dispatching on the tag at run time
```

Constraints and refinements on subtypes:

```ada
subtype Percent is Integer range 0 .. 100;
subtype Even    is Integer with Dynamic_Predicate => Even mod 2 = 0;      --  Ada 2012
subtype Vowel   is Character with Static_Predicate => Vowel in 'a' | 'e' | 'i' | 'o' | 'u';
type Pos_Float  is new Float range 0.0 .. Float'Last;
type Safe       is new Integer with Default_Value => 0;                   --  Ada 2012
```

Generics (parametric polymorphism) are explicit and instantiated by `new`; see §6 and §14. Not in Ada: union and intersection types, literal types, structural types, optional types (use a discriminated record or `null` access), kinds, type-level operators, type inference for declarations.

### 6. Data type declarations

Records, enumerations and variant records are in §5. Packages are the module and abstraction unit:

```ada
package Stacks is
   type Stack is private;                           --  abstract data type
   Empty_Stack : constant Stack;                    --  deferred constant
   procedure Push (S : in out Stack; X : Integer);
   function  Top  (S : Stack) return Integer;
private
   type Int_Array is array (1 .. 100) of Integer;
   type Stack is record
      Data : Int_Array;
      Last : Natural := 0;
   end record;
   Empty_Stack : constant Stack := (Data => (others => 0), Last => 0);
end Stacks;
```

Tagged types (classes) and type extension:

```ada
type Shape_Root is abstract tagged record          --  abstract: no objects of this type
   X, Y : Float;
end record;
function Area (S : Shape_Root) return Float is abstract;   --  primitive operation

type Circle is new Shape_Root with record           --  single inheritance by extension
   R : Float;
end record;
overriding function Area (C : Circle) return Float is (3.14159 * C.R ** 2);

type Plain is new Shape_Root with null record;      --  extension with no new components
type Sealed is tagged private;                       --  private tagged type
```

Interfaces (Ada 2005): multiple inheritance of specifications only.

```ada
type Printable is interface;
procedure Print (P : Printable) is abstract;
type Comparable is limited interface;
type Sync_Q is synchronized interface;              --  implementable by tasks/protected types
type Item is new Shape_Root and Printable with record
   Label : String (1 .. 8);
end record;
```

Generic units (the type-class/trait analogue, checked per instantiation):

```ada
generic
   type Element is private;                         --  any definite type with assignment and "="
   type Index is (<>);                              --  any discrete type
   type Arr is array (Index range <>) of Element;   --  formal array type
   with function "<" (L, R : Element) return Boolean is <>;   --  defaults to the visible "<"
procedure Generic_Sort (A : in out Arr);

procedure Sort_Ints is new Generic_Sort (Integer, Positive, Vec);   --  instantiation
```

Formal type forms (RM 12.5):

```ada
type T is private;                 --  definite, assignable
type T is limited private;         --  definite, maybe not assignable
type T (<>) is private;            --  possibly indefinite (e.g. String)
type T is tagged private;          --  tagged
type T is new Parent with private; --  derived from Parent
type T is (<>);                    --  discrete
type T is range <>;                --  signed integer
type T is mod <>;                  --  modular
type T is digits <>;               --  floating point
type T is delta <>;                --  ordinary fixed point
type T is delta <> digits <>;      --  decimal fixed point
type T is access Element;          --  access type
type T is interface;               --  interface
type T;                            --  formal incomplete type (Ada 2012)
with package P is new Gen (<>);    --  formal package
with procedure Visit (X : T);      --  formal subprogram
with function Copy (Item : T) return T is (Item);   --  default expression (GNAT extension, curated)
Size : Positive;                   --  formal object (in mode)
Ctr  : in out Natural;             --  formal object (in out mode)
```

Tasks and protected types are data types too (§11). No deriving mechanism: equality, `'Image` and stream attributes are predefined per type and overridable.

### 7. Patterns

Ada has no pattern matching with bindings. The forms that select on values are `case` choices, membership tests and exception choices.

```ada
case C is
   when Red             => ...;          --  literal
   when Green | Blue    => ...;          --  alternatives
end case;                                --  must cover every value: no implicit default

case N is
   when 0               => ...;
   when 1 .. 9          => ...;          --  range
   when Even_Small      => ...;          --  a static subtype (with a static predicate)
   when others          => ...;          --  wildcard
end case;
```

```ada
if X in 1 .. 5 | 10 | Lo .. Hi then ...;      --  membership with several choices (Ada 2012)
if X not in Percent then ...;                 --  subtype membership: checks range and predicate
if S in Circle'Class then ...;                --  type test on a tagged object
if P = null then ...;
```

Variant record fields are selected after the discriminant is checked (`if S.Kind = Rect then ... S.W ...`); reading a field of the wrong variant raises `Constraint_Error` in Ada and is a proof obligation in SPARK.

GNAT extension (experimental, `Extensions_Allowed (All_Extensions)`): case pattern matching on composite selectors with bindings. **(real, GNAT RM)**

```ada
case X is
   when (F1 => Positive is Abc, F2 => Positive) =>
      ...                                        --  Abc is bound to X.F1
```

None in Ada: wildcards inside structures, tuple/list patterns, guards, view patterns.

### 8. Expressions and control flow

```ada
if X > 0 then
   ...
elsif X = 0 then
   ...
else
   ...
end if;

case Day is
   when Mon .. Fri => Work;
   when Sat | Sun  => Rest;
end case;
```

Loops:

```ada
loop                                   --  infinite loop
   exit when Done;                     --  conditional exit
end loop;

while I < N loop ... end loop;

for I in 1 .. 10 loop ... end loop;
for I in reverse 1 .. 10 loop ... end loop;
for I in A'Range loop ... end loop;
for C in Color loop ... end loop;               --  every value of a discrete type
for E of A loop E := 0; end loop;               --  element iterator: E is a view of each element
for C in L.Iterate loop ... end loop;           --  cursor iterator over a container
for I in 1 .. 100 when I mod 3 = 0 loop ... end loop;   --  iterator filter (Ada 2022)

Outer :                                         --  named loop
for I in 1 .. N loop
   for J in 1 .. M loop
      exit Outer when A (I, J) = 0;             --  exits the named loop
   end loop;
end loop Outer;
```

```ada
--  Parallel loop and block (Ada 2022; not implemented by GNAT as far as this page could
--  establish, and not in SPARK)  (unverified: GNAT support)
parallel for I in Grid'Range (1) loop
   Grid (I, 1) := (for all J in Grid'Range (2) => Grid (I, J));
end loop;

parallel do
   Traverse (T.Left);
and
   Traverse (T.Right);
end do;
```

Other statements:

```ada
null;                                 --  empty statement
goto Retry;                           --  jump to a label
<<Retry>>                             --  label
return;                               --  early return
exit;                                 --  leave the innermost loop
continue;                             --  next iteration (GNAT extension, experimental)
return when Condition;                --  conditional return (GNAT extension, experimental)
```

Expressions with control flow (all Ada 2012 unless noted):

```ada
Y := (if X > 0 then X else -X);                          --  conditional expression
M := (case C is when Red => 1, when Green | Blue => 2);  --  case expression
B := (for all I in A'Range => A (I) > 0);                --  universal quantifier
B := (for some E of A => E = 0);                         --  existential quantifier
S := (declare T : constant Integer := F (X); begin T * T);   --  declare expression (Ada 2022)
X := @ + 1;                                              --  target name: "@" is the left side (Ada 2022)
Total := A'Reduce ("+", 0);                              --  reduction (Ada 2022)
F := [for J in 1 .. N => J]'Reduce ("*", 1);            --  reduction over a value sequence
Ok := Grid'Reduce ("and", True);
```

**(real, RM 4.5.10)** for the reductions. There are no comprehensions beyond iterated aggregates and value sequences, no ternary operator (the `if` expression replaces it), no do-notation, no `with`/`let-in` beyond declare expressions and blocks.

### 9. Operators

Precedence, lowest to highest (RM 4.5) **(real)**:

| Level | Operators | Notes |
| --- | --- | --- |
| 1 (lowest) | `and` `or` `xor` `and then` `or else` | Mixing different logical operators needs parentheses: `A and B or C` is illegal |
| 2 | `=` `/=` `<` `<=` `>` `>=` `in` `not in` | Non-associative: `A < B < C` is illegal |
| 3 | binary `+` `-` `&` | Left-associative; `&` is array/string concatenation |
| 4 | unary `+` `-` | `-A * B` parses as `-(A * B)` |
| 5 | `*` `/` `mod` `rem` | Left-associative; `mod` takes the divisor's sign, `rem` the dividend's |
| 6 (highest) | `**` `abs` `not` | `**` is non-associative: `A ** B ** C` is illegal; right operand is `Natural` for integers |

Grammar fragment (RM 4.4) **(real)**:

```text
simple_expression ::= [unary_adding_operator] term {binary_adding_operator term}
term              ::= factor {multiplying_operator factor}
factor            ::= primary [** primary] | abs primary | not primary
membership_choice ::= choice_simple_expression | range | subtype_mark
```

```ada
--  Short-circuit forms are control structures, not operators
if P /= null and then P.all > 0 then ...;
if Done or else Retry then ...;

--  Logical operators apply element-wise to Boolean arrays; and/or/xor/not on modular types are bitwise
Mask := Flags and 16#0F#;
```

User-defined operators: any of the operator symbols above except `and then`, `or else`, `in`, `not in` may be overloaded for new types (`function "*" (L : Matrix; R : Vector) return Vector;`). New operator symbols cannot be declared. Defining `"="` with a Boolean result implicitly defines `"/="`. `use type T;` makes a type's operators visible without making its other declarations visible.

Assignment `:=` is a statement, not an operator, and returns nothing.

### 10. Errors

```ada
Parse_Error : exception;                            --  declare an exception

raise Parse_Error;                                   --  raise
raise Parse_Error with "unexpected token";           --  raise with a message (Ada 2005)
X := (if Ok then V else raise Parse_Error);          --  raise expression (Ada 2012)
raise Error when Imported_C_Func /= 0;               --  GNAT extension (experimental)  (real, GNAT RM)
```

Handlers go at the end of any `begin ... end` frame:

```ada
begin
   Parse (Input);
exception
   when Parse_Error =>
      Put_Line ("bad input");
   when E : Constraint_Error | Program_Error =>      --  choice parameter E
      Put_Line (Ada.Exceptions.Exception_Message (E));
      raise;                                         --  re-raise the current exception
   when others =>
      null;
end;
```

Predefined exceptions: `Constraint_Error` (range, index, overflow, null, discriminant checks), `Program_Error`, `Storage_Error`, `Tasking_Error`; `Assertion_Error` (in `Ada.Assertions`) for failed contracts.

```ada
pragma Assert (X > 0);                              --  checked when assertions are enabled
pragma Assert (X > 0, "X must be positive");
pragma Assertion_Policy (Check);                    --  or Ignore; per kind: (Pre => Check, Post => Ignore)
pragma Suppress (Overflow_Check);                   --  remove a class of run-time checks
pragma Unsuppress (Range_Check);
```

```ada
--  finally (GNAT extension, experimental; usable in SPARK since SPARK 26)  (real, GNAT test gnat-519_finally)
begin
   Create (F, Name => File_Name);
   Put_Line (F, "Hello World #1");
finally
   Close (F);                                       --  runs on normal and exceptional exit
end;
```

No `Result`/`Option` sugar, no `?` operator, no checked exception lists in Ada (SPARK adds `Exceptional_Cases`, Part II §11). Cleanup in standard Ada is a controlled type's `Finalize` (§12).

### 11. Effects, async and concurrency

Ada has no effect declarations other than SPARK's (Part II) and the Ada 2022 `Global` and `Nonblocking` aspects:

```ada
--  Ada 2022 Global (RM 6.1.2): modes in / in out / out, or null, all, synchronized
procedure Log (Msg : String) with Global => in out Log_State;
function  Pure_Fn (X : Integer) return Integer with Global => null;
procedure Q with Global => (in A, B; out C);
procedure Wait with Nonblocking => False;
--  GNATprove reads SPARK's form (Part II §11), not this one  (unverified: GNAT's support for the RM 6.1.2 form)
```

Tasks (threads with their own stack):

```ada
task type Worker (Id : Positive) is                 --  task type with a discriminant
   entry Start (Job : Job_Id);                      --  rendezvous entry point
   entry Stop;
end Worker;

task body Worker is
   Current : Job_Id;
begin
   loop
      select                                        --  selective accept
         accept Start (Job : Job_Id) do
            Current := Job;                         --  runs while the caller waits
         end Start;
         Process (Current);
      or
         accept Stop;
         exit;
      or
         delay 5.0;                                 --  timeout alternative
      or
         terminate;                                 --  end when nobody can call any more
      end select;
   end loop;
end Worker;

W : Worker (Id => 1);                               --  starts when its declaring scope begins
W.Start (42);                                       --  entry call
task Logger;                                        --  single task (anonymous type)
type Worker_Ptr is access Worker;
P : Worker_Ptr := new Worker (2);                   --  dynamic task creation
```

Protected objects (monitors):

```ada
protected type Queue is
   entry Put (X : Item);                            --  blocks while the barrier is False
   entry Get (X : out Item);
   function Length return Natural;                  --  concurrent readers
   procedure Clear;                                 --  exclusive writer
private
   Data  : Item_Array (1 .. 10);
   Count : Natural := 0;
end Queue;

protected body Queue is
   entry Put (X : Item) when Count < 10 is          --  barrier
   begin
      Count := Count + 1;
      Data (Count) := X;
   end Put;
   entry Get (X : out Item) when Count > 0 is
   begin
      X := Data (1);
      Data (1 .. Count - 1) := Data (2 .. Count);
      Count := Count - 1;
   end Get;
   function Length return Natural is (Count);
   procedure Clear is begin Count := 0; end Clear;
end Queue;
```

Other tasking forms:

```ada
delay 0.5;                                          --  relative delay (Duration)
delay until Next_Time;                              --  absolute delay (Ada.Real_Time.Time)
requeue Other_Entry;                                --  move the caller to another entry
abort W;                                            --  abort a task
select                                              --  timed entry call
   Q.Get (X);
or
   delay 1.0;
end select;
select                                              --  conditional entry call
   Q.Get (X);
else
   Fallback;
end select;
select                                              --  asynchronous transfer of control
   delay 10.0;
then abort
   Long_Computation;
end select;
pragma Profile (Ravenscar);                         --  restricted tasking profile; also Jorvik (Ada 2022)
```

Not in Ada: async/await, futures, generators, channels, actors, effect handlers. Parallel blocks and loops are §8.

### 12. Ownership and memory syntax

```ada
type Node;
type List is access Node;                           --  named pool-specific access type
type Node is record
   Value : Integer;
   Next  : List;
end record;

L  : List := new Node'(Value => 1, Next => null);   --  allocator with qualified aggregate
L2 : List := new Node;                              --  default-initialised allocation
V  : Integer := L.all.Value;                        --  explicit dereference
V2 : Integer := L.Value;                            --  implicit dereference of a component

X  : aliased Integer := 5;                          --  "aliased": may be designated
R  : access Integer := X'Access;                    --  anonymous access to an aliased object
CR : access constant Integer := X'Access;           --  read-only view
U  : Int_Ref := X'Unchecked_Access;                 --  skip the accessibility check (not in SPARK)

procedure Free is new Ada.Unchecked_Deallocation (Object => Node, Name => List);
Free (L);                                           --  deallocate; L becomes null
```

```ada
--  Storage pools and sizes (not in SPARK)
type Small_Ptr is access Node with Storage_Size => 4096;
type Pool_Ptr  is access Node with Storage_Pool => My_Pool;

--  Controlled types: RAII (Ada.Finalization; not in SPARK)
type Handle is new Ada.Finalization.Limited_Controlled with record
   FD : Integer := -1;
end record;
overriding procedure Finalize (H : in out Handle);  --  called at scope exit

--  Generalised finalization on any root record (GNAT extension, curated)  (real, GNAT RM)
--    with Finalizable => (Adjust => Adjust, Finalize => Finalize);

--  Limited types forbid copying
type Token is limited private;

--  Addresses and reinterpretation
Reg : Unsigned_32 with Address => System'To_Address (16#4000_0000#), Volatile;
function To_Bits is new Ada.Unchecked_Conversion (Source => Float, Target => Unsigned_32);
```

There are no lifetimes, borrow markers, move markers, linear qualifiers or `unsafe` blocks in Ada; SPARK derives ownership from the kind of access type (Part II §12). Accessibility rules (static and dynamic) stop an access value from outliving its target.

### 13. Modules and visibility

A program is a set of compilation units: library packages (spec + body), library subprograms, generic units, and subunits. GNAT stores a spec in `name.ads` and a body in `name.adb`, with dots in unit names becoming `-` (`accounts-ledger.ads`).

```ada
with Ada.Text_IO;                         --  depend on a library unit
use Ada.Text_IO;                          --  make its declarations directly visible
with Ada.Containers.Vectors;
use type Ada.Containers.Count_Type;       --  only the type's operators become visible
use all type Color;                       --  all primitives and literals of the type (Ada 2012)
limited with Graphs;                      --  incomplete view, for mutually dependent specs (Ada 2005)
private with Internals;                   --  visible only in this unit's private part (Ada 2005)

package Accounts is                       --  spec: the public interface
   ...
private                                   --  private part: visible to the body and child units
   ...
end Accounts;

package body Accounts is                  --  body: the implementation
   ...
begin                                     --  optional elaboration code, run once at start-up
   ...
end Accounts;

package Accounts.Audit is ... end;        --  child package: sees Accounts' private part in its body/private part
private package Accounts.Store is ... end;   --  private child: usable only inside the Accounts tree
package IO renames Ada.Text_IO;          --  package renaming
procedure Main is ... end Main;           --  a library-level procedure can be the main program

separate (Accounts)                       --  subunit: body of a stub declared "is separate"
procedure Rebuild is ... end Rebuild;

package Int_Vectors is new Ada.Containers.Vectors (Positive, Integer);   --  generic instance
```

Elaboration control: `pragma Elaborate_Body;`, `pragma Elaborate_All (Unit);`, `pragma Preelaborate;`, `pragma Pure;` (or the same names as aspects). Visibility modifiers are positional: public = in the visible part of a spec, private = in the private part, hidden = only in the body. There are no `export` lists; namespaces are packages. GNAT extension (experimental): `use` without `with` implies the `with`.

### 14. Metaprogramming syntax

There are no macros, quotes, splices, compile-time functions or reflection. The meta-level forms are aspects, pragmas, attributes, representation clauses and generics.

```ada
--  Aspect specification (Ada 2012): "with" Name [=> Expression], on most declarations
type Flags is mod 2**8 with Size => 8;
procedure Handler with Convention => C, Inline;
X : Integer with Volatile, Atomic;
type T is record ... end record with Pack;

--  Pragmas: compiler directives, statement- or declaration-like
pragma Inline (Handler);
pragma Restrictions (No_Allocators);
pragma Ada_2022;                             --  GNAT: language version
pragma Extensions_Allowed (On);              --  GNAT: curated extensions (All_Extensions: experimental)

--  Attributes: built-in functions and properties, written with an apostrophe
A'First   A'Last   A'Length   A'Range   A'First (2)       --  array bounds (per dimension)
T'First   T'Last   T'Size     T'Pos (V)  T'Val (N)  T'Succ (V)  T'Pred (V)
T'Image (V)   V'Image   T'Value ("42")   T'Valid  X'Address   X'Alignment
T'Min (A, B)  T'Max (A, B)  T'Class  T'Base  X'Tag  T'Enum_Rep (V)  T'Enum_Val (N)
X'Old   F'Result   P'Access   X'Unchecked_Access

--  Representation clauses (attribute definition clauses)
for Flags'Size use 8;
for Color use (Red => 1, Green => 2, Blue => 4);    --  enumeration representation
for Register use record                             --  record layout to the bit
   Enable at 0 range 0 .. 0;
   Mode   at 0 range 1 .. 3;
end record;

--  Custom image (Ada 2022)
type Point is record X, Y : Integer; end record
  with Put_Image => Put_Point;              --  procedure Put_Point (Buffer : in out Root_Buffer_Type'Class; P : Point)
```

Generics are in §6. Build-time code generation is outside the language (`gnatprep`, RecordFlux, GNATtest). GNAT extension (experimental): `S : constant String with External_Initialization => "foo.txt";` reads a file into a constant at compile time. **(real, GNAT RM)**

### 15. Specification and proof syntax

Ada itself has executable contracts (Ada 2012 unless noted); SPARK proves them and adds many more (Part II §15).

```ada
procedure Push (S : in out Stack; X : Integer) with
  Pre  => not Is_Full (S),                         --  checked on entry
  Post => Size (S) = Size (S)'Old + 1              --  'Old: value on entry
          and Top (S) = X;

function Sqrt (X : Float) return Float with
  Pre  => X >= 0.0,
  Post => abs (Sqrt'Result ** 2 - X) < 1.0E-6;    --  'Result: the function's result

procedure Draw (S : Shape) with
  Pre'Class  => Visible (S),                       --  inherited by overridings (weaken only)
  Post'Class => Drawn (S);                         --  inherited (strengthen only)

type Stack is private with
  Type_Invariant            => Valid (Stack),      --  holds outside the package
  Default_Initial_Condition => Is_Empty (Stack);   --  (Ada 2022)

subtype Even is Integer with Dynamic_Predicate => Even mod 2 = 0;
subtype Vowel is Character with Static_Predicate => Vowel in 'a' | 'e' | 'i' | 'o' | 'u';
subtype Small is Integer range 1 .. 9
  with Dynamic_Predicate => Small /= 5, Predicate_Failure => raise Bad_Value;

type Set is private with Stable_Properties => (Is_Empty);   --  Ada 2022 (unverified: exact form)

pragma Assert (Invariant_Holds);
```

No theorem/lemma/proof keywords, no tactics, no test syntax in Ada.

### 16. Foreign interface

```ada
with Interfaces.C; use Interfaces.C;

function C_Strlen (S : char_array) return size_t
  with Import, Convention => C, External_Name => "strlen";

procedure Ada_Callback (Code : int)
  with Export, Convention => C, External_Name => "ada_callback";

type C_Point is record
   X, Y : int;
end record with Convention => C;                   --  C struct layout

type C_Union (Kind : Natural := 0) is record
   case Kind is
      when 0 => I : int;
      when others => F : C_float;
   end case;
end record with Unchecked_Union, Convention => C;  --  C union

function Printf (Fmt : char_array; X : int) return int
  with Import, Convention => C_Variadic_1, External_Name => "printf";   --  Ada 2022: 1 fixed parameter

pragma Import (C, C_Strlen, "strlen");             --  older pragma form, still legal
pragma Linker_Options ("-lm");
```

Packages `Interfaces.C`, `Interfaces.C.Strings`, `Interfaces.C.Pointers`, `Interfaces.COBOL`, `Interfaces.Fortran` are in the standard (Annex B). `Convention` values in the RM: `Ada`, `Intrinsic`, `C`, `C_Pass_By_Copy`, `C_Variadic_N`, `COBOL`, `Fortran`; GNAT adds `CPP` and others. GNAT also has `pragma Machine_Code`/`System.Machine_Code.Asm` for inline assembly.

### 17. Language-specific forms

Elaboration-time initialisation, the `Standard` package, and attribute-driven bounds are the constructs most other languages lack.

```ada
--  Qualified expressions: state a value's type explicitly
X := Integer'(10);
P := new Node'(Value => 1, Next => null);
Print (Color'(Red));                       --  disambiguate an overloaded literal

--  Type conversion: the type name used as a function
F : Float := Float (I);
M : Meters := Meters (S);

--  Slices and array attributes
Head : String := S (S'First .. S'First + 2);
for I in A'Range (2) loop ... end loop;    --  second dimension

--  Discriminant constraints at declaration
B : Buffer (Size => 80);
S : Shape (Kind => Rect);

--  Expanded names: always available, never ambiguous
Standard.Integer      Ada.Text_IO.Put_Line ("x")      Outer.Inner.X
```

GNAT-specific extensions worth recognising when reading code: fixed lower bound arrays (`subtype String_1 is String (1 .. <>);`), deep delta aggregates (`(S with delta (1).X => 11)`), `T'Constructor`/`T'Destructor`, `V'Super`, structural generic instantiation (`Ada.Containers.Vectors (Positive, Integer).Vector`). **(real, GNAT RM)**

### 18. A complete file

A bounded queue as a generic package, spec and body. **(sketch, plain Ada 2022)**

```ada
--  bounded_queues.ads
generic
   type Element is private;
   Capacity : Positive;
package Bounded_Queues is
   type Queue is private;

   Queue_Empty : exception;

   function Length   (Q : Queue) return Natural;
   function Is_Empty (Q : Queue) return Boolean is (Length (Q) = 0);
   function Is_Full  (Q : Queue) return Boolean is (Length (Q) = Capacity);

   procedure Enqueue (Q : in out Queue; X : Element) with
     Pre  => not Is_Full (Q),
     Post => Length (Q) = Length (Q)'Old + 1;

   procedure Dequeue (Q : in out Queue; X : out Element) with
     Post => Length (Q) = Length (Q)'Old - 1;          --  raises Queue_Empty when empty

private
   subtype Slot is Positive range 1 .. Capacity;
   type Store is array (Slot) of Element;

   type Queue is record
      Data  : Store;
      Head  : Slot := 1;
      Count : Natural range 0 .. Capacity := 0;
   end record;
end Bounded_Queues;

--  bounded_queues.adb
package body Bounded_Queues is

   function Length (Q : Queue) return Natural is (Q.Count);

   function Next (S : Slot; By : Natural := 1) return Slot is
     (Slot'First + (S - Slot'First + By) mod Capacity);

   procedure Enqueue (Q : in out Queue; X : Element) is
   begin
      Q.Data (Next (Q.Head, Q.Count)) := X;
      Q.Count := @ + 1;                                 --  target name, Ada 2022
   end Enqueue;

   procedure Dequeue (Q : in out Queue; X : out Element) is
   begin
      if Q.Count = 0 then
         raise Queue_Empty with "dequeue from an empty queue";
      end if;
      X := Q.Data (Q.Head);
      Q.Head  := Next (Q.Head);
      Q.Count := @ - 1;
   end Dequeue;

end Bounded_Queues;

--  main.adb
with Ada.Text_IO;     use Ada.Text_IO;
with Bounded_Queues;

procedure Main is
   package Int_Queues is new Bounded_Queues (Element => Integer, Capacity => 4);
   use Int_Queues;
   Q : Queue;
   V : Integer;
begin
   for I in 1 .. 4 loop
      Enqueue (Q, I * 10);
   end loop;
   while not Is_Empty (Q) loop
      Dequeue (Q, V);
      Put_Line (V'Image);                               --  'Image on an object, Ada 2022
   end loop;
exception
   when E : Queue_Empty =>
      Put_Line ("error: " & Ada.Exceptions.Exception_Message (E));
end Main;
```

(As written `Main` would also need `with Ada.Exceptions;`.)

### 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `[ ]` array and container aggregates, `[]`, iterated associations, delta aggregates | Ada 2022 |
| `@` target name, declare expressions, `'Reduce`/`'Parallel_Reduce`, iterator filters (`when`) | Ada 2022 |
| `parallel` loops and blocks, chunk specifications | Ada 2022; GNAT support not established (unverified) |
| `'Image` on objects and all types, `Put_Image`, user-defined literals, `'Enum_Rep`/`'Enum_Val` | Ada 2022 |
| `Global`, `Nonblocking`, `Stable_Properties`, `Default_Initial_Condition`, Jorvik profile, `C_Variadic_N` | Ada 2022 |
| Aspects (`with ...`) in place of many pragmas | Ada 2012; the pragma forms remain legal |
| Interpolated strings `f"..."`, declarations among statements, fixed lower bounds, deep delta aggregates, generalized finalization | GNAT extensions, curated (`Extensions_Allowed (On)`, `-gnatX`) |
| `finally`, `continue`, `return when`/`raise ... when`, case pattern matching, constructors/destructors, implicit `with` | GNAT extensions, experimental (`All_Extensions`, `-gnatX0`), "only meant as a technology preview" |
| Replacement characters `!` for `|`, `:` for `#`, `%` for `"`; `for X use at Addr;` address clauses; `pragma Interface` | Obsolescent (RM Annex J) |

---

## Part II: SPARK

SPARK uses Ada's grammar unchanged; it removes constructs and adds aspects, pragmas and attributes that an Ada compiler executes or ignores. Sections follow Part I's numbering; sections that add nothing to Part I are folded into one line.

### 1. Lexical structure

No new reserved words. SPARK's annotations are aspects, pragmas and attributes (identifiers), plus `pragma Annotate (GNATprove, ...)`. The scope of analysis is set with `SPARK_Mode`:

```ada
package P with SPARK_Mode is ... end P;            --  spec in SPARK (On is the default value)
package body P with SPARK_Mode => Off is ... end;  --  body excluded from analysis
pragma SPARK_Mode (On);                            --  configuration pragma: whole file or project
procedure Q with SPARK_Mode => Off;                --  one subprogram excluded
private
   pragma SPARK_Mode (Off);                        --  private part excluded  (real, explain code E0021)
```

### 2–3. Literals, bindings

Unchanged, with the rules that a variable must be initialised before it is read (flow analysis) and that declarations may not call functions with side effects. Objects can be marked for proof:

```ada
Total : Integer := 0 with Constant_After_Elaboration;   --  read-only once elaboration ends
G     : My_Record with Potentially_Invalid;            --  SPARK 26: may hold invalid values  (real, UG)
X     : T with Relaxed_Initialization;                 --  initialisation tracked by proof
```

### 4. Functions

Functions must be free of side effects unless marked; procedures are unrestricted. **(real, explain code E0005)**

```ada
function F return Integer
  with Side_Effects
is
begin
   X := 1; -- ok
   return 2;
end F;

Y := F;       -- ok: only as the whole right side of an assignment
Y := F + 1;   -- error
```

SPARK 27 also allows such calls in `return` statements, `if`/`elsif` conditions, `case` selectors and `exit`/`continue` conditions. `Volatile_Function` marks a function that reads volatile state. Access-to-subprogram values may not have global effects, except under `Annotate => (GNATprove, Higher_Order_Specialization)` or `(GNATprove, Handler)` (§14). Contracts on access-to-subprogram types (Ada 2022) are checked at each `'Access`:

```ada
type Update_Proc is not null access procedure (X : in out Natural) with
  Pre  => In_Range (X),
  Post => Relation (X'Old, X);                         --  (real, UG)
```

### 5–6. Types and data type declarations

Excluded from SPARK (SPARK RM; UG "Language Restrictions"): controlled types, storage pools and `Storage_Size` on access types, stream attributes, `Type_Invariant'Class`, `Constant_Indexing`/`Variable_Indexing`/`Default_Iterator`/`Implicit_Dereference` (user-defined indexing and iteration), backward `goto`, tasking outside Ravenscar/Jorvik, access-to-subprogram with globals. Generics are allowed and analysed per instance. SPARK-specific type aspects:

```ada
type Stack is private with
  Default_Initial_Condition => Is_Empty (Stack);       --  (also Ada 2022)

type File_Descriptor is limited private with
  Default_Initial_Condition => not Is_Open (File_Descriptor),
  Annotate => (GNATprove, Ownership, "Needs_Reclamation");    --  (real, UG text_io.ads)

type Set is private with
  Iterable => (First       => First,                     --  GNAT aspect: "for E of S" and quantifiers
               Next        => Next,
               Has_Element => Has_Element,
               Element     => Element);

generic
   type T is private with Ghost;                         --  ghost generic formals  (real, UG)
   with function F return T with Ghost;
package My_Generic with SPARK_Mode is ...
```

`Extensions_Visible` on a subprogram allows a class-wide view of a specific-type parameter's extension.

### 7–10. Patterns, control flow, operators, errors

Patterns and operators: unchanged. Control flow: no backward `goto`; loops carry invariants and variants (§15). Errors: exceptions raised by run-time checks must be proved impossible; explicit `raise` is allowed when the exception is listed in `Exceptional_Cases` (§11). Handlers may not have a choice parameter:

```ada
exception
   when Overflow =>              --  allowed
      A := (others => 0);
   when E : others => ...        --  not in SPARK
```

### 11. Effects, async and concurrency

The core of SPARK's additions: every subprogram can carry a checked description of its effects.

```ada
--  Global: which globals are read/written, with a mode each  (real, UG "Data Dependencies")
procedure Add_To_Total (Incr : in Integer) with
  Global => (In_Out => Total);
function Get (X : T) return Integer with
  Global => null;                                     --  touches no global state
function Get_Sum return Integer with
  Global => (Input => (X, Y, Z));
procedure P with
  Global => (Input    => A,                           --  read; initialised on entry
             Output   => B,                           --  written; fully initialised on exit
             In_Out   => C,                           --  read and written
             Proof_In => D);                          --  read only in contracts and assertions

--  Depends: which inputs each output may depend on  (real, UG "Flow Dependencies")
procedure Add_To_Total (Incr : in Integer) with
  Depends => (Total =>+ Incr);                        --  "=>+": also depends on itself
procedure Init_Total with
  Depends => (Total => null);                         --  depends on no input
procedure Q (X, Y : in out Integer; Z : Integer) with
  Depends => ((X, Y) => (X, Y, Z), null => Unused);   --  several outputs; inputs that flow nowhere

--  Modifies (SPARK 27): which parts may change, optionally under a guard  (real, UG)
procedure Write_G_If_B (B : Boolean) with
  Global   => (In_Out => G),
  Modifies => G when B;
procedure Write_G1_F1_And_G2_F2 (X : in out RR; B1, B2 : Boolean) with
  Modifies => (X.G1.F1 when B1, X.G2.F2 when B2);
```

Exceptions, exit kinds and termination **(real, `ug__exceptions`, `ug__exit_cases_base`, `ug__possibly_nonterminating`)**:

```ada
procedure Incr_All (A : in out Nat_Array) with
  Post              => (for all I in A'Range => A (I) = A'Old (I) + 1),
  Exceptional_Cases =>                                    --  exception => postcondition when raised
    (Overflow => Index in A'Old'Range and then A'Old (Index) = Natural'Last);

procedure OS_Exit with
  Import,
  Global => null,
  No_Return,
  Always_Terminates,
  Program_Exit => True;                                   --  may end the whole program (SPARK 26)

procedure Might_Return_Abnormally (X : in out Integer) with
  Exit_Cases =>                                           --  SPARK 26: partition inputs by exit kind
    (X = 1  => Normal_Return,
     X = 2  => (Exception_Raised => E1),
     X = 3  => Exception_Raised,
     others => Program_Exit),
  Exceptional_Cases => (E1 | E2 => True),
  Program_Exit => True;

procedure Loop_Forever with
  No_Return,
  Always_Terminates => False,
  Exceptional_Cases => (others => False);                 --  the default: propagates nothing
procedure Conditionally_Loop (Cond : Boolean) with
  Always_Terminates => not Cond;                          --  terminates when the condition holds
```

Volatile and external state **(real, UG; `ug__gen_imported_global`)**:

```ada
Sensor : Integer with Volatile, Async_Writers;          --  changed from outside
Display : Integer with Volatile, Async_Readers, Effective_Writes;
package Account with
  Abstract_State => (State with External)               --  all four flags True
is ...
package Gen_Imported_Global with
  SPARK_Mode,
  Abstract_State => (State with External =>
                        (Async_Writers,
                         Async_Readers => False,
                         Effective_Reads => False,
                         Effective_Writes => False))
is ...
V : Integer with Volatile, No_Caching;                  --  volatile for the compiler, not for flow analysis
```

Concurrency: only the Ravenscar or Jorvik profile, with sequential elaboration; unsynchronized state used by one task is declared `Part_Of` it.

```ada
pragma Profile (Ravenscar);                             --  or (Jorvik)
pragma Partition_Elaboration_Policy (Sequential);

task type Reader;
Buffer : Data with Part_Of => Reader_Task;              --  owned by one task
Shared : Integer := 0 with Constant_After_Elaboration;  --  readable by all tasks
```

### 12. Ownership and memory syntax

No new syntax: ownership is decided by the kind of access type of the *target* of an assignment (UG "Pointer Support").

```ada
type Int_Ptr is access Integer;          --  named access-to-variable: assignment MOVES
Y := X;                                  --  X loses ownership; reading X.all is an error (E0010)

declare
   B : access Integer := X;              --  anonymous access-to-variable: BORROW for the block
begin
   B.all := B.all + 1;                   --  X is unusable until the block ends
end;

declare
   C : access constant Integer := X;     --  anonymous access-to-constant: OBSERVE (shared, read-only)
begin
   Tmp := C.all;                         --  X readable, not writable
end;

type CPtr is access constant Integer;    --  named access-to-constant: not subject to ownership

function Next_Of (L : access List) return access List is (L.Next);   --  traversal function: returns a borrow
```

Deallocation is an ordinary instance of `Ada.Unchecked_Deallocation`; GNATprove proves it is called before an owner is lost. Ownership on a private type whose pointer is hidden:

```ada
type T is private with
  Default_Initial_Condition,
  Annotate => (GNATprove, Ownership);                  --  (real, UG simple_ownership.adb)
```

Proofs through borrows use a ghost identity function marked `At_End_Borrow` (§15).

### 13. Modules and visibility

State abstraction gives packages named, refinable state:

```ada
package Account with                                    --  (real, UG "State Abstraction")
  Abstract_State => (State, Internal_State),
  Initializes    => State,                              --  which state is initialised at elaboration
  Initial_Condition => Get_Total = 0                    --  what holds after elaboration
is ...

package body Account with
  Refined_State => (State => Total, Internal_State => (Log, Log_Size))
is ...

package Account with
  Abstract_State => State,
  Initializes    => (State => External_Variable)        --  initialised from another unit's state
is ...

package Account.Child with
  Abstract_State => (Child_State with Part_Of => Account.State)   --  child state as a constituent
is ...
```

Bodies restate effects precisely with `Refined_Global`, `Refined_Depends` and `Refined_Post`; GNATprove checks they imply the visible contracts.

### 14. Metaprogramming syntax

SPARK's open extension point is `Annotate`, as a pragma or aspect, with the tool name first:

```ada
pragma Annotate (GNATprove, False_Positive, "divide by zero", "reviewed by John Smith");   --  (real, UG)
pragma Annotate (GNATprove, Intentional, "overflow check", "wraps by design");
function F (X : T) return Boolean with Annotate => (GNATprove, Inline_For_Proof);
function Real_Eq (W1, W2 : String) return Boolean with
  Ghost, Import, Annotate => (GNATprove, Logical_Equal);   --  (real, UG)
procedure Lemma (X : T) with Ghost, Annotate => (GNATprove, Automatic_Instantiation);
function Map (A : Nat_Array; F : not null access function (N : Natural) return Natural)
  return Nat_Array with Annotate => (GNATprove, Higher_Order_Specialization);
type Handler_Ptr is access procedure with Annotate => (GNATprove, Handler);
function At_End_Borrow (E : access constant T) return access constant T is (E)
  with Ghost, Annotate => (GNATprove, At_End_Borrow);
procedure P with Annotate => (GNATprove, Skip_Proof);           --  exclude from silver
procedure P with Annotate => (GNATprove, Skip_Flow_And_Proof);  --  exclude from bronze
pragma Annotate (GNATprove, Hide_Info, "Expression_Function_Body", F);   --  prune the proof context  (real, UG)
```

The UG appendix "Additional Annotate Pragmas" has one section per annotation: justifying check messages, skipping analysis, modular types as integers in all provers, overflow checking on modular types, simplifying iteration for proof (`Iterable_For_Proof`), inlining for proof, `At_End_Borrow`, logical equality, predefined equality of private types, ownership on private types, automatic lemma instantiation, managing the proof context (`Hide_Info`/`Unhide_Info`), higher-order specialisation, handlers, container aggregates, and mutable `in` parameters. The argument forms of the ones not shown above were not re-checked for this page.

### 15. Specification and proof syntax

Contracts beyond Ada's `Pre`/`Post`:

```ada
procedure Add_To_Total (Incr : in Integer) with                     --  (real, UG)
  Contract_Cases => (Total + Incr < Threshold  => Total = Total'Old + Incr,
                     Total + Incr >= Threshold => Total = Threshold);   --  disjoint and complete

function Total return Integer with Refined_Post => Total'Result = Sum (Log);   --  body-level Post

function Length (L : List) return Big_Natural is                    --  (real, UG)
  (if L = null then Big_Natural'(0) else Length (L.Next) + 1)
with Subprogram_Variant => (Structural => L);                       --  recursion terminates
function Ack (M, N : Natural) return Natural with
  Subprogram_Variant => (Decreases => M, Decreases => N);           --  lexicographic (sketch)
```

Loops **(real, `ug__binary_search_final`)**:

```ada
while Left <= Right loop
   pragma Loop_Variant (Increases => Left, Decreases => Right);
   pragma Loop_Invariant (Left in A'Range and Right in A'Range);
   pragma Loop_Invariant
     (for all Index in A'First .. Left - 1 => A (Index) < I);
   ...
end loop;

for I in A'Range loop
   A (I) := A (I) + 1;
   pragma Loop_Invariant (for all J in A'First .. I => A (J) = A'Loop_Entry (J) + 1);  --  value at loop entry
end loop;

for E of A loop                                                     --  SPARK 27: 'Loop_Index  (real, UG)
   E := 0;
   pragma Loop_Invariant (for all I in A'First .. E'Loop_Index => A (I) = 0);
end loop;
```

`Loop_Variant` also takes `Structural => X` for borrowing loops over recursive structures.

Assertions:

```ada
pragma Assert (R1 <= R2);                                   --  prove (and run, if enabled)
pragma Assert_And_Cut (X > 0);                              --  prove, then forget everything else
pragma Assume (X = 0 or (X in A'Range and A (X) = E),
               "because of the documentation of External_Find");   --  trusted, reported  (real, UG)
```

Ghost code and assertion levels **(real, UG)**:

```ada
Last_Incr : Integer := Integer'First with Ghost;            --  ghost variable
type Mailbox_Status_Kind is (Empty, Full) with Ghost;       --  ghost type
function Sorted (A : Ar) return Boolean is (...) with Ghost;    --  ghost function
procedure Prove_Sorted (A : Nat_Array) with Ghost is        --  ghost procedure: a lemma with an inductive body
begin
  for K in 0 .. A'Length loop
    pragma Loop_Invariant
      (for all I in A'Range => (for all J in A'Range =>
          (if I > J and then I - J <= K then A (I) > A (J))));
  end loop;
end Prove_Sorted;

procedure Lemma_Div_Is_Monotonic (Val1, Val2 : Int; Denom : Pos) with
  Ghost,
  Global => null,
  Pre    => Val1 <= Val2,
  Post   => Val1 / Denom <= Val2 / Denom;                    --  lemma: call it to use its Post

pragma Assertion_Level (Silver);                            --  SPARK 26: user assertion levels
pragma Assertion_Level (Gold, Depends => Silver);
pragma Assertion_Level (Platinum, Depends => [Gold, Static]);
X : Integer := 12 with Ghost => Static;                     --  Static: never executed
pragma Assert (Static => X = 12);                           --  assertion attached to a level
pragma Assertion_Policy (Ghost => Ignore);                  --  strip ghost code from the build
```

SPARK attributes for specifications:

```ada
X'Old                     --  value on entry (Ada), usable in Post and Contract_Cases
F'Result                  --  function result (Ada)
A'Loop_Entry              --  value on entry to the enclosing loop; A'Loop_Entry (Loop_Name) for outer loops
E'Loop_Index              --  SPARK 27: index/cursor of a "for E of" loop
(X - 1)'At (My_Label)     --  SPARK 27: value at a labelled statement  (real, UG)
X'Initialized             --  ghost: X fully initialised (with Relaxed_Initialization)
X'Valid                   --  Ada; meaningful in SPARK for Potentially_Invalid objects
```

Relaxed initialisation **(real, UG)**:

```ada
function Get_F (X : My_Rec) return Integer is
   (if X.F'Initialized then X.F else 0)
with Ghost,
  Relaxed_Initialization => X;

procedure Read_G (Error : out Boolean) with
  Post => (if not Error then G'Initialized);
```

Mathematical numbers for specifications: `SPARK.Big_Integers` / `Ada.Numerics.Big_Numbers.Big_Integers` (`Big_Integer`, `Big_Natural`, `To_Big_Integer`), and the switch `-gnato13` evaluating assertions without overflow. Test syntax: none; tests are ordinary Ada programs (GNATtest generates harnesses).

### 16. Foreign interface

Same syntax as Ada; the contract on an imported subprogram is an assumption, so `Global` and `Always_Terminates` are written explicitly:

```ada
procedure Set_Global with                                    --  (real, ug__gen_imported_global)
  Import,
  Convention => C,
  Global => (Output => State),
  Always_Terminates;
```

### 17. Language-specific forms

The GNATprove command line selects how much of the above is checked (`--mode=check | check_all | flow | prove | all`, `--level=0..4`) and is described on [tooling](tooling.md#3-gnatprove-modes-levels-scopes). Assurance levels (stone to platinum) are a convention, not syntax, except as user-declared assertion levels ([levels](levels.md)).

### 18. A complete file

A SPARK spec and body using flow contracts, functional contracts, a type predicate, an exceptional contract, a loop invariant and a ghost function. **(sketch, not compiled or proved)**

```ada
--  counters.ads
package Counters with
  SPARK_Mode,
  Abstract_State    => Hits,
  Initializes       => Hits,
  Initial_Condition => Total = 0
is
   Max : constant := 1_000;
   subtype Slot  is Positive range 1 .. 16;
   subtype Count is Natural range 0 .. Max;
   type Count_Array is array (Slot) of Count;

   Saturated : exception;

   function Total return Natural with
     Global => Hits;

   function Get (S : Slot) return Count with
     Global => Hits;

   function Sum (A : Count_Array) return Natural with
     Post => Sum'Result <= Slot'Last * Max;

   procedure Hit (S : Slot) with
     Global            => (In_Out => Hits),
     Depends           => (Hits =>+ S),
     Post              => Get (S) = Get (S)'Old + 1,
     Exceptional_Cases => (Saturated => Get (S)'Old = Max);

   procedure Reset with
     Global  => (Output => Hits),
     Depends => (Hits => null),
     Post    => Total = 0;
end Counters;

--  counters.adb
package body Counters with
  SPARK_Mode,
  Refined_State => (Hits => Table)
is
   Table : Count_Array := (others => 0);

   function Sum (A : Count_Array) return Natural is
      Result : Natural := 0;
   begin
      for I in A'Range loop
         Result := Result + A (I);
         pragma Loop_Invariant (Result <= (I - A'First + 1) * Max);
      end loop;
      return Result;
   end Sum;

   function Total return Natural is (Sum (Table))
     with Refined_Global => Table;

   function Get (S : Slot) return Count is (Table (S))
     with Refined_Global => Table;

   procedure Hit (S : Slot) is
   begin
      if Table (S) = Max then
         raise Saturated;
      end if;
      Table (S) := Table (S) + 1;
   end Hit;

   procedure Reset is
   begin
      Table := (others => 0);
   end Reset;
end Counters;
```

Whether the invariant on `Sum` is strong enough for GNATprove to prove the postcondition and the absence of overflow without further help was not checked; the [overview](overview.md#try-reading-this) has a related example that keeps a running total instead.

### 19. Syntax that changed recently or is unstable

| Form | Since |
| --- | --- |
| Pointers with ownership (move/borrow/observe) | SPARK Pro 20.1 (2020) |
| Exceptions in SPARK with `Exceptional_Cases`; `Side_Effects` functions | Before SPARK 26; first release not established here (unverified) |
| `Exit_Cases`, `Program_Exit`, `Potentially_Invalid`, user assertion levels (`pragma Assertion_Level`, `Ghost => Level`), `finally` in SPARK | SPARK 26 |
| `Modifies`, `'At`, `'Loop_Index`, side-effect calls in `return`/`if`/`case`/`exit` | SPARK 27 (development line, 2026-12) |
| SPARK 83/95/2005 annotations in comments (`--# global in out X;`, `--# derives`, `--# pre`) | Replaced by aspects in SPARK 2014; obsolete |
| SPARK RM introduction's "exceptions not permitted" | Stale text; chapter 11 allows them |

## Sources

All read 2026-12-20.

- Ada 2022 Reference Manual (ISO/IEC 8652:2023), HTML at adaic.org (the ada-auth.org copy timed out): [2.9 Reserved Words](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-2-9.html), [4.4 Expressions](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-4-4.html), [4.5 Operators](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-4-5.html), [4.5.10 Reduction Expressions](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-4-5-10.html), [4.3.5 Container Aggregates](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-4-3-5.html), [5.5 Loop Statements](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-5-5.html), [5.6.1 Parallel Block Statements](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-5-6-1.html), [6.1.2 The Global and Global'Class Aspects](https://www.adaic.org/resources/add_content/standards/22rm/html/RM-6-1-2.html). Other Ada forms (declarations, types, generics, tasking, representation clauses, Annex B and J) are written from the RM's documented syntax without re-reading each clause on this date; they are long-stable Ada 95/2005/2012 forms.
- GNAT Reference Manual, "GNAT language extensions" (curated and experimental sets, version 28.0w): https://docs.adacore.com/gnat_rm-docs/html/gnat_rm/gnat_rm/gnat_language_extensions.html
- learn.adacore.com, "What's New in Ada 2022" (table of contents): https://learn.adacore.com/courses/whats-new-in-ada-2022/index.html
- SPARK repository `AdaCore/spark2014` at `a9c89d7`: SPARK RM `docs/lrm/source/language-defined-aspects-and-attributes.rst` and `language-defined-pragmas.rst` (the allowed/excluded Ada aspects and pragmas, and the SPARK-defined lists); UG `docs/ug/en/source/subprogram_contracts.rst`, `package_contracts.rst`, `specification_features.rst` (Relaxed_Initialization, Potentially_Invalid, `'At`, `'Loop_Index`, ghost code, assertion levels), `assertion_pragmas.rst` (Assert_And_Cut), `access.rst`, `language_restrictions.rst`; appendix `additional_annotate_pragmas.rst`, `implementation_defined_pragmas.rst` (Iterable); explain codes E0005, E0010, E0021; tests `ug__binary_search_final`, `ug__exceptions`, `ug__exit_cases_base`, `ug__possibly_nonterminating`, `ug__gen_imported_global`, `ug__ownership_*`, `gnat-519_finally`.
- SPARK 26 and 27 release notes: https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/index.html
- The other pages in this folder, whose snippets and sources are reused here.
