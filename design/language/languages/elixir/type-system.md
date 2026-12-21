# Elixir: type system

Back to [overview](overview.md).

Elixir values are dynamically typed BEAM terms: integers, floats, atoms, tuples, lists, maps, binaries, functions, pids, ports and references. Data is described by **patterns** and **guards**, which the VM checks at run time. Two static layers sit on top: **typespecs**, an Erlang annotation language checked only by the external tool Dialyzer, and, since v1.17, a **gradual set-theoretic type system** inside the compiler. That system interprets a type as the set of values it contains, so it has unions (`or`), intersections (`and`), negations (`not`) and a singleton type for every atom; it is sound, it inserts no runtime checks ("safe erasure"), and in v1.20 it infers types for every construct with no annotations. Users cannot yet write type signatures. There are no dependent or refinement types and no ownership in the types.

## 1. Values and data

Everything is an immutable term. The kinds are fixed by the VM; user "types" are conventions over them. **(real, Elixir getting-started "Basic types", "Lists and tuples", "Keywords and maps")**

```elixir
iex> 1          # integer (arbitrary precision)
iex> 0x1F       # integer
iex> 1.0        # float (IEEE 754 double)
iex> true       # boolean (the atom :true)
iex> :atom      # atom / symbol
iex> "elixir"   # string (a UTF-8 binary)
iex> [1, 2, 3]  # list (linked)
iex> {1, 2, 3}  # tuple (contiguous)
iex> %{name: "Ana", age: 7}   # map
```

A **struct** is a map with a `:__struct__` key naming its module and a fixed key set checked at compile time where it is constructed. **(real, getting-started "Structs", abridged)**

```elixir
defmodule User do
  defstruct name: "John", age: 27
end

iex> %User{oops: :field}
** (KeyError) key :oops not found expanding struct: User.__struct__/1
iex> is_map(%User{})
true
```

Records (tuples tagged with an atom) and keyword lists (`[a: 1, b: 2]`, a list of two-tuples) are the other structured conventions. OTP 29 added **native records** to Erlang (EEP 79): "a distinct type" rather than a tagged tuple, "experimental in Erlang/OTP 29" (OTP reference manual).

## 2. Numbers and text

Integers are unbounded (small ones are immediate machine words, others heap "bignums"); floats are doubles; there are no fixed-width integer types except in binary patterns. Strings are UTF-8 **binaries**; a **charlist** (`~c"abc"`) is a list of code points, the Erlang convention. **Bit syntax** constructs and matches binaries field by field. **(real, getting-started "Binaries, strings, and charlists")**

```elixir
iex> <<0, 1, x::binary>> = <<0, 1, 2, 3>>
iex> x
<<2, 3>>
iex> <<head::binary-size(2), rest::binary>> = <<0, 1, 2, 3>>
iex> head
<<0, 1>>
```

Bit-syntax segments carry size, type (`integer`, `float`, `binary`, `bits`, `utf8`…), signedness, endianness and unit. This is the BEAM's typed view of bytes, and it is checked at run time per segment.

## 3. Pattern matching and guards

`=` is a match, not an assignment; function heads are tried in order; `when` adds a **guard**, a restricted expression made only of BIFs the VM can evaluate without side effects. A guard that raises is treated as false. **(real, "Patterns and guards" reference)**

```elixir
def empty_map?(map) when map_size(map) == 0, do: true
def empty_map?(map) when is_map(map), do: false
```

`defguard` packages a guard expression as a macro usable in `when`. Guards matter for typing: they are the type tests the type system reads (§6, §8).

## 4. ADTs, unions and literals (dynamically)

There is no `data`/`enum` declaration. A sum type is a convention of tagged tuples and atoms; the tag is a literal atom. **(sketch)**

```elixir
# "Result" by convention
case File.read("a.txt") do
  {:ok, contents} -> contents
  {:error, :enoent} -> ""
  {:error, reason} -> raise File.Error, reason: reason
end
```

This is why singleton atom types were the first thing the type system implemented: the GenServer options type in the LMCS paper is `{:debug, debug()} or {:name, name()} or {:timeout or :hibernate_after, timeout()} or …` **(real, Castagna & Duboc LMCS 2026 §7.1)**.

## 5. Polymorphism: protocols and behaviours

A **protocol** is dispatch on the data's type (like a type class or a TypeScript interface implemented by data), resolved at run time and **consolidated** into a single dispatch function at build time. A **behaviour** is a module-level interface: a module declares `@behaviour` and must export the `@callback`s. **(real, getting-started "Protocols"; typespecs reference "Behaviours")**

```elixir
defprotocol Size do
  @doc "Calculates the size (and not the length!) of a data structure"
  def size(data)
end

defimpl Size, for: BitString do
  def size(string), do: byte_size(string)
end

defmodule Parser do
  @callback parse(String.t) :: {:ok, term} | {:error, atom}
  @callback extensions() :: [String.t]
end
```

Modules are atoms at run time, so a behaviour is satisfied by passing a module name; the compiler warns if a declared `@behaviour` misses a callback, and `@impl true` marks implementations.

## 6. Typespecs and Dialyzer (the old static layer)

Typespecs are Erlang's annotation language: `@type`, `@spec`, `@callback`. The compiler does not check them. **(real, typespecs reference)**

```elixir
defmodule StringHelpers do
  @typedoc "A word from the dictionary"
  @type word() :: String.t()

  @spec long_word?(word()) :: boolean()
  def long_word?(word) when is_binary(word) do
    String.length(word) > 8
  end
end
```

The reference now opens with a warning: "Typespecs are not set-theoretic types … Typespecs may be phased out as the set-theoretic type effort moves forward", and "there is no plan to support subsets of the `integer()` type such as positive, ranges or literals."

**Dialyzer** (Lindahl & Sagonas) infers **success typings**: an over-approximation of the values for which a function *can* succeed, so it reports only code that is certain to fail. The design-principles paper's summary: Dialyzer "guarantees no false positives, but may leave several bugs uncaught", and "lacks support for conditional types or intersection types to capture the relation between input and output types for functions". More on [verification](verification.md#1-dialyzer-success-typings).

## 7. Gradual typing: `dynamic()`, strong arrows, safe erasure

The new system is described in two papers (design principles 2024, formalization LMCS 2026) and implemented in `lib/elixir/lib/module/types/` (~17,000 lines of Elixir, of which `descr.ex` is ~8,900). Its three stated properties: **(real, "Gradual set-theoretic types" reference)**

> **sound** - the inferred and assigned by the type system align with the behaviour of the program
> **gradual** - Elixir's type system includes the `dynamic()` type … `dynamic()` type works as a range … in the absence of `dynamic()`, Elixir's type system behaves as a static one
> **developer friendly** - the types are described, implemented, and composed using basic set operations

### `dynamic()` is a range

A **gradual type** is one that may contain an unknown part. Elixir's `dynamic(t)` (written `dynamic() and t`) means "some subset of `t`, decided at run time": a call is accepted if it works for *at least one* type in the range, and rejected if it fails for all. **(real, same reference)**

```elixir
def negate(x) when is_integer(x), do: -x
def negate(x) when is_boolean(x), do: not x
# checked as (dynamic() -> dynamic()); inside the clauses x is
# dynamic() and integer() and dynamic() and boolean()
```

> If you call `Integer.to_string(var)`, and `var` has type `dynamic() and (atom() or integer())`, the type system will not emit a warning, because `Integer.to_string/1` works with at least one of the types.

And dynamic always floats to the root: `{:ok, dynamic()}` is rewritten to `dynamic({:ok, term()})`, so "it is harder to accidentally sneak `dynamic()` in a statically typed program."

### Strong arrows and safe erasure

**Erasure** means types leave no trace in compiled code. TypeScript is erased and unsound; sound gradual systems (Reticulated Python, Typed Racket) insert casts. Elixir's novelty is to be erased *and* sound by counting checks that already exist. A function type is **strong** if, applied to an argument *outside* its domain, the function still either returns a value in its codomain, fails a VM or guard check, or diverges. **(real, LMCS 2026 §1.2.2)**

```elixir
$ {term(), integer(), ..} -> integer()
def second(x), do: elem(x,1)                                  # weak: a non-integer can come back
def second_strong(x) when is_integer(elem(x,1)), do: elem(x,1) # strong: the guard checks it
def inc_second(x), do: elem(x,1) + 1                           # strong: the VM's + checks it
```

Applied to a `dynamic()` argument, `second` returns `dynamic()`, but `second_strong(dyn)` and `inc_second(dyn)` return `integer() and dynamic()`. The `$` signature syntax above is from the papers; **it is not accepted by any released compiler**.

The soundness statement: "If a closed expression is of type t, then it either diverges, or produces a value of type t, or fails on a dynamic check either of the virtual machine or inserted by the programmer." The paper proves three theorems: static soundness without uncertain projections, "ω-soundness" (warnings allowed), and gradual soundness (LMCS Theorems 2.3–2.5, 3.1–3.3).

### Propagating `dynamic()`

When a strong function is applied to a dynamic argument, the result is the codomain *intersected with* `dynamic()`. That keeps old code typeable: `negate(b)` has type `(integer() or boolean()) and dynamic()`, which can materialize to `integer()` where `+` needs it. Disabling this propagation on real code adds warnings: Blockscout 37→50, Ash 33→45, Livebook 4→6 (LMCS §8.5 table). **(real numbers, LMCS 2026)**

### Compared to TypeScript's `any` and `unknown`

| | Elixir | TypeScript |
| --- | --- | --- |
| Top type | `term()`: must be refined before use; a warning otherwise | `unknown`: an error until narrowed |
| Gradual type | `dynamic()`: a bounded range; uncertainty propagates into results; never unsound | `any`: an unchecked escape hatch; user type predicates (`x is T`) can lie |
| Subtyping | Semantic (set containment), complete for unions/intersections/negations | Syntactic; "intentionally designed to be unsound in certain … cases" (LMCS §9 quoting the TS handbook) |
| Soundness | Claimed and proved for the core calculus | Not a goal |
| Runtime checks inserted | None | None |

The papers' example of what syntactic subtyping misses: `{integer() or string(), boolean()}` and `{integer(), boolean()} or {string(), boolean()}` are equal sets, and Elixir accepts using either where the other is expected; "Typed Racket, Flow, or TypeScript … cannot deduce that t() is a subtype of s()" (design principles §2.2).

## 8. The type language in detail

### Basic types, atoms, booleans

Broad types (`integer()`, `float()`, `binary()`, `bitstring()`, `pid()`, `port()`, `reference()`) have no subsets in the implementation: "in Elixir we currently did not implement singleton types of integers, therefore integer is indivisible" (LMCS §7.1). Atoms are divisible: every atom is a type, and every atom type is a finite union or a cofinite "all atoms except" set. **(real, cheatsheet)**

```elixir
atom()          # all atoms
:ok             # one atom
boolean() = true or false
atom() and not nil
```

So Elixir has **literal types for atoms only**; no string, integer or float literal types.

### Tuples, lists

```elixir
{:ok, binary()}            # exactly two elements
{binary(), binary(), ...}  # at least two
list(integer())            # = empty_list() or non_empty_list(integer())
non_empty_list(integer(), atom())   # improper list [1, 2 | :foo]
```

### Maps: records and dictionaries in one type

A map type lists atom keys (required, `if_set` optional, or `not_set` absent), may be **open** (`...`) or closed, and may have **domain keys** (`integer() => binary()`), which are always optional. This unifies TypeScript's object types and index signatures, with the order of keys mirroring runtime override semantics. **(real, reference and cheatsheet)**

```elixir
%{name: binary(), age: integer()}                 # closed: exactly these keys
%{..., name: binary(), age: integer()}            # open
%{name: binary(), age: if_set(integer())}         # optional key
%{..., age: not_set()}                            # result type of Map.delete(map, :age)
%{atom() => binary(), root: integer()}            # all atom keys binary, except :root
```

Domain keys are limited to the top of each basic type: `%{list(integer()) => integer()}` is the same as `%{list() => integer()}`. The theory is Castagna's "Typing Records, Maps, and Structs" (ICFP 2023).

### Functions and intersections

Function types carry their arity (CDuce's functions are unary; Elixir needed `(t1, t2) -> t` so `is_function(f, 2)` has an exact type). A multi-clause function gets an **intersection** of arrows. **(real, reference)**

```elixir
(integer() -> boolean())
(binary(), binary() -> binary())
(integer() -> binary()) and (binary() -> atom())   # two clauses
```

The reference explains why intersection, not union: a function that maps integers to integers *and* booleans to booleans is in both sets. The union `(integer() or boolean()) -> (integer() or boolean())` is a strict supertype and loses the input/output correlation that `a + negate(b)` needs.

### Negation and difference

Negation is what makes clause-ordered narrowing exact: after `nil -> ...`, the next clause sees `t and not nil`. The inferred type for an untyped `test/1` in LMCS §1.2.4 shows negation at work: **(real)**

```elixir
$ ({term(), integer(), ..} -> integer()) and
  ({:int, term(), ..} -> term()) and
  ({boolean()} or {boolean(), not(integer()), ..} -> boolean()) and
  ({not(boolean() or :int), not(integer()), ..} -> not(boolean() or :int))
```

### Recursive and parametric types

The design paper describes type variables (`when a: term()`) with local inference and recursive types (`tree(a) = (a and not list()) or [tree(a)]`). The January 2026 roadmap says "our current implementation does not yet support recursive and parametric types", the main risk for v1.21–1.22. `main` now has a `recursive/2` constructor in `Descr` with tests for `linked_list(T) = {T, linked_list(T)} | nil` (`recursive_test.exs`), so the work is in progress; it is not exposed to users.

## 9. Inference and narrowing, release by release

| Release | Added | Source |
| --- | --- | --- |
| 1.17 (Jun 2024) | Set-theoretic types for atoms, maps, structs, broad types; inference from patterns in one function; warnings only | LMCS §7.3 |
| 1.18 (Dec 2024) | Tuples, lists, `dynamic()`, type checking of local and remote calls, gradual inference of patterns and return types | LMCS §7.3 |
| 1.19 (Oct 2025) | Anonymous functions and captures, protocol dispatch and implementations, operators feed inference | LMCS §7.3; 1.19 blog |
| 1.20 (Jun 2026) | "Type inference of all language constructs": guards, whole-body inference, occurrence typing across `case`/`cond`/`with` clauses, domain keys, typed `Map` module, redundant-clause and dead-code detection, inference across dependencies | `CHANGELOG-1.20` |
| 1.21 (rc, Nov 2026) | Performance; refinement across `or`/`||`, through assigned booleans (`y = is_integer(x); if y, ...`), pins with singleton types, precise `case` on literals | `CHANGELOG-1.21` |

What is inferred: functions in the current module, Elixir's standard library and dependencies. Calls to *other modules of the same project* are treated as `dynamic()`, "to balance … trade-offs" of incremental compilation (reference, "Type inference").

### Real inference examples (1.20)

**(real, `CHANGELOG-1.20`)**

```elixir
def example(x) when is_map_key(x, :foo)          # x : %{..., foo: dynamic()}
def example(x) when not is_map_key(x, :foo)      # x : %{..., foo: not_set()}
def example(x) when tuple_size(x) < 3            # elem(x, 3) is now a warning

def add_foo_and_bar(data) do
  data.foo + data.bar                            # data : map with :foo, :bar of integer() or float()
end

case System.get_env("SOME_VAR") do
  nil -> :not_found
  value -> {:ok, String.upcase(value)}           # value : binary(), nil removed
end

Map.put(map, :key, 123)       #=> %{..., key: integer()}
Map.replace(map, :key, 123)   #=> %{..., key: if_set(integer())}
```

## 10. Real warnings

Cross-module key requirement, from the 1.20 changelog: **(real)**

```text
    warning: incompatible types given to User.name/1:

        User.name(%{})

    given types:

        %{name: not_set()}

    but expected one of:

        dynamic(%{..., name: term()})

    type warning found at:
    │
 16 │     User.name(%{})
    │         ~
    │
    └─ lib/calls_user.ex:7:5: CallsUser.calls_name/0
```

From the compiler's own test suite (`lib/elixir/test/elixir/module/types/expr_test.exs`, `main`): **(real)**

```text
incompatible types given to Kernel.hd/1:

    hd([])

given types:

    empty_list()

but expected one of:

    non_empty_list(term(), term())
```

```text
the following clause is redundant:

    "foo" ->

previous clauses have already matched on the following types:

    binary()
```

```text
the following clause cannot match because the previous clauses already matched all possible values:

    other ->

it attempts to match on the result of:

    System.get_env(x)

which has the already matched type:

    dynamic(nil or binary())
```

```text
unknown key .foo_bar in expression:

    x.foo_bar

the given type does not have the given key:

    dynamic(%URI{
      scheme: term(),
      authority: term(),
      ...
    })

where "x" was given the type:

    # type: dynamic(%URI{})
    # from: types_test.ex:LINE-4:43
    x = %URI{}
```

The traces ("where x was given the type … from …") are the UX answer to cascading-inference errors. Other headlines in the suite: "this guard will never succeed", "the following pattern will never match", "comparison between distinct types found", "the "do" branch of "if" will never execute".

### Documented false positives

The reference lists two: `for` comprehensions are assumed to run at least once (so `for _ <- list, do: Atom.to_string(x)` followed by `x + 1` warns even if `list` is empty), and struct update syntax `%User{user | name: ...}` warns unless `user` is statically known to be a `User`.

## 11. Implementation

Types are `Descr` maps of disjoint components: a bitmap for indivisible types, finite/cofinite sets for atoms, unions of tuple shapes, and **BDDs** (binary decision diagrams: trees whose paths are conjunctions of arrows and negated arrows) for functions and maps. A gradual type is stored as two static types, its minimal and maximal materialization, so every operation stays component-wise. **(real, `lib/module/types/descr.ex`, header)**

```elixir
# The descr contains a set-theoretic implementation of types.
# Types are represented as maps of non-overlapping unions.
# A bitmap is used to represent non-divisible types. All other
# types require specific data structures.
@bit_binary 0b1
@bit_bitstring_no_binary 0b10
@bit_empty_list 0b100
@bit_integer 0b1000
...
```

Cost, measured by the authors on real codebases with v1.19 (LMCS §7.3): Remote (>1M LoC, 24,292 modules) 19.5 s type checking of 228.8 s total compilation (8.5%); Phoenix 0.029 s of 0.461 s (6.3%); Livebook 0.102 s of 3.05 s. The 2025–2026 blog posts on "lazy BDDs" are performance work on this representation.

## 12. Precision evidence

The LMCS paper ports Guo & Greenman's If-T narrowing benchmark: "The Elixir adaptation satisfies 12 of the 13 core benchmark items. The only remaining miss is alias" (a boolean saved in a variable then tested). v1.21 adds refinement "through the assignments in conditionals, such as `y = is_integer(x); if y, do: x, else: x`", which addresses that miss (not re-measured in the paper). The type checker found a real bug in Phoenix (an exception handler reading `.message`, which not every exception struct has) and dozens of lines of dead code in Postgrex, FLAME and LiveView (LMCS §7.3, §8.1).

## 13. Dependent and refinement types

None. There are no value-indexed types, no integer subsets ("no plan to support subsets of the `integer()` type such as positive, ranges or literals" for typespecs; integers are indivisible in the new system), and no proofs. The closest things are guards (runtime refinements the type system reads) and `is_integer/3` (OTP 29, a range guard).

## 14. Ownership and linearity in the types

None. All terms are immutable and shareable within a process; processes isolate mutation. Resources (files, sockets) are processes or ports, owned by a process and closed when it dies ([memory](memory.md#9-resources-that-are-not-memory)).

## 15. Soundness and known holes

| Item | Status |
| --- | --- |
| Theorem | Proved for "Core Elixir" (λ-calculus with tuples, type-case, guards, multi-arity functions) in LMCS 2026, appendices B–F; records/maps and polymorphism are covered by other papers and "require no new ideas, only the re-establishment of some of our results" |
| Projections | `elem(t, i)` with a computed index may be out of range; such derivations use "ω-rules" and emit a warning |
| Unproved parts of the language | Messages and `receive`, processes, modules as values, behaviours: future work ("Typing the concurrency constructs and the actor model of Elixir is an obvious next step") |
| Implementation vs theory | The implementation restricts `(app?)` with a "compatibility" relation stricter than consistent subtyping, so applications that could only typecheck by materializing an argument to the empty type are rejected (LMCS §7.2.2) |
| Bugs | 1.21's changelog lists many fixed type-checker crashes and false positives; 1.21 used "property-based testing, fuzzing, and proof assistants … to uncover bugs in the compiler and the type system" |

## What to take / what to leave (options)

| Option | For | Against |
| --- | --- | --- |
| Semantic subtyping with `or`/`and`/`not` written with the language's own boolean operators | One vocabulary for guards and types; exact union/intersection laws | Decision procedure is expensive; error messages print large normalized types |
| Singleton atom types and cofinite atom sets | Tagged tuples type precisely without declaring ADTs | Only atoms; string/number literals left out |
| `dynamic()` as a range, propagated by intersection | Untyped code still gets warnings; no unsoundness | Precision depends on heuristics that change per release |
| Strong arrows | Sound erasure without inserted casts | Depends on the target runtime checking `+`, `elem`, etc. A JS target would make fewer functions strong |
| Arity in function types | Exact `is_function(f, n)` | A new interpretation of arrows in the theory |
| Inferring from guards, not annotations | Adoption with zero syntax change | No place for intent; users cannot state a contract yet |
| Keeping a separate typespec language | Ecosystem continuity | Two type notations; Elixir itself is moving away from it |

## Sources

- "Gradual set-theoretic types" reference and types cheatsheet, Elixir `main` (`lib/elixir/pages/references/gradual-set-theoretic-types.md`, `cheatsheets/types-cheat.cheatmd`), compared with the `v1.21` branch (identical except one typo): read in full.
- Typespecs reference, "Patterns and guards" reference, getting-started guides on basic types, binaries, structs, protocols: read in full.
- `CHANGELOG.md` for v1.17–v1.21 (https://github.com/elixir-lang/elixir/blob/v1.20/CHANGELOG.md etc.): release-by-release table, real inference examples and warning.
- `lib/elixir/lib/module/types/descr.ex` header and `lib/elixir/test/elixir/module/types/{expr,pattern,recursive}_test.exs`: real warnings, recursive-type progress.
- Castagna, Duboc, Valim, *The Design Principles of the Elixir Type System* (2024), https://arxiv.org/abs/2306.06391: intersections vs unions, maps, strong arrows, TypeScript comparison, roadmap.
- Castagna, Duboc, *Guard Analysis and Safe Erasure Gradual Typing* (LMCS 22(4), 2026), https://arxiv.org/abs/2408.14345: soundness statements, implementation, measurements, If-T results, TS/Flow/Sorbet comparison.
- Elixir blog, "Type inference of all constructs and the next 15 months" (2026-01-09): roadmap and risks.
- OTP 29.0 release notes and `system/doc/reference_manual/ref_man_native_records.md`: native records, `is_integer/3`.
