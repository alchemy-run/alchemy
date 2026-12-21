# TLA+, PlusCal and Quint: syntax

Describes TLA+ as parsed by SANY in `tla2tools.jar` 1.8.0 (tlaplus commit `7c00e6c`, 2026-12-15) including the TLA+2 proof language and the TLC configuration file; PlusCal as accepted by the translator in the same jar; and Quint v0.35.0 plus unreleased `main` (`6cd3bec`, 2026-12-19).
Checked against SANY's JavaCC grammar [`tla+.jj`](https://github.com/tlaplus/tlaplus/blob/master/tlatools/org.lamport.tlatools/javacc/tla%2B.jj) and operator table [`Operators.java`](https://github.com/tlaplus/tlaplus/blob/master/tlatools/org.lamport.tlatools/src/tla2sany/parser/Operators.java), TLC's [`ModelConfig.java`](https://github.com/tlaplus/tlaplus/blob/master/tlatools/org.lamport.tlatools/src/tlc2/tool/impl/ModelConfig.java), the PlusCal parser [`ParseAlgorithm.java`](https://github.com/tlaplus/tlaplus/blob/master/tlatools/org.lamport.tlatools/src/pcal/ParseAlgorithm.java), Lamport's [TLA+ summary](https://lamport.azurewebsites.net/tla/summary.pdf) and *Specifying Systems*, and Quint's ANTLR grammar [`Quint.g4`](https://github.com/informalsystems/quint/blob/main/quint/src/generated/Quint.g4), [language manual](https://github.com/informalsystems/quint/blob/main/docs/content/docs/lang.md) and [builtin reference](https://github.com/informalsystems/quint/blob/main/docs/content/docs/builtin.md).

Labels: **(real)** copied from a cited file; **(sketch)** composed from documented forms, not run through a parser; **(unverified)** a form not confirmed in a primary source for the current version.

Part I is TLA+ (the primary language), Part II is PlusCal, Part III is Quint. Each follows the same numbered sections; sections with nothing to say are one line.

---

## Part I: TLA+

### 1. Lexical structure

A file holds one module (plus optional nested modules). Text before the first `---- MODULE` line and after the closing `====` is ignored.

```tla
\* (sketch)
---------------------------- MODULE Example ----------------------------   \* >= 4 dashes, MODULE, name, >= 4 dashes
EXTENDS Naturals
\* a line comment
(* a block comment (* which nests *) *)
------------------------------------------------------------------------   \* a separator line (>= 4 dashes), purely visual
Foo == 1
========================================================================   \* end of module: >= 4 '='
anything here is ignored
```

Identifiers: letters, digits and `_`, containing at least one letter; may start with a digit (`1st` is legal) but not with `WF_` or `SF_`. Names are case-sensitive. A name may not be redeclared in a scope where it is already defined: TLA+ has **no shadowing**, including bound variables of quantifiers.

Layout is free except for **bulleted conjunction and disjunction lists**, which are column-sensitive: each `/\` or `\/` bullet of a list must start in the same column, and an item extends until a token at or left of that column.

```tla
\* (sketch) the indentation is the parenthesization
P == /\ a
     /\ \/ b        \* this \/ list is one conjunct
        \/ c
     /\ d           \* means  a /\ (b \/ c) /\ d
```

No semicolons; definitions end where the next one starts.

Keywords (reserved; from `tla+.jj`):

```
ACTION ACTIONS ASSUME ASSUMPTION AXIOM BY CASE CHOOSE CONSTANT CONSTANTS COROLLARY
DEF DEFINE DEFS DOMAIN ELSE ENABLED EXCEPT EXTENDS HAVE HIDE IF IN INSTANCE LAMBDA
LEMMA LET LOCAL MODULE NEW OBVIOUS OMITTED ONLY OTHER PICK PROOF PROPOSITION PROVE
QED RECURSIVE SF_ STATE SUBSET SUFFICES TAKE TEMPORAL TEMPORALS THEN THEOREM UNCHANGED
UNION USE VARIABLE VARIABLES WF_ WITH WITNESS
[]ASSUME []PROVE
```

Built-in constants that behave as reserved names: `TRUE FALSE BOOLEAN STRING`. `Nat`, `Int`, `Real` are ordinary definitions from the standard modules. The proof-language words (`BY`, `QED`, `USE`, ...) were added by TLA+2.

ASCII and Unicode spellings are interchangeable; SANY accepts the Unicode form of every token in this table (since about 2024; `tla+.jj` and the synonym table in `Operators.java`). The `tlauc` tool rewrites a file in either direction.

| ASCII | Unicode | ASCII | Unicode | ASCII | Unicode |
| --- | --- | --- | --- | --- | --- |
| `==` | `≜` | `/\` `\land` | `∧` | `\/` `\lor` | `∨` |
| `~` `\lnot` `\neg` | `¬` | `=>` | `⇒` | `<=>` `\equiv` | `⇔` `≡` |
| `\A` `\forall` | `∀` | `\E` `\exists` | `∃` | `\in` | `∈` |
| `\notin` | `∉` | `#` `/=` | `≠` | `<=` `=<` `\leq` | `≤` |
| `>=` `\geq` | `≥` | `\cup` `\union` | `∪` | `\cap` `\intersect` | `∩` |
| `\subseteq` | `⊆` | `\subset` | `⊂` | `\supseteq` | `⊇` |
| `<<` `>>` | `⟨` `⟩` | `|->` | `↦` | `->` | `→` |
| `<-` | `←` | `[]` | `□` | `<>` | `◇` |
| `~>` | `↝` | `-+->` | `⇸` | `\X` `\times` | `×` |
| `..` | `‥` | `...` | `…` | `\o` `\circ` | `∘` |
| `\cdot` | `⋅` | `\div` | `÷` | `::` | `∷` |
| `:=` | `≔` | `::=` | `⩴` | `^+` | `⁺` |
| `(+)` `\oplus` | `⊕` | `(-)` `\ominus` | `⊖` | `(\X)` `\otimes` | `⊗` |
| `|-` | `⊢` | `|=` | `⊨` | `-|` / `=|` | `⊣` / `⫤` |
| `Nat` `Int` `Real` | `ℕ` `ℤ` `ℝ` | `||` | `‖` | `!!` | `‼` |

Not accepted in Unicode form at `7c00e6c`: the prime (`'`, not `′`), set difference `\` (no `∖` token), `\EE`/`\AA`, `ENABLED`, `UNCHANGED`, `SUBSET`, `UNION`, `DOMAIN`.

### 2. Literals

```tla
\* (sketch) numbers
42          0           \b1011      \o17        \h1F  \H1f   \* decimal, binary, octal, hex (no separators, no suffixes)
3.14                                              \* decimal numeral; meaning comes from the Reals module; TLC has no reals
-7                                                \* unary minus (from Integers), not a literal

\* strings: double-quoted; escapes \n \t \r \f \\ \"
"hello"     "a\tb\n"    "quote: \""
\* no characters, raw strings, interpolation, bytes, regexes, durations, symbols

\* booleans and the built-in sets
TRUE  FALSE  BOOLEAN        \* BOOLEAN = {TRUE, FALSE}
STRING                      \* the set of all strings
Nat  Int  Real              \* from the Naturals / Integers / Reals modules

\* sets
{}                          {1, 2, 3}           1..10        \* range = {1, ..., 10} (Naturals)
{x \in S : x > 0}           \* subset by predicate
{x * x : x \in S}           \* image
SUBSET S                    \* powerset
UNION {S, T}                \* union of a set of sets

\* tuples / sequences (functions on 1..n)
<< >>        <<1, "a", TRUE>>       t[1]

\* records (functions on a set of strings)
[name |-> "p1", stage |-> "working"]       r.name       r["name"]

\* functions
[x \in S |-> x * x]                  \* function literal (constructor)
[x, y \in S |-> x + y]               \* two arguments = function on S \X S
[<<x, y>> \in S \X T |-> x + y]      \* tuple-pattern argument

\* sets of functions, records, tuples
[S -> T]                             \* all functions from S to T
[name : STRING, age : Nat]           \* all records with these fields
S \X T \X U                          \* Cartesian product (sets of tuples)
Seq(S)                               \* all finite sequences over S (Sequences)
```

Model values (distinct uninterpreted constants such as `p1`) are not TLA+ syntax; they come from the TLC `.cfg` file (see [section 17](#17-language-specific-forms)).

### 3. Bindings and declarations

```tla
\* (sketch)
CONSTANT N                       \* a parameter; fixed for a behavior ("rigid variable")
CONSTANTS Proc, Value
CONSTANT Op(_, _)                \* a constant operator parameter with arity
VARIABLE x                       \* a state variable ("flexible variable"); changes between states
VARIABLES rmState, msgs

Max == 10                        \* a definition: an abbreviation, not a storage cell
Sq(n) == n * n
LOCAL Helper(n) == n + 1         \* not exported to modules that EXTEND or INSTANCE this one

ASSUME N \in Nat                 \* an assumption about constants; TLC checks it
ASSUME Positive == N > 0         \* named (TLA+2)
AXIOM  A1 == \A n \in Nat : n + 0 = n   \* AXIOM and ASSUMPTION are synonyms of ASSUME

LET a == f(x)                    \* local definitions inside an expression
    b(y) == a + y
IN  b(1)
```

There is no assignment and no mutability. The only things that change are `VARIABLE`s, and only between states (via primes, [section 11](#11-effects-async-and-concurrency)). No destructuring at definition sites; tuple patterns exist only in binders (`\E <<a, b>> \in S : ...`). Definitions are ordered: a name must be defined before use, except under `RECURSIVE`.

### 4. Functions

TLA+ has two different things that look like functions: **operators** (definitions with parameters, not values) and **functions** (values with a domain).

```tla
\* (sketch) operators
Add(a, b) == a + b
Twice(F(_), x) == F(F(x))                 \* higher-order: F is an operator parameter of arity 1
Inc(n) == n + 1
y == Twice(Inc, 3)                         \* 5
z == Twice(LAMBDA n : n * 2, 3)            \* anonymous operator (TLA+2); only as an argument

a (+) b == {a, b}                          \* user-defined infix operator (from the fixed symbol set, section 9)
-. a == 0 - a                              \* user-defined prefix minus is spelled -.
a ^+ == a + 1                              \* postfix operators: ^+  ^*  ^#  (rarely used)

RECURSIVE Fact(_)                          \* recursive operators need a forward declaration (TLA+2)
Fact(n) == IF n = 0 THEN 1 ELSE n * Fact(n - 1)

\* functions
sq == [n \in 0..10 |-> n * n]              \* a function value
sq[3]                                      \* application uses brackets
DOMAIN sq                                  \* 0..10
fact[n \in Nat] == IF n = 0 THEN 1 ELSE n * fact[n - 1]   \* recursive function definition
g[x \in S, y \in T] == x + y               \* g[a, b] is g[<<a, b>>]
```

No default, named, optional or variadic parameters; no partial application; no pipelines. Operators are applied with parentheses, functions with brackets. TLC's `:>` and `@@` (module `TLC`) build and merge small functions: `(k1 :> v1) @@ (k2 :> v2)`.

### 5. Types

None. TLA+ is untyped: every value belongs to one universe of sets. A "type" is a set and a type check is an invariant:

```tla
\* (real, transaction_commit/TwoPhase.tla) the conventional TypeOK invariant
TPTypeOK ==
  /\ rmState \in [RM -> {"working", "prepared", "committed", "aborted"}]
  /\ tmState \in {"init", "committed", "aborted"}
  /\ tmPrepared \subseteq RM
  /\ msgs \subseteq Message
```

Apalache's optional type system (Snowcat) lives in comments, so annotated files still parse in SANY. Its syntax (from Apalache's docs and `type-system.md`):

```tla
\* (real, Apalache test/tla/LamportMutexTyped.tla, abridged)
VARIABLES
    \* @type: Int -> Int;
    clock,
    \* @type: Int -> Set(Int);
    ack

\* Snowcat type grammar (sketch, from the Apalache type-system manual):
\*   Int  Bool  Str  Set(T)  Seq(T)  <<T1, T2>>  T1 -> T2  (T1, T2) => T
\*   { f: T, g: U }   { f: T, r }  (row variable)   a, b (type variables)
\*   MY_TYPE (uninterpreted)   $alias   Variant: A(T) | B(U)
\* @typeAlias: msg = { type: Str, rm: Str };
\* @type: Set($msg);
```

### 6. Data type declarations

None. Data is built from sets, records, tuples and functions. Enumerations are sets of strings or model values; sum types are records tagged by a field (`[type |-> "Commit"]`) or, under Apalache, `Variant("Water", [sparkling |-> TRUE])` from the `Variants` module. No classes, traits, instances or deriving.

### 7. Patterns

No `match`. The only destructuring is a tuple of names in a bounded binder:

```tla
\* (sketch)
\E <<p, q>> \in Proc \X Proc : p # q
{a + b : <<a, b>> \in S \X T}
[<<i, j>> \in 1..3 \X 1..3 |-> i * j]
```

Case analysis is `IF` or `CASE` over Boolean guards ([section 8](#8-expressions-and-control-flow)).

### 8. Expressions and control flow

Everything is an expression; there are no statements and no loops (iteration is recursion or set comprehension).

```tla
\* (sketch)
IF x > 0 THEN "pos" ELSE "non-pos"

CASE x > 0 -> "pos"
  [] x < 0 -> "neg"
  [] OTHER -> "zero"          \* without OTHER, no true guard is an error in TLC;
                               \* overlapping true guards pick one via CHOOSE

LET d == x - y IN d * d

\A x \in S : P(x)              \* bounded quantifiers
\E x, y \in S : x # y
\A x \in S, y \in T : P(x, y)
\A x : P(x)                    \* unbounded (TLC cannot evaluate these)
CHOOSE x \in S : P(x)          \* "some" x satisfying P; the same one every time, but unspecified
CHOOSE x : x \notin S          \* unbounded CHOOSE, e.g. a "none" value

[f EXCEPT ![k] = v]                     \* function update
[f EXCEPT ![k] = @ + 1]                 \* @ is the old value f[k]
[f EXCEPT ![a][b] = 0, ![c] = 1]        \* nested paths, several updates
[r EXCEPT !.count = @ + 1]              \* record field update
[r EXCEPT !["count"] = 0]               \* same, string index

/\ a                         \* bulleted lists as block-structured "and"/"or" (section 1)
/\ \/ b
   \/ c
```

### 9. Operators

The full precedence table (from `Operators.java`; levels divided by 10 to match *Specifying Systems*, Table 6). A range `a–b` means the operator binds at level `a` on its left and `b` on its right; a higher number binds tighter. "Left" means left-associative; others are non-associative and need parentheses.

| Level | Operators | Kind | Assoc |
| --- | --- | --- | --- |
| 1 | `=>` | infix | none |
| 2 | `~>` `<=>` `\equiv` `-+->` | infix | none |
| 3 | `/\` `\/` | infix (and bullets) | left |
| 4 | `~` `\lnot` `\neg` | prefix | |
| 4–15 | `[]` `<>` `ENABLED` `UNCHANGED` | prefix | |
| 5 | `=` `#` `/=` `<` `>` `<=` `=<` `>=` `\in` `\notin` `\subseteq` `\subset` `\supseteq` `\supset` `\sqsubset` `\sqsubseteq` `\sqsupset` `\sqsupseteq` `\prec` `\preceq` `\succ` `\succeq` `\sim` `\simeq` `\approx` `\cong` `\asymp` `\doteq` `\propto` `\ll` `\gg` `|-` `|=` `-|` `=|` `:=` `::=` | infix | none |
| 5–14 | `\cdot` | infix (action composition) | left |
| 6 | `@@` | infix | left |
| 7 | `:>` `<:` | infix | none |
| 8 | `\` `\cup` `\union` `\cap` `\intersect` | infix | `\` none, others left |
| 8 | `SUBSET` `UNION` | prefix | |
| 9 | `..` `...` | infix | none |
| 9 | `DOMAIN` | prefix | |
| 9–13 | `##` `$` `$$` `??` `!!` `\uplus` `\sqcap` `\sqcup` | infix | left (`!!` none) |
| 9–14 | `\wr` | infix | none |
| 10 | `+` `++` `\oplus` `(+)` | infix | left |
| 10–11 | `%` `%%` `|` `||` | infix | `%` none, others left |
| 10–13 | `\X` `\times` | n-ary product | |
| 11 | `-` `--` `\ominus` `(-)` | infix | left |
| 12 | `-` (written `-.` when defined) | prefix | |
| 13 | `*` `**` `/` `//` `\div` `&` `&&` `\o` `\circ` `\odot` `(.)` `\oslash` `(/)` `\otimes` `(\X)` `\star` `\bigcirc` `\bullet` | infix | left (`/` `//` `\div` `\oslash` none) |
| 14 | `^` `^^` | infix | none |
| 15 | `'` `^+` `^*` `^#` | postfix | |
| 16 | `f[x]` | application | left |
| 17 | `.` | record field | left |

Standard-module meanings: `+ - * \div % ^ < > <= >= ..` (Naturals/Integers/Reals; `/` only in Reals), `\o` concatenation (Sequences), `(+) (-) \sqsubseteq` (Bags), `:>` `@@` (TLC). Symbols with no built-in or imported meaning are free for user definitions:

```tla
\* (sketch) user-defined operators may use any symbol in the table
a ++ b == a \cup b
s ** t == s \o t
x \prec y == x < y
```

Changed in 2026: SANY's precedence for `SUBSET`, `UNION` and `DOMAIN` was corrected to the table above, which broke pretty-printers (Apalache 0.63.0 notes; [tooling](tooling.md#stability-policy)).

### 10. Errors

No exceptions or error values. Failure is either a disabled action (the step cannot happen) or a violated property. Tool-level forms:

```tla
\* (sketch) EXTENDS TLC
Assert(x > 0, "x must be positive")      \* TLC stops with the message if false; otherwise TRUE
Print(<<"x", x>>, TRUE)                  \* prints the first argument, returns the second
PrintT(x)                                 \* prints, returns TRUE
CHOOSE n \in {} : TRUE                    \* TLC error: no value satisfies the CHOOSE
```

Deadlock (a reachable state with no successor) is reported by TLC as `Deadlock reached.` unless disabled (`-deadlock` or `CHECK_DEADLOCK FALSE`).

### 11. Effects, async and concurrency

There is no execution; "effects" are actions and temporal formulas. Levels: constant, state (unprimed variables), action (primed), temporal.

```tla
\* (sketch) actions
x' = x + 1                            \* x' is x in the next state
x' \in {1, 2, 3}                      \* nondeterministic choice of next value
\E i \in 1..3 : x' = i                \* the same, as a quantifier
x' > x                                \* any constraint is allowed (TLC needs an assignment form)
UNCHANGED x                           \* x' = x
UNCHANGED <<x, y>>                    \* every variable not changed must be stated
[A]_v                                 \* A \/ UNCHANGED v      (allows stuttering)
<<A>>_v                               \* A /\ v' # v           (a step that changes v)
ENABLED A                             \* some next state satisfies A
A \cdot B                             \* action composition: A then B as one step

\* (sketch) temporal formulas
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
[]P                                   \* always
<>P                                   \* eventually
[]<>P                                 \* infinitely often
<>[]P                                 \* eventually always
P ~> Q                                \* leads to: [](P => <>Q)
WF_vars(A)                            \* weak fairness of A
SF_vars(A)                            \* strong fairness of A
\EE x : F                             \* temporal existential (hiding); no model checker supports it
\AA x : F                             \* temporal universal
E -+-> M                              \* "guarantees": M holds as long as E does, plus one step
[][x' > x]_x                          \* an action property: every step that changes x increases it
```

Concurrency is interleaving: `Next == \E p \in Proc : Step(p)` lets one process act per step. No async, tasks, channels or cancellation syntax.

### 12. Ownership and memory syntax

None. Values are immutable mathematical objects; there are no references, allocation or pointers ([memory](memory.md)).

### 13. Modules and visibility

```tla
\* (sketch; the forms are shown together, not as one consistent module)
---- MODULE Spec ----
EXTENDS Naturals, Sequences, FiniteSets, TLC   \* import all public definitions (transitively)

---- MODULE Inner ----      \* a nested module, visible to the rest of the enclosing module after it
VARIABLE v
====


Chan == INSTANCE Channel WITH Data <- Msg, chan <- in   \* named instance with substitution
Chan!Send(m)                                           \* qualified access with !
INSTANCE Channel WITH Data <- Msg, chan <- out         \* anonymous instance: names enter this module
LOCAL INSTANCE Sequences                               \* use without re-exporting
P(c) == INSTANCE Channel WITH chan <- c                \* parameterized instance (TLC does not support it)
P(in)!Send(m)
I == INSTANCE Inner                                    \* params left out of WITH are substituted by same-named symbols
====
```

`LOCAL` hides a definition or instance from importers; everything else is public. Modules are found by file name next to the spec or on TLC's library path; there is no package manager. Standard modules shipped with the tools: `Naturals`, `Integers`, `Reals`, `Sequences`, `FiniteSets`, `Bags`, `RealTime`, `TLC`, `TLCExt`, `Randomization`, `Json`, `Toolbox`, plus `TLAPS` with tlapm; the separate CommunityModules add `Functions`, `SequencesExt`, `IOUtils` and others.

```tla
\* (real, tla2sany StandardModules/Sequences.tla, selected definitions)
Seq(S) == UNION {[1..n -> S] : n \in Nat}
Len(s) == CHOOSE n \in Nat : DOMAIN s = 1..n
Append(s, e) == s \o <<e>>
Head(s) == s[1]
SubSeq(s, m, n) == [i \in 1..(1+n-m) |-> s[i+m-1]]
\* also: s \o t, Tail(s), SelectSeq(s, Test(_))
\* FiniteSets: IsFiniteSet(S), Cardinality(S)
```

### 14. Metaprogramming syntax

No macros or quoting. Definitions are expanded like macros by the tools; `INSTANCE ... WITH` is substitution. TLA+2 adds labels and positional names for subexpressions, used by proofs:

```tla
\* (sketch, TLA+2; exact numbering rules unverified here)
Inv == /\ lbl:: x > 0          \* a label on a subexpression
       /\ y > 0
\* Inv!lbl refers to the labelled conjunct; Inv!2 to the second conjunct
```

Tool-level hooks: TLC Java overrides (a class `M.class` replaces definitions of module `M`), PlusCal translation (Part II), and `.cfg` substitutions (`X <- Y`, [section 17](#17-language-specific-forms)) ([metaprogramming](metaprogramming.md)).

### 15. Specification and proof syntax

Theorems and the TLAPS proof language (TLA+2):

```tla
\* (sketch) statements
THEOREM Spec => []TypeOK
THEOREM Safety == Spec => []Inv                     \* named
LEMMA L1 == ...       PROPOSITION P1 == ...       COROLLARY C1 == ...   \* THEOREM synonyms
THEOREM ASSUME NEW n \in Nat,                       \* sequent form
               NEW CONSTANT c, NEW VARIABLE v,      \* NEW STATE / ACTION / TEMPORAL also
               n > 0
        PROVE  n - 1 \in Nat
```

```tla
\* (real, tlapm examples/Euclid.tla, abridged) a hierarchical proof
THEOREM NextProperty == InductiveInvariant /\ Next => InductiveInvariant'
<1> SUFFICES ASSUME InductiveInvariant, Next
             PROVE  InductiveInvariant'
  OBVIOUS
<1> USE DEF InductiveInvariant, Next
<1>1. (x < y) \/ (y < x)
  OBVIOUS
<1>a. CASE x < y
  <2>1. (y - x \in Number) /\ ~(y < x)
    BY <1>a DEF Number
  <2>2. QED
    BY <1>a, <2>1, GCDProperty3
<1>b. CASE y < x
  \* ...
<1> QED
  BY <1>1, <1>a, <1>b
```

Proof forms in one place:

```tla
\* (sketch)
<1>1. P                  \* a step: level <1>, name 1; <1>a. and <1>. (unnamed) also allowed
<*>  <+>                 \* step level: "current" and "one deeper" (unverified usage details)
  PROOF BY A, B DEF Op   \* PROOF is optional; DEF/DEFS expand definitions
  BY ONLY A              \* use only the listed facts
  OBVIOUS                \* backends prove it from context
  OMITTED                \* accepted without proof
<1> USE A DEF Op         \* add facts/definitions to the context
<1> HIDE DEF Op
<1> DEFINE m == x + 1    \* local definition inside a proof
<1>2. SUFFICES P         \* reduce the goal to P
<1>3. CASE x > 0         \* case split
<1>4. PICK y \in S : P(y)   \* obtain a witness
<1>5. HAVE P             \* for implications: assume the antecedent
<1>6. TAKE n \in Nat     \* for \A goals: introduce a fresh constant
<1>7. WITNESS 3 \in Nat  \* for \E goals: provide a witness
<1> QED BY <1>1, <1>2, PTL DEF Spec   \* PTL: propositional temporal logic (LS4)
\* backends from module TLAPS: BY SMT, BY Zenon, BY Isa, BY PTL, SMTT(30), ...
```

Invariants and properties to *check* are ordinary definitions named in the TLC `.cfg` ([section 17](#17-language-specific-forms)). There is no ghost code or contract syntax; history and prophecy variables are ordinary variables.

### 16. Foreign interface

No syntax. TLC loads Java classes that override module definitions; CommunityModules provide `IOExec`, JSON reading and writing (`ndJsonDeserialize`), used for trace validation.

### 17. Language-specific forms

**The TLC configuration file (`.cfg`).** It names the behavior spec, assigns constants and lists what to check. Keywords (from `ModelConfig.java`):

```
CONSTANT CONSTANTS  INIT NEXT  SPECIFICATION  INVARIANT INVARIANTS  PROPERTY PROPERTIES
CONSTRAINT CONSTRAINTS  ACTION_CONSTRAINT ACTION_CONSTRAINTS  SYMMETRY  VIEW  ALIAS
POSTCONDITION POSTCONDITIONS  CHECK_DEADLOCK
```

```tla
\* (sketch, each form taken from a cfg in tlaplus/Examples or TLC's test models)
CONSTANTS
  RM = {r1, r2, r3}            \* a set of model values (distinct uninterpreted constants)
  N = 3                        \* an ordinary value
  a1 = a1                      \* a single model value
  Acceptor <- MCAcceptor       \* replace a constant by a definition from the spec
  Nat <- 0..5                  \* replace any definition (here: make Nat finite)
  Ballot <- [Voting]MCBallot   \* replace only inside module Voting

SPECIFICATION Spec             \* either SPECIFICATION ...
\* INIT Init                   \* ... or INIT and NEXT
\* NEXT Next

INVARIANTS TypeOK Consistent   \* state predicates checked in every reachable state
PROPERTIES Liveness Refines    \* temporal formulas (liveness, refinement)
CONSTRAINT StateBound          \* states violating it are not explored
ACTION_CONSTRAINT SmallStep    \* steps violating it are not taken
SYMMETRY Perms                 \* Perms == Permutations(RM): unsound for liveness
VIEW View                      \* fingerprint View(state) instead of the state
ALIAS Alias                    \* a record printed instead of each state in traces
POSTCONDITION Check            \* evaluated once after the run
CHECK_DEADLOCK FALSE
```

The `.cfg` accepts `\*` and `(* *)` comments. A cfg substitution can make the checked model differ silently from the spec ([metaprogramming](metaprogramming.md#the-configuration-file-as-a-second-substitution-layer)).

**Module `TLC` operators** (real definitions from `StandardModules/TLC.tla` give their logical meaning; TLC implements them in Java):

```tla
\* (sketch)
Print(out, val)   PrintT(out)   Assert(val, out)
d :> e            f @@ g                         \* single-point function, function merge
Permutations(S)   SortSeq(s, LT(_, _))
RandomElement(S)  Any   ToString(v)   TLCEval(v)  JavaTime
TLCGet("level")   TLCGet("distinct")   TLCSet("exit", TRUE)   TLCGet("stats").diameter
```

**PlusCal translation markers** (Part II): the algorithm sits in a comment, and the generated TLA+ goes between `\* BEGIN TRANSLATION` and `\* END TRANSLATION`, which since 1.8.0 can carry checksums, e.g. `\* BEGIN TRANSLATION (chksum(pcal) = "f7b78f6e" /\ chksum(tla) = "7186648")` (real, from TLC's test models), used to warn when the two diverge.

**Apalache operators** (module `Apalache`, sketch from its docs): `x' := e` (explicit assignment), `Gen(n)` (a bounded symbolic value), `Guess(S)`, `ApaFoldSet(Op, init, S)`, `ApaFoldSeqLeft(Op, init, s)`, `MkSeq(n, F)`, `SetAsFun(S)`, `Skolem(e)`, `Expand(e)`, `ConstCardinality(e)`; module `Variants`: `Variant(tag, value)`, `VariantTag`, `VariantGetUnsafe`, `VariantGetOrElse`, `VariantFilter`.

### 18. A complete file

A bounded FIFO with several producers, one consumer, fairness, a liveness property, a recursive operator, `CASE`, `LET`, records, `EXCEPT` with `@`, and a theorem.

```tla
\* (sketch) BoundedQueue.tla
---------------------------- MODULE BoundedQueue ----------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANTS Producers,       \* a finite set of model values
          Values,
          Capacity
ASSUME /\ Capacity \in Nat \ {0}
       /\ IsFiniteSet(Producers)

VARIABLES queue, sent, received
vars == <<queue, sent, received>>

Msg == [from : Producers, val : Values]

TypeOK == /\ queue \in Seq(Msg)
          /\ Len(queue) <= Capacity
          /\ sent \in [Producers -> Nat]
          /\ received \in Nat

Init == /\ queue = << >>
        /\ sent = [p \in Producers |-> 0]
        /\ received = 0

Put(p) == /\ Len(queue) < Capacity
          /\ \E v \in Values : queue' = Append(queue, [from |-> p, val |-> v])
          /\ sent' = [sent EXCEPT ![p] = @ + 1]
          /\ UNCHANGED received

Take == /\ queue # << >>
        /\ LET m == Head(queue)
           IN  /\ m.from \in Producers
               /\ queue' = Tail(queue)
               /\ received' = received + 1
        /\ UNCHANGED sent

Next == \/ \E p \in Producers : Put(p)
        \/ Take

Spec == Init /\ [][Next]_vars /\ WF_vars(Take)
-----------------------------------------------------------------------------
RECURSIVE SumOver(_, _)
SumOver(f, S) == IF S = {} THEN 0
                 ELSE LET x == CHOOSE y \in S : TRUE
                      IN  f[x] + SumOver(f, S \ {x})

Status == CASE queue = << >>          -> "empty"
            [] Len(queue) = Capacity  -> "full"
            [] OTHER                  -> "partial"

Conservation == SumOver(sent, Producers) = received + Len(queue)
NeverStuckFull == []<>(Status # "full")      \* needs WF_vars(Take)
StateBound == received <= 3                  \* for the .cfg CONSTRAINT

THEOREM Spec => [](TypeOK /\ Conservation)
=============================================================================
```

```tla
\* (sketch) BoundedQueue.cfg
CONSTANTS
  Producers = {p1, p2}
  Values = {v1, v2}
  Capacity = 2
SPECIFICATION Spec
INVARIANTS TypeOK Conservation
PROPERTY NeverStuckFull
CONSTRAINT StateBound
CHECK_DEADLOCK FALSE
```

### 19. Syntax that changed recently or is unstable

| Change | When | Source |
| --- | --- | --- |
| Unicode spellings of operators and keywords accepted by SANY and TLC | about 2024 (TLA+ conference), at `7c00e6c` per `tla+.jj` | tlauc README, `tla+.jj` |
| `SUBSET`/`UNION`/`DOMAIN` precedence corrected in SANY; printers adjusted | 2026 (Apalache 0.63.0 "Breaking changes") | Apalache CHANGES, [tooling](tooling.md#stability-policy) |
| `\cdot` evaluated by TLC (added for trace validation) | 2024 | Cirstea et al., [runtime](runtime.md#tlc) |
| PlusCal translation checksums and "re-worked divergence warning" | 1.8.0 | `changelogs/ch1_8_0.md` |
| TLA+2: proof language, `RECURSIVE`, `LAMBDA`, subexpression labels, `ASSUME ... PROVE` | late 2000s (exact year not verified) | SANY grammar |
| Toolbox IDE no longer maintained; VS Code extension recommended | 1.8.0 | release notes |

The language itself has otherwise been stable since *Specifying Systems* (2002).

---

## Part II: PlusCal

PlusCal is an algorithm language embedded in a TLA+ module and translated to TLA+ by `pcal.trans` (in `tla2tools.jar`). Expressions are TLA+ expressions; PlusCal adds statements, processes, procedures and labels. Two concrete syntaxes exist: **P-syntax** (`begin ... end`) and **C-syntax** (braces).

### 1. Lexical structure

```tla
\* (sketch) the algorithm lives in a TLA+ block comment
---- MODULE M ----
EXTENDS Naturals, TLC
(*--algorithm Name          \* P-syntax header; "--fair algorithm Name" adds weak fairness
  ...
end algorithm; *)

(* --algorithm Name {       \* C-syntax: the same header, then braces
  ...
} *)
\* BEGIN TRANSLATION
\* (generated TLA+ goes here; do not edit)
\* END TRANSLATION
====
```

Comments inside the algorithm are TLA+ comments. Statements are separated by `;` (a `;` before `end` or `}` is optional in most places). Keywords (from the parser's token tests):

```
algorithm  fair  define  macro  procedure  process  variable  variables  begin  end
if  then  elsif  else  while  do  either  or  with  await  when  skip  print  assert
goto  call  return
\* plus the reserved labels Done and Error, and the identifiers self and pc in translations
```

### 2. Literals

Same as TLA+ ([Part I section 2](#2-literals)).

### 3. Bindings and declarations

```tla
\* (sketch) P-syntax
variables x = 0, y \in 1..3, buf = << >>;   \* globals: = for one value, \in for any value of a set
define                                       \* TLA+ definitions that may refer to the variables
  Empty == buf = << >>
end define;
```

Process and procedure locals use the same `variables` clause after the header. Assignment `:=` is the only mutation.

### 4. Functions: procedures and macros

```tla
\* (real, tlaplus test-model/pcal/DiningPhilosophers2.tla, abridged) P-syntax procedure
procedure foo ()
  begin l2 :+ skip;
        p4 : skip ;
        return ;
  end procedure

\* (sketch) parameters and locals; call and return
procedure Send(dest, m)
  variables tries = 0;
begin
  S1: net[dest] := Append(net[dest], m);
      return;
end procedure;
...
      call Send(2, "ping");      \* the statement after a call must be labelled, or be return/goto

\* (sketch) a macro: textual substitution, no labels inside
macro Lock(l) begin
  await l = FALSE;
  l := TRUE;
end macro;
```

Procedures have a call stack in the translation (a `stack` variable) and return no value. There are no lambdas or first-class procedures; TLA+ operators in `define` serve as functions.

### 5. Types

None (TLA+'s).

### 6. Data type declarations

None.

### 7. Patterns

None.

### 8. Expressions and control flow

```tla
\* (sketch) P-syntax statements
x := x + 1;
x := 1 || y := 2;                     \* multiple assignment: both right-hand sides use old values
a[i] := 0;   r.f := 1;               \* indexed and field assignment
if x > 0 then y := 1;
elsif x < 0 then y := -1;
else y := 0;
end if;
while i < N do i := i + 1; end while;
either x := 1; or x := 2; or skip; end either;   \* nondeterministic choice of branch
with v \in S, w = v + 1 do x := w; end with;     \* nondeterministic choice of value
await buf # << >>;                    \* block until true (when is a synonym)
skip;
print x;                              \* needs EXTENDS TLC
assert x >= 0;                        \* needs EXTENDS TLC
goto L1;                              \* jump to a label; goto Done ends the process
call P(1);   return;
```

```tla
\* (real, tlaplus test-model/DieHard.tla, abridged) the same statements in C-syntax
LB1: while (TRUE)
  {
    either { action := FILL_BIG; bigBucket := 5; }
        or { action := EMPTY_BIG; bigBucket := 0; }
        or {
             action := BIG_TO_SMALL;
             water_to_pour := Min(3 - smallBucket, bigBucket);
             smallBucket := smallBucket + water_to_pour;
             bigBucket := bigBucket - water_to_pour;
           }
  }
```

C-syntax forms: `if (e) { ... } else { ... }`, `while (e) { ... }`, `either { ... } or { ... }`, `with (v \in S) { ... }`, `await e;`.

### 9. Operators

TLA+'s ([Part I section 9](#9-operators)) plus `:=` and `||` as statement syntax.

### 10. Errors

`assert e` (TLC fails with the location), `print e`, and the reserved label `Error`. A blocked `await` is not an error unless every process is blocked (deadlock).

### 11. Effects, async and concurrency

Labels are the unit of atomicity: everything from one label to the next is one TLA+ action. Rules (enforced by the translator; summarized here, not re-checked against the manual text): the first statement of a body, a `while`, a statement after `call`/`return`/`goto` or after an `if`/`either` containing a label, must be labelled; a variable may be assigned at most once between labels. `-label` makes the translator add missing labels.

```tla
\* (real, test-model/pcal/DiningPhilosophers2.tla, abridged) processes and fairness, P-syntax
fair process DummyProcessSet \in -3..0      \* a set of processes, one per element; self is the element
 begin dp1: skip ;
 end process

fair process DummySingleProc = -42          \* a single process with id -42
  begin dp1: skip ;
  end process;

fair process Proc \in 1..(N-1)
begin
l1 : while TRUE
       do      when sem[self] = 1 ;
               sem[self] := 0 ;
       fox :+ when sem[(self-1) % N] = 1 ;  \* ":+" : strong fairness for this label's action
            sem[(self-1) % N] := 0 ;
       e  :+ skip ;
      end while ;
end process
```

```tla
\* (sketch) fairness forms
--fair algorithm A        \* uniprocess: weak fairness of Next
fair process P \in S      \* weak fairness of each process
fair+ process P \in S     \* strong fairness of each process
process (P \in S)         \* C-syntax header; "fair process (P = 1)" likewise
L:- x := 1;               \* exclude this label's action from the process's fairness (since PlusCal 1.5)
\* translator flags: -wf, -sf, -wfNext, -nof, -termination (adds PROPERTY Termination)
```

### 12. Ownership and memory syntax

None.

### 13. Modules and visibility

One algorithm per module; it sees the module's constants and definitions above it, and the `define` block sees the algorithm's variables. Visibility is TLA+'s.

### 14. Metaprogramming syntax

PlusCal is itself a translation. `macro` is the only substitution mechanism inside it.

### 15. Specification and proof syntax

None inside PlusCal: invariants go in `define` or after the translation, and refer to the generated `pc` variable.

```tla
\* (real, test-model/dekker.tla) an invariant over the program counter
define
  AtMostOneCritical == \A t1, t2 \in Threads:
    t1 /= t2 => ~(pc[t1] = "CS" /\ pc[t2] = "CS")
end define;
```

### 16. Foreign interface

None.

### 17. Language-specific forms: what the translation produces

```tla
\* (real, test-model/dekker.tla translation, abridged)
VARIABLES flag, next_thread, pc
P2_1_2(self) == /\ pc[self] = "P2_1_2"
                /\ next_thread = self                       \* await = a guard
                /\ pc' = [pc EXCEPT ![self] = "P2_1_3"]
                /\ UNCHANGED << flag, next_thread >>
Next == (\E self \in Threads: thread(self)) \/ Terminating
Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Threads : WF_vars(thread(self))
```

One action per label, `pc` as a function from process ids to label names (`"Done"` when finished), `UNCHANGED` for untouched variables, a `stack` variable when procedures are used, and a `Terminating` disjunct so a finished algorithm is not reported as a deadlock.

### 18. A complete file

```tla
\* (sketch) Peterson's mutual exclusion, C-syntax
---------------------------- MODULE Peterson ----------------------------
EXTENDS Naturals, TLC
(* --algorithm Peterson {
  variables flag = [i \in {0, 1} |-> FALSE], turn = 0;
  define {
    MutualExclusion == ~(pc[0] = "cs" /\ pc[1] = "cs")
  }
  fair process (proc \in {0, 1})
    variables other = 1 - self;
  {
    a1: while (TRUE) {
          skip;                                         \* non-critical section
    a2:   flag[self] := TRUE;
    a3:   turn := other;
    a4:   await (flag[other] = FALSE) \/ (turn = self);
    cs:   assert pc[other] # "cs";                       \* critical section
    a5:   flag[self] := FALSE;
        }
  }
} *)
\* BEGIN TRANSLATION
\* END TRANSLATION
Liveness == \A p \in {0, 1} : (pc[p] = "a2") ~> (pc[p] = "cs")
=========================================================================
\* Peterson.cfg:   SPECIFICATION Spec   INVARIANT MutualExclusion   PROPERTY Liveness
```

### 19. Syntax that changed recently or is unstable

`--fair algorithm` and per-label `:+`/`:-` came in PlusCal 1.5+ (the parser notes "Version 1.5 allowed `fair` to appear here"); 1.8.0 added translation checksums and a reworked divergence warning. The language is otherwise stable.

---

## Part III: Quint

### 1. Lexical structure

```quint
// (sketch)
#!/usr/bin/env quint            // optional hashbang, first line only (since v0.22.2)
// line comment
/* block comment (not nested) */
/// doc comment, attached to the next declaration
module counter {
  var n: int
  action init = n' = 0;         // ';' after a definition is optional
}
```

Identifiers match `[a-zA-Z_][a-zA-Z0-9_]*` (a leading `_` needs another character); qualified names use `::` (`Inner::x`). Layout is free (no indentation rules, no required semicolons). Names may be shadowed. Type variables are lower-case identifiers (conventionally single letters); uninterpreted type names are conventionally `CAPS`.

Keywords (from `Quint.g4`):

```
module const var assume type val def pure action run temporal nondet
import export from as  if else match all any  and or iff implies leadsTo
int str bool Set List true false  invariant observation
```

Reserved, never usable as names: `and or iff implies leadsTo match import export` and the literal tokens of the grammar (`module`, `val`, `if`, ...). Contextual, usable as names since v0.26.0/v0.34.0: `from as Set List invariant observation`. `not`, `Bool`, `Int`, `Nat` are ordinary built-ins.

### 2. Literals

```quint
// (sketch)
0  42  1_000_000  0xFF  0xAB_CD     // unbounded integers; decimal or hex, '_' separators
"hello"                             // strings: no escapes ("Strings cannot be escaped", Quint.g4)
true  false
Bool  Int  Nat                      // the sets Set(false, true), all integers, all naturals
()                                  // unit (the empty tuple)
(1, "a", true)                      // tuple
{ name: "p1", stage: 0 }            // record (n >= 1 fields)
Set(1, 2, 3)   Set()                // set
[1, 2, 3]   []   List(1, 2)         // list (0-indexed)
Map("a" -> 1, "b" -> 2)   Map()     // map
1.to(10)                            // set range, inclusive: 1..10
range(0, 5)                         // list range, end exclusive: [0, 1, 2, 3, 4]
Some(3)   None                      // sum-type constructors (user-declared)
```

No floats, chars, bytes, regexes or string interpolation.

### 3. Bindings and declarations

```quint
// (sketch)
const N: int                         // a parameter (TLA+ CONSTANT); type required
const PROCS: Set[str]
var clock: int                       // a state variable; type required
assume AtLeast4 = N >= 4             // an assumption about constants
assume _ = PROCS.size() > 0          // anonymous

pure val Nodes: Set[int] = 1.to(10)  // a constant value
val isPositive = clock >= 0          // a value that depends on the state

def f(x) = {                         // nested definitions, scoped to the body
  val x2 = x * x
  pure def plus(a, b) = a + b
  plus(x2, 1)
}
def g(x) = def add(n) = n + x; add(1)   // ';' to define and use on one line

val (a, b) = (1, 2)                  // tuple destructuring (since v0.30.0)
val { name, stage } = someRecord     // record destructuring (since v0.30.0)
```

Nothing is mutable except `var`s, through `x' = e` in actions. Definition order is free within a module.

### 4. Functions

```quint
// (sketch)
pure def max(x: int, y: int): int = if (x > y) x else y   // fully annotated
pure def fst(x: a, y: b): a = x                            // polymorphic via type variables
def hasExpired(t) = clock >= t                             // types may be inferred
pure def F(G: a => b, x: a): b = G(x)                      // operator parameter (higher-order)

S.map(x => x + 1)                  // lambda, one parameter
S.fold(0, (acc, x) => acc + x)     // two parameters
pairs.map(((k, v)) => k)           // one tuple parameter, unpacked
S.map(_ => 0)                      // ignored parameter

max(1, 2)                          // normal form
1.max(2)                           // UFCS: e1.f(e2, ...) is f(e1, e2, ...)
S.size()                           // parentheses required even with no further arguments
iadd(1, 2)  1.iadd(2)  1 + 2       // infix operators also have mnemonic names
```

No recursion ("no recursive operators"; use `fold`, `foldl`, `foldr`). Lambdas can only be passed as arguments, never stored or returned. No default, named or variadic parameters; no partial application.

### 5. Types

```quint
// (sketch)
bool  int  str                       // basic
MY_TYPE                              // uninterpreted (declared with `type MY_TYPE`)
a  b  z                              // type variables
Set[int]   List[str]                 // collections
(int, str)   ()                      // tuple, unit
{ name: str, age: int }              // record
{ name: str | r }                    // record with a row variable: "at least name"
str -> int                           // map (TLA+ function)
(int, int) => bool                   // operator type
int => bool                          // one-argument operator type
Option[int]                          // application of a polymorphic alias
```

No literal types, untagged unions, intersections, refinement or dependent types, kinds or type-level operators. Built-in operators are monomorphic per kind (`iadd` on `int`); there are no type classes.

### 6. Data type declarations

```quint
// (sketch)
type Temperature = int                          // alias
type Pair = (int, int)
type Option[a] =                                // polymorphic sum type
  | Some(a)
  | None
type Stage = Working | Prepared | Committed | Aborted    // enumeration = nullary constructors
type Message = CoordinatorAbort | CoordinatorCommit | ParticipantPrepared(str)
type MY_TYPE                                    // uninterpreted type, no constructors
type Generic[other] = { foo: int | other }      // row-polymorphic record alias (real form, genericRowParam.qnt)
```

Each constructor takes at most one argument (use a tuple or record for more). No classes, interfaces, traits or deriving.

### 7. Patterns

```quint
// (sketch)
match opt {
  | Some(x) => x          // constructor with a binder
  | None => 0             // nullary constructor
}
match msg {
  | ParticipantPrepared(_) => 1    // ignore the payload
  | _ => 0                         // wildcard arm
}
pairs.map(((a, b)) => a + b)       // tuple pattern in a lambda parameter
val (x, y) = pair                  // destructuring in a definition (v0.30.0)
val { foo, bar } = rec
```

Patterns are one level deep: no nested, literal, guard, or-patterns, ranges or `as`. `match` must be exhaustive.

### 8. Expressions and control flow

```quint
// (sketch)
if (x > 0) "pos" else if (x < 0) "neg" else "zero"   // always with else
match e { | A(v) => v | B => 0 }
and { p, q, r }          or { p, q }                  // braced n-ary and/or (non-action)
all { a1, a2 }           any { a1, a2 }               // braced action and/or (section 11)
{ e }                                                 // braces put e in Action mode
( e )                                                 // parentheses: e must not be an action
S.fold(0, (acc, x) => acc + x)                         // iteration is folding
l.foldl(0, (acc, x) => acc + x)                        // left fold over a list
```

No loops, comprehensions syntax, early return, `break` or `do`-notation. `case` was removed (series of `if`/`else` instead).

### 9. Operators

Precedence, highest first (from `Quint.g4`'s `expr` rule, whose alternative order defines priority, and `lang.md`):

| Priority | Form | Notes |
| --- | --- | --- |
| 1 | `e.f(args)` `e.f` | dot call, field access, `t._1` |
| 2 | `x => e` | lambda |
| 3 | `f(args)` | normal call |
| 4 | `l[i]` | list index |
| 5 | `i ^ j` | power, right-associative |
| 6 | `-i` | unary minus |
| 7 | `*` `/` `%` | integer, left |
| 8 | `+` `-` | integer, left |
| 9 | `>` `<` `>=` `<=` `!=` `==` | relations (a lone `=` is error QNT006) |
| 10 | `x' = e` | delayed assignment |
| 11 | `and { }` then `p and q` | |
| 12 | `or { }` then `p or q` | |
| 13 | `iff` | |
| 14 | `leadsTo` | temporal (since v0.32.0) |
| 15 | `implies` | |
| 16 | `match` | |
| 17 | `all { }` `any { }` | actions |
| 18 | `k -> v` | pair (for `Map(...)`) |
| 19 | `( )` `{ }` `[ ]` forms, `if` | lowest |

Mnemonic names (normal form): `eq neq not and or iff implies iadd isub imul idiv imod ipow iuminus ilt igt ilte igte ite assign actionAll actionAny`. Users cannot define operator symbols.

### 10. Errors

```quint
// (sketch)
assert(x >= 0)                     // action mode: a runtime error if false
action withdraw(n: int): bool = all { balance >= n, balance' = balance - n }   // a false guard disables the action
pure def require(cond: bool): bool = cond          // (real, examples/spells/basicSpells.qnt)
```

Out-of-domain operations (`head([])`, `m.get(k)` for a missing key) are runtime errors in the simulator. There are no exceptions, `Result` types or `try`.

### 11. Effects, async and concurrency

Every definition has a **mode**, given by its qualifier and checked by the effect system:

```quint
// (sketch)
pure def p(x: int): int = x + 1        // Stateless: parameters only
def s(x: int): bool = clock > x        // State: may read vars
action tick = clock' = clock + 1       // Action: may assign vars with x' = e
temporal live = eventually(clock > 3)  // Temporal
run scenario = init.then(tick)         // Run: sequences actions
nondet i = oneOf(0.to(10))             // Non-determinism: only inside an action body
```

Actions:

```quint
// (sketch)
x' = e                                // delayed assignment; at most once per variable per step
assign(x, e)   x.assign(e)
all { guard, x' = 1, y' = y }         // conjunction; evaluated left to right, undone if any is false
any { A, B, C }                       // nondeterministically executes one enabled action
action next = {
  nondet i = 0.to(10).oneOf()         // pick a value; empty set disables the action
  all { i > n, n' = i }
}
nondet S: Set[int] = apalache::generate(4)   // Apalache only: a symbolic value, collections of size <= 4
```

Runs (scenarios and tests):

```quint
// (real, lang.md)
run run2 = (Init).then(Positive).then(Positive).then(ByThree).then(Even)
run test = (x' = 0).then(3.reps(_ => x' = x + 1)).then(assert(x == 3))
run expectConditionOkTest = (n' = 0).then(n' = 3).expect(n == 3)
// A.fail() is true iff A is disabled
```

Temporal operators:

```quint
// (sketch)
always(P)   eventually(P)   next(e)            // [] <> and prime (next only in temporal mode)
A.orKeep(vars)                                 // [A]_vars
A.mustChange(vars)                             // <A>_vars
enabled(A)                                     // ENABLED A
weakFair(A, vars)   strongFair(A, vars)        // WF_vars(A), SF_vars(A)
P leadsTo Q                                    // P ~> Q (v0.32.0)
P.guarantees(Q)                                // -+->  (in lang.md, absent from builtin.md: unverified)
existsConst(x => P)  forallConst(x => P)  chooseConst(x => P)   // unbounded; same caveat
temporal t = always((next(x) > x).orKeep(x))   // an action property
```

No async, tasks, channels or cancellation.

### 12. Ownership and memory syntax

None.

### 13. Modules and visibility

```quint
// (sketch)
module Math { pure def sqr(x) = x * x }
module A {
  import Math.sqr                          // one name
  import Math.*                            // all names
  import Math as M                         // qualified: M::sqr
  import Voting.* from "./voting"          // from another file (path without .qnt)
  import Voting(Value = Set(0, 1), Acceptor = Acceptor) as V   // instance, constants substituted
  import two_phase_commit(participants = Set("p1", "p2", "p3")).*   // anonymous instance (real form)
  export Math.*                            // re-export (imports are not re-exported by default)
  val Inner::x2 = 1                        // a qualified name without a nested module
}
```

Modules cannot nest; a file may hold several. There are no visibility modifiers (a proxy module `A::Impl` imitates hiding), no packages and no package manager.

### 14. Metaprogramming syntax

None: no macros, quotes or attributes. Every operator also has a string-keyed normal form meant for tools:

```quint
// (real, lang.md)
r.fieldNames()            // DOMAIN r
field(r, "fld")           // r.fld
variant("L_k", x)         // L_k(x)
matchVariant(L_k(x), "L_1", (x_1) => e_1, ..., (x_n) => e_n)
q::debug("new x:", x + 1) // prints and returns its second argument (builtin.md)
```

Quint's Lean elaborator (`quint_module "spec.qnt"`) is Lean syntax, not Quint ([metaprogramming](metaprogramming.md#quints-lean-elaborator-compile-time-code-generation-in-the-other-direction)).

### 15. Specification and proof syntax

```quint
// (sketch; keywords since v0.34.0)
invariant noOverdraft = balances.keys().forall(a => balances.get(a) >= 0)   // checked in every state
observation someCommit = stages.keys().exists(p => stages.get(p) == Committed)   // must be reachable
temporal commitStays = always(stage == Committed implies always(stage == Committed))
run happyPathTest = init.then(step).expect(noOverdraft)                    // `quint test` runs *Test
assume Bound = N <= 5
```

No theorems or proofs in Quint itself ("There are no theorems"); proofs go through Lean (`--backend veil --proofs`) or TLA+ and TLAPS. `invariant`/`observation` are `val`s collected by name; older specs use a plain `val` with `--invariant name`.

### 16. Foreign interface

None (RFC007 decided against foreign calls). `apalache::generate` and `q::debug` are the only tool-specific built-ins.

### 17. Language-specific forms: the built-in operator catalogue

```quint
// (sketch; names from builtin.md)
// sets
S.exists(x => P)  S.forall(x => P)  e.in(S)  S.contains(e)  S.union(T)  S.intersect(T)
S.exclude(T)  S.subseteq(T)  S.map(f)  S.filter(p)  S.fold(init, f)  S.powerset()
S.flatten()  S.allLists()  S.allListsUpTo(n)  S.getOnlyElement()  S.chooseSome()
S.oneOf()  S.isFinite()  S.size()  tuples(S, T)
// maps
m.get(k)  m.keys()  S.mapBy(k => v)  pairs.setToMap()  S.setOfMaps(T)
m.set(k, v)  m.setBy(k, old => old + 1)  m.put(k, v)
// lists
l.append(e)  s.concat(t)  l.head()  l.tail()  l.length()  l[i]  l.nth(i)  l.indices()
l.replaceAt(i, e)  l.slice(from, to)  l.select(p)  l.foldl(init, f)  l.foldr(init, f)
// records and tuples
r.f  { ...r, f: e }  r.with("f", e)  r.fieldNames()  t._1  t._2  item(t, 1)
// integers
+ - * / % ^  <  >  <=  >=  m.to(n)
```

The `spells` library (`examples/spells/basicSpells.qnt`) adds `require`, `max`, `min`, `abs`, `setAdd`, `setRemove`, `has`, `getOrElse`, `mapRemove`, `values`, `sortList`, `find`, `unwrap`, `filterMap` and others, imported like any module.

### 18. A complete file

```quint
// (sketch) bank.qnt
/// Accounts that accept deposits and refuse overdrafts
module bank {
  const ACCOUNTS: Set[str]
  const MAX_AMOUNT: int

  type Op = Deposit(int) | Withdraw(int)
  type Entry = { account: str, op: Op, ok: bool }

  var balances: str -> int
  var log: List[Entry]

  /// The new balance, and whether the operation was applied
  pure def applyOp(balance: int, op: Op): (int, bool) = match op {
    | Deposit(n) => (balance + n, true)
    | Withdraw(n) => if (n <= balance) (balance - n, true) else (balance, false)
  }

  action init = all {
    balances' = ACCOUNTS.mapBy(_ => 0),
    log' = [],
  }

  action perform(a: str, op: Op): bool = {
    val (newBalance, ok) = applyOp(balances.get(a), op)
    all {
      balances' = balances.set(a, newBalance),
      log' = log.append({ account: a, op: op, ok: ok }),
    }
  }

  action step = {
    nondet a = ACCOUNTS.oneOf()
    nondet n = 1.to(MAX_AMOUNT).oneOf()
    nondet op = Set(Deposit(n), Withdraw(n)).oneOf()
    perform(a, op)
  }

  invariant noNegatives = ACCOUNTS.forall(a => balances.get(a) >= 0)
  observation someRefused = log.indices().exists(i => not(log[i].ok))
  temporal logGrows = always((next(log.length()) >= log.length()).orKeep(log))
}

module bank_two {
  import bank(ACCOUNTS = Set("alice", "bob"), MAX_AMOUNT = 3).*

  run refusedOverdraftTest =
    init
      .then(perform("alice", Deposit(2)))
      .then(perform("alice", Withdraw(3)))
      .expect(balances.get("alice") == 2 and not(log[1].ok))

  run randomStepsTest = init.then(5.reps(_ => step)).expect(noNegatives)
}

// quint test bank.qnt --main bank_two
// quint run bank.qnt --main bank_two --invariants noNegatives
// quint verify bank.qnt --main bank_two --backend tlc
```

### 19. Syntax that changed recently or is unstable

| Change | Version |
| --- | --- |
| Doc comment right before a module's closing `}` accepted | v0.34.0 (fix) |
| `invariant` and `observation` definition qualifiers; `--witnesses` deprecated | v0.34.0 (2026-11-22) |
| `leadsTo` temporal operator | v0.32.0 (2026-03-31) |
| `val (a, b) = e` and `val { a, b } = r` destructuring | v0.30.0 (2026-01-19) |
| `from`, `as`, `List`, `Set` usable as identifiers; errors for reserved words | v0.26.0 (2025-07-14) |
| Optional hashbang line | v0.22.2 (2024-10-08) |
| `A.expect(P)` | v0.18.0 (2024-01-03) |
| `case` and `unchanged` removed; `'{ ... }` set syntax removed | before v0.14 (documented as removed in `lang.md`) |
| Unannotated operator parameters with deprecated return-annotation form (`deprecatedOperDef` in the grammar) | still accepted; scheduled for removal (issue #923) |

The CLI manual warns: "The language is still in active development, and breaking changes are to be expected."

---

## Sources

All read on 2026-12-20.

- SANY grammar `tlatools/org.lamport.tlatools/javacc/tla+.jj`, operator table `src/tla2sany/parser/Operators.java`, standard modules `src/tla2sany/StandardModules/*.tla`, TLC `src/tlc2/tool/impl/ModelConfig.java` and `src/tlc2/output/MP.java`, PlusCal `src/pcal/ParseAlgorithm.java` and `help.txt`, test models `test-model/DieHard.tla`, `test-model/dekker.tla`, `test-model/pcal/DiningPhilosophers2.tla` — tlaplus repository at `7c00e6c` (2026-12-15), https://github.com/tlaplus/tlaplus
- `general/docs/current-tools.md` (TLC module operators, cfg forms, `POSTCONDITION`), same repository
- tlaplus/Examples: `DieHard/DieHard.tla`, `DieHard.cfg`, `DieHard_proof.tla`, `transaction_commit/TwoPhase.tla` and `.cfg`, `PaxosHowToWinATuringAward/MCPaxos*.cfg`, https://github.com/tlaplus/Examples
- tlapm `examples/Euclid.tla`, https://github.com/tlaplus/tlapm
- Lamport, *Specifying Systems* (2002) and "Summary of TLA+", https://lamport.azurewebsites.net/tla/summary.pdf (precedence and layout rules; the PDF itself was not machine-readable for this page, so precedences come from `Operators.java`)
- PlusCal manual (P-syntax), https://lamport.azurewebsites.net/tla/p-manual.pdf (downloaded, not machine-readable here; PlusCal forms were checked against the parser and test models instead)
- Unicode: tlauc README https://github.com/tlaplus-community/tlauc, RFC https://github.com/tlaplus/rfcs/issues/5, "The current state of TLA+ development" https://ahelwer.ca/post/2025-05-15-tla-dev-status/
- Apalache docs (type annotations, `Apalache` and `Variants` modules), via this folder's [type-system](type-system.md) page; https://apalache-mc.org/docs/
- Quint repository at `6cd3bec` (2026-12-19): `quint/src/generated/Quint.g4`, `docs/content/docs/lang.md`, `builtin.md`, `quint.md`, `CHANGELOG.md`, `examples/spells/basicSpells.qnt`, `examples/classic/distributed/TwoPhaseCommit/two_phase_commit.qnt`, https://github.com/informalsystems/quint
