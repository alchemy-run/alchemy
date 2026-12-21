# Flix: first-class Datalog

Flix embeds **Datalog**, a logic language of facts and rules over relations whose meaning is the least set of facts closed under the rules (the **minimal model**), as an ordinary expression form. A Datalog program is a value with a **row type** listing its predicates and their term types; programs are composed with `<+>`, populated from collections with `inject`, and solved with `query` or `solve`. The compiler checks predicate arities and types, the **range restriction** (every variable is bound by a positive atom), and **stratified negation** (no recursion through `not`) for programs that are only assembled at run time. Predicates can have **lattice semantics**, which turns Datalog into a fixpoint engine for program analyses and shortest paths. This page exists because a typed, composable query and policy sublanguage is a candidate component for IAM inference and for analysis over infrastructure graphs. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled.

---

## 1. A function implemented in Datalog

The common shape is **inject → program → query**. **(real, book `fixpoints.md`)**

```flix
def isConnected(s: Set[(Int32, Int32)], src: Int32, dst: Int32): Bool =
    let rules = #{
        Path(x, y) :- Edge(x, y).
        Path(x, z) :- Path(x, y), Edge(y, z).
    };
    let edges = inject s into Edge/2;
    let paths = query edges, rules select true from Path(src, dst);
    not (paths |> Vector.isEmpty)
```

`Edge` and `Path` are never declared; their types are inferred from use. `src` and `dst` in the `select` come from the lexical scope. `isConnected` is pure: solving has no effect.

## 2. Programs are values with row types

`#{ … }` is an expression. Its type lists every predicate it may contain, plus a row variable `r` that leaves it open for composition. **(real, book `fixpoints.md`)**

```flix
def getParents(): #{ ParentOf(String, String) | r } = #{
    ParentOf("Pompey", "Strabo").
    ParentOf("Gnaeus", "Pompey").
}

def withAncestors(): #{ ParentOf(String, String),
                        AncestorOf(String, String) | r } = #{
        AncestorOf(x, y) :- ParentOf(x, y).
        AncestorOf(x, z) :- AncestorOf(x, y), AncestorOf(y, z).
}

def main(): Unit \ IO =
    query getParents(), getAdoptions(), withAncestors(), withAdoptions()
        select (x, y) from AncestorOf(x, y) |> println
```

The book's design note: "The row polymorphic types are best understood as an over-approximation of the predicates that may occur in a constraint system … it does guarantee that it will not contain any fact or rule that refer to a predicate symbol `C`." The kind of `r` is `SchemaRow`, distinct from `RecordRow` (book `higher-kinded-types.md`).

The OOPSLA 2025 design paper says Flix tried three typing disciplines and chose the middle one. **(real, OOPSLA 2025 §4.1, abridged)**

| Discipline | Example | Verdict |
| --- | --- | --- |
| Nominal: global `rel Edge(Int32, Int32)` declarations | One type `Datalog` | "too limiting … cannot reuse the same name, e.g. `Edge`, with different arities or types"; removed (old `rel`/`lat` declarations no longer exist) |
| Structural: row types | `#{Edge(Int32, Int32), Path(Int32, Int32)}` | "This is the type system used in Flix today." |
| Structural with data dependencies | `(…rows…, {Path :- Edge})` | Would make stratification a type property, but "dependency graphs can become large … exposing the dependency graph breaks abstraction" |

## 3. Polymorphism and type classes

Term types can be type variables with trait constraints, so one rule set serves many element types. **(real, book `fixpoints.md`)**

```flix
def closure(): #{ LabelledEdge(String, l, String),
                  LabelledPath(String, l, String) } with Order[l] = #{
    LabelledPath(x, l, y) :- LabelledEdge(x, l, y).
    LabelledPath(x, l, z) :- LabelledPath(x, l, y), LabelledPath(y, l, z).
}
```

`Order[l]` is required because the solver stores relations in ordered B+ trees.

## 4. Getting data in and out

`inject e1, e2 into P/1, Q/2` turns any `Foldable` collection into facts; the arity is mandatory since 0.68 (book `for-llms.md`). `query p1, p2 select (x, y) from P(x, y)` solves the composed program and returns a `Vector`. `solve p project P` returns a solved program value that can be composed again, for pipelines of fixpoints. **(real, book `fixpoints.md`)**

```flix
let m = solve f1, r1 project ColorPath;
query m, r2 select (x, y) from ColorlessPath(x, y) |> println
```

The paper explains why `solve` is explicit rather than implied by composition: with negation, `solve(e1 <+> e2) <+> e3` and `solve(e1 <+> e2 <+> e3)` can differ, "As a result, the order of composition would influence semantics" (§4.2).

## 5. Rho abstraction: local predicates

`#(P1, …, Pn) -> e` hides every predicate of `e` except those listed. **(real, book `local-predicates.md`)**

```flix
def cyclic(): #{Edge(Int32, Int32), Cyclic(Int32)} =
    #(Edge, Cyclic) -> #{
        Path(x, y) :- Edge(x, y).
        Path(x, z) :- Path(x, y), Edge(y, z).
        Cyclic(x) :- Path(x, x).
    }
```

A later `query db, cyclic() select (x, y) from Path(x, y)` is rejected because `Path` is no longer in the type. The renaming cannot be done once at compile time: with `def f(x: t): #{A(Int32)} = #(A) -> #{ A(21). R(x). }`, the calls `f(123) <+> f("hello")` would put `R(123)` and `R("hello")` in one program, so "we must alpha-rename every time a rho abstraction is evaluated" (OOPSLA 2025 §3.7). This is the module system of the Datalog sublanguage: inputs and outputs in the type, intermediates private.

## 6. Expressions in rules

Rule heads and guards can call Flix functions; **functional predicates** let a function generate tuples without enumerating a relation. **(real, book `functional-predicates.md`, `if-then-else.md`)**

```flix
Path(x, z) :- Path(x, y), Edge(y, z), if (x != z).

R(p) :- P(b), Q(e), let p = primesInRange(b, e).
```

"Flix requires that `b` and `e` are positively bound." Functions used here must be pure (the rule language has no effects), which is what lets the solver evaluate rules in any order and in parallel.

## 7. Stratified negation

**(real, book `stratified-negation.md`)**

```flix
let rule = #{
    MovieWithoutDirector(title) :-
        Movie(title),
        DirectedBy(title, name),
        not StarringIn(title, name).
};
```

"Flix enforces that programs are stratified, i.e. a program must not have recursive dependencies on which there is use of negation. If there is, the Flix compiler rejects the program." Because programs are built at run time, this needs a whole-program analysis: Flix "adopts a lightweight context– and flow-insensitive whole program analysis enriched with type system information to statically ensure that every Datalog value constructed at runtime is stratified" (OOPSLA 2025 §3.10, citing Starup, Madsen, Lhoták, ECOOP 2023). The ECOOP paper argues "previous design choices in the Flix programming language have been suboptimal" and reports that the revised analysis "accepts a much broader range of programs". Being an over-approximation, it can reject programs that would be stratified at run time; the paper reports this did not "unfairly reject" its library case study (§9).

## 8. Lattice semantics

A predicate whose last term follows `;` holds a lattice element per key, combined by least upper bound. The lattice is a set of trait instances (`PartialOrder`, `LowerBound`, `JoinLattice`, `MeetLattice`). Shortest paths use `Down`, which reverses an order. **(real, book `lattice-semantics.md`)**

```flix
def shortestPaths(g: Set[(t, Int32, t)], o: t): Map[t, Down[Int32]] with Order[t] =
    let db = inject g into Edge/3;
    let pr = #{
        Dist(o; Down(0)).
        Dist(y; add(d1 , Down(d2))) :- Dist(x; d1), Edge(x, d2, y).
    };
    query db, pr select (x , d) from Dist(x; d) |> Vector.toMap
```

`fix` (from the ECOOP 2023 work) lets a lattice value be used in a relational position once its predicate is fully computed. **(real, OOPSLA 2025 §3.13)**

```flix
let pr = #{
    Degree("Kevin Bacon"; Down(0)).
    Degree(x; n + Down(1)) :- Degree(y; n), StarsWith(y, x).
    Layer(n; Set#{x}) :- fix Degree(x; n).
    Count(n, Set.size(s)) :- fix Layer(n; s).
};
```

The paper shows lattices as a "poor man's provenance": extend `Reachable(x, y)` to `Reachable(x, y; p)` with a lattice of shortest paths, and the solution carries one witness path. It warns that a lattice whose equality is coarser than the data (paths equal when lengths are equal) admits minimal models with "wrong" witnesses in theory, although "the Flix Datalog solver will never conjure lattice elements out of thin air" (§3.14). The compiler's keyword list includes `pquery` and `psolve` (`docs/HEAP-EFFECT-INFERENCE.typ`), which suggests provenance queries; the book does not document them, and I did not verify their semantics.

## 9. The solver

The solver is written in Flix and shipped in the standard library (`main/src/library/Fixpoint3/`). The paper summarizes it. **(real, OOPSLA 2025 §5.2, abridged)**

- Datalog is compiled at run time ("just-in-time") to a **RAM IR** (relational algebra machine), inspired by Soufflé, using **semi-naïve evaluation** (each round joins only the facts new in the previous round: "full, delta, and new" sets).
- Relations are concurrent B+ trees using Java's `StampedLock`.
- Join order is chosen by sampling the input and applying Selinger's algorithm; index selection follows Soufflé.
- "all rules within the same stratum can be evaluated in parallel."

Performance, as reported: moving 1M edges in and out (`inject`, a one-rule program, `query`) is "approximately 2x–3x slower" than `List.foldLeft` into a `Set`; on two reachability benchmarks of about 1M edges "Flix is approximately 8x to 13x slower than the Soufflé interpreter". The paper's own position: "Flix has always put ergonomics first and performance second." The 0.61 changelog notes a "completely new Datalog engine with much improved performance".

## 10. Why built in, not a library

The paper's list of what a library would lose. **(real, OOPSLA 2025 §3.16, abridged)**

- "the elegance and conciseness of Datalog syntax"
- "well-formedness; … programmers might accidentally construct malformed Datalog programs with unbound variables"
- "the structural row type system, which ensures that predicate symbols are used with consistent arity and term types and that relations and lattices are not confused"
- "the compile-time checks for the range restriction properties"
- "the compile-time checks for stratified negation"
- "several IDE features, including support for type-aware autocompletion of predicates"

Flix has no macro system, so there was no way to provide those as a library. This is the clearest case in Flix of a DSL that needed compiler support.

## 11. Applications in the literature

The OOPSLA 2025 paper implements Ullman's stratification algorithm (the compiler's own `UllmansAlgorithm.scala` phase is in Scala), Ford–Fulkerson maximum flow, and the IFDS and IDE interprocedural analysis frameworks as polymorphic, typed Datalog programs "that can be instantiated with any abstract domain". Earlier work used Flix lattices to write static analyses (PLDI 2016; ISSTA 2018). The paper's guidance on when to use it: when the problem "is simple and elegant to express using Datalog constraints. The most common use case is for graph queries", or when semi-naïve and parallel evaluation actually help.

## 12. Relevance to infrastructure and policy

IAM evaluation is Datalog-shaped: principals, actions and resources are relations, and "allowed" is a derived relation with explicit-deny as negation. **(sketch)**

```flix
def effective(): #{ Grant(String, String, String), Deny(String, String, String),
                    MemberOf(String, String), Allowed(String, String, String) | r } = #{
    Can(p, a, res) :- Grant(p, a, res).
    Can(p, a, res) :- MemberOf(p, g), Can(g, a, res).
    Allowed(p, a, res) :- Can(p, a, res), not Deny(p, a, res).
}
```

Flix would type this program, check that `Deny` is not recursive through `Can`, and allow it to be composed with facts injected from a deployment plan. What it does not give: proofs about the result (the answer is computed, not proved), quantifiers over infinite domains, or string patterns (`s3:Get*`) beyond what guard functions compute.

## 13. Options

| Option | Gain | Cost |
| --- | --- | --- |
| A logic sublanguage with row-typed program values | Composable, typed queries; private predicates via rho abstraction | A second semantics and evaluator; row types can be large |
| Static stratification of run-time-built programs | No run-time "not stratified" failure | Whole-program over-approximation; some valid programs rejected |
| Lattice predicates | Shortest paths, abstract interpretation, lightweight provenance | Lattice laws are unchecked (traits without verified laws) |
| Built-in syntax rather than a library | IDE support, checked well-formedness | Grows the compiler; without macros, every DSL needs the same treatment |
| Pure rule bodies | Parallel, reorderable evaluation | Cannot call effectful code from rules |

## Sources

- Book `fixpoints.md`, `stratified-negation.md`, `local-predicates.md`, `functional-predicates.md`, `lattice-semantics.md`, `if-then-else.md` (guards), `higher-kinded-types.md` (`SchemaRow`), `for-llms.md` (inject arity, removal of `rel`/`lat`): https://github.com/flix/book
- Madsen & Lhoták, "Flix: A Design for Language-Integrated Datalog", OOPSLA 2025 (Distinguished Artifact): https://plg.uwaterloo.ca/~olhotak/pubs/oopsla25b.pdf (§1, §3, §4, §5 read; §6–7 skimmed)
- Madsen & Lhoták, "Fixpoints for the Masses: Programming with First-Class Datalog Constraints", OOPSLA 2020: https://plg.uwaterloo.ca/~olhotak/pubs/oopsla20c.pdf (abstract and introduction read; the row-typed calculus is superseded in detail by the 2025 paper)
- Starup, Madsen, Lhoták, "Breaking the Negative Cycle: Exploring the Design Space of Stratification for First-Class Datalog Constraints", ECOOP 2023: https://plg.uwaterloo.ca/~olhotak/pubs/ecoop23.pdf (abstract, conclusion, evaluation summary)
- Madsen, Starup, Lhoták, "Flix: A Meta Programming Language for Datalog", Datalog 2.0 2022: https://ceur-ws.org/Vol-3203/short8.pdf (5 pages; read)
- Madsen, Yee, Lhoták, "From Datalog to Flix", PLDI 2016: https://plg.uwaterloo.ca/~olhotak/pubs/pldi16.pdf (abstract only, for history)
- Compiler source `https://github.com/flix/flix` commit `872d75c`: `main/src/library/Fixpoint3/`, `docs/CHANGELOG.md` (0.61 engine), `main/src/ca/uwaterloo/flix/language/phase/Stratifier.scala`, `PredDeps.scala` (phase names only)
