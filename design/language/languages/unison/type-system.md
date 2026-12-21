# Unison: type system

Syntax, data types and how they are hashed, records with rows, GADTs, and abilities in types. Back to [overview](overview.md). Handlers and the built-in abilities are on [effects](effects.md); type-level computation, rows' limits and universal equality on [metaprogramming](metaprogramming.md). Code marked *(sketch)* was not run or found verbatim in a source.

The type system is Dunfield–Krishnaswami bidirectional higher-rank inference, extended with abilities, and since 1.5 with GADTs and indexed abilities. It has no dependent types, refinements or typeclasses, and nothing in it proves anything.

---

## 1. Syntax essentials

### Definitions and signatures

The signature sits on its own line above the definition. It is optional and inferred when left out. A body is an indented block whose last expression is the result.

```unison
square : Nat -> Nat
square x =
  use Nat *
  x * x

sumUpTo : Nat -> Nat
sumUpTo n = if n < 2 then n else n + sumUpTo (n - 1)   -- 0 - 1 == 0 on Nat
```

The literals are `Nat` (64-bit unsigned), `Int` (always signed: `+4`, `-4`), `Float`, `Text`, `Char` (`?a`), `Bytes` (`0xsdeadbeef`), and hash references (`#ko93h54ens`). Evaluation is applicative-order call-by-value. `&&`, `||` and `if` are the only non-strict forms. Tail calls are eliminated, including mutual recursion.

### Delayed computations: `'`, `do`, `!`, `()`

`'T` is sugar for `() -> T`. A thunk is written `do e`, `'e` or `f _ = e`, and forced with `x()` or `!x`. Top-level values must be pure, so an effectful program is always a thunk.

```unison
readLine : '{IO, Exception} Text            -- a delayed computation

greet : '{IO, Exception} ()
greet = do
  name = readLine()                         -- or !readLine
  printLine ("Hello " ++ name)

delayed  = do Nat.increment 5               -- do delays everything to its right
delayed' = '(Nat.increment 5)               -- ' binds tighter than application
```

### Pattern matching and `cases`

`cases` is `x -> match x with`. Guards use `|`, as-patterns use `@`, and list patterns work from both ends because `List` is a finger tree.

```unison
describe : Optional Nat -> Text
describe = cases
  None                    -> "none"
  Some n | Nat.isEven n   -> "even"
  opt@(Some _)            -> "odd: " ++ Optional.toText opt

lastTwo : [a] -> Optional (a, a)
lastTwo = cases
  _ ++ [x, y] -> Some (x, y)      -- one side of ++ needs a known length
  _           -> None

twoCases : Nat -> Nat -> Text
twoCases = cases
  a, b | a === b -> "same"
  _, _           -> "different"
```

### Collections

Lists have literal syntax. `Map` and `Set` are library types built from lists, and both are ordered by key.

```unison
[0, 1, 2] List.++ [3]         -- concatenation
1 +: [2, 3] :+ 4              -- prepend / append
Map.fromList [(1, "a"), (2, "b")] |> Map.insert 3 "c"
Set.fromList ["🍎", "🍎", "🍊"] |> Set.toList     -- ["🍊", "🍎"]
```

Watch expressions (`> expr`) and `test>` watches are on [tooling](tooling.md#watch-expressions-instead-of-a-repl).

---

## 2. Data types and how they are hashed

### Structural vs unique

A `structural` type is identified by its shape alone: two declarations with the same shape are one type and share a hash. A `unique` type, which is the default, mixes a GUID into its hash, so two types with the same shape stay distinct.

```unison
structural type Optional a = None | Some a
structural type Maybe x    = Nothing | Just x      -- the SAME type: #5isltsdct9fhcrvu
-- UCM:  structural type Maybe x  (also named Optional)

type Suit      = Hearts | Spades | Diamonds | Clubs   -- unique (default)
type Direction = North | South | East | West          -- distinct from Suit
unique[a8f3c] type Pinned = Pinned Nat                -- explicit GUID (grammar: unique[<ident>])
```

The docs' warning case: `structural type Author = Author Text Nat (Set Genre)` and `structural type Book = Book Text Nat (Set Genre)` collapse into one type, and `bookFinder : Author -> [(Author, Book)] -> Optional Book` is printed back as `... -> Optional Author`. Abilities need the same choice: `structural ability` or `unique ability`. Anonymous records are always structural.

### What goes into a hash

The hash is SHA3-512 over the AST, written in base32hex (104 characters, usually shortened). Names are removed, binders become positional, and every dependency is replaced by its own hash. So a hash pins the exact transitive implementation.

```unison
increment : Nat -> Nat
increment n = n + 1
-- hashed form, roughly:  (#arg1 -> #a8s6df921a8 #arg1 1)      ← Nat.+ by hash
```

| Reference form | Meaning |
| --- | --- |
| `#x` | A term or type |
| `#x.n` | Member `n` of a mutually recursive cycle. Members are sorted by their hash with the cycle removed |
| `#x#c` | Constructor `c` of type `#x` (`#x.n#c` inside a cycle) |
| `##Nat` | A builtin |
| `foo#x` | A hash-qualified name, used to disambiguate |

A mutually recursive group is hashed as one unit. Recursive calls become de Bruijn indices of the cycle, each member is hashed, the members are sorted, and the whole is hashed again:

```
f x = g (x - 1)          $0 = { $0.0 x = …, $0.1 x = … }   -- sorted by member hash
g x = f (x / 2)          → #ccc.0 (g), #ccc.1 (f)
```

Names, comments and formatting are not part of the hash. Comments are not stored at all, and code is pretty-printed back from the AST. Docs are separate terms (`foo.doc`), so editing a doc never changes `foo`'s hash. Local definitions inside a block get no hash of their own. How names point at hashes in the store is on [tooling](tooling.md#names-are-pointers-the-store-is-append-only).

---

## 3. Anonymous records with rows (2.0)

These are new, and close to our design's rows ([§5.5](../../design.md#55-records-rows-unions-literals)). A record type needs no declaration. Fields are stored sorted by name, and a trailing row variable lets a function accept any wider record. The old declaration-based records (`type Pet = { age : Nat, ... }`, which generated `Pet.age.set` and similar functions) are deprecated.

```unison
person : {age: Nat, name: Text}
person = {age: 99, name: "Bob"}

person@name                               -- "Bob"
person@age.set 42                         -- {age: 42, name: "Bob"}
person@{age: @age + 1, name: "Bobby"}     -- update block; @age is the old value
{x: 5}@{x: Nat.toText @x}                 -- an update may change the field's type: {x: "5"}

setName : {name: Text | r} -> v -> {name: v | r}
setName = (@name.set)

flat : { a: Nat | { b: Text | rest } } -> { a: Nat, b: Text | rest }   -- partial nesting flattens

sum3 = cases {x: x, y: y, z: z} -> x + y + z
sum3 {extra: "ignored", x: 1, y: 2, z: 3}  -- 6: functions take supersets
```

A function with a record in negative position gets a row variable automatically, which is why `sum3` accepts the wider record. Constructor payloads are exact: `Point { x: 1, y: 2, z: 3 }` is an error. What rows cannot do (map, key, iterate) is on [metaprogramming](metaprogramming.md#what-rows-cannot-express).

---

## 4. GADTs (1.5)

A `where` declaration gives each constructor its own result type. A match then refines the index, and the exhaustiveness checker uses it. This is the only type refinement Unison has. Indices are ordinary types, never values, so a length-indexed vector needs Peano types, not `Nat`.

```unison
type Expr a where
  NatLit  : Nat -> Expr Nat
  BoolLit : Boolean -> Expr Boolean
  Add     : Expr Nat -> Expr Nat -> Expr Nat
  If      : Expr Boolean -> Expr a -> Expr a -> Expr a

eval : Expr a -> a                 -- signature required: the scrutinee type must be principal
eval = cases                       -- each arm learns a = Nat or a = Boolean
  NatLit n -> n
  BoolLit b -> b
  Add x y -> eval x + eval y
  If c t f -> if eval c then eval t else eval f

type Equ a b where
  Refl : Equ a a                   -- an equality witness, the closest thing to a proof term
```

`Equ` is a type-equality witness, but nothing consumes it as a proof.

---

## 5. Abilities in types

### Ability rows on arrows

`I ->{A, B} O`. A bare `A -> B` is ability-polymorphic, `{}` means pure, and the row is inferred as the union of what the body calls. Each arrow carries its own row, so a curried function can perform effects when it receives its first argument and then return a pure function.

```unison
stopIfTrue : (a ->{g} Boolean) -> a ->{g, Abort} a    -- {g} passes the caller's effects through
stopIfTrue p a = if p a then Abort.abort else a

List.map : (a ->{e} b) -> [a] ->{e} [b]               -- no map/traverse split

doesWork : Text ->{IO, Exception} Text -> Nat
doesWork a =
  printLine "effects after the first argument"
  b -> 42                                             -- the inner arrow is pure
```

### Indexed abilities (1.5)

An operation can fix the ability's index. Matching that operation refines the index, and a handler at a concrete index may omit operations that cannot occur there.

```unison
unique ability Eff a where
  emitNat  : Nat ->{Eff Nat} ()
  emitBool : Boolean ->{Eff Boolean} ()

onlyNat : Request {Eff Nat} r -> Nat     -- exhaustive with no emitBool case
onlyNat = cases
  { _ } -> 0
  { emitNat n -> _ } -> n
```

Declaring abilities, handlers and their limits are on [effects](effects.md).

---

## 6. What is missing

| Missing | What Unison has instead |
| --- | --- |
| Dependent types, refinements | GADT index refinement only; no values in types, no proofs |
| Literal types | None. `"GET"` has type `Text`, `80` has type `Nat`. Enumerations are nominal data types (`type Method = GET \| POST`); the only structural singleton is a nullary constructor of a `structural` type |
| Typeclasses | None. The docs list "ability `Monoid a`" and "record of functions" as candidates; implicits exist only as the unmerged PR #6238 ([metaprogramming](metaprogramming.md#implicits-and-derivers-prototypes-only)) |
| Type-level computation | None ([metaprogramming](metaprogramming.md#1-type-level)) |
| Checked partiality | `bug`, `Nat` subtraction that clamps at 0, IEEE `Float` |

## Scorecard

Summary of the facts above.

| Feature | Unison |
| --- | --- |
| Inference | Dunfield–Krishnaswami bidirectional, higher-rank, higher-kinded parameters; signatures optional except where GADT scrutinees need them |
| Kinds | `Type`, arrows between kinds, and abilities |
| Data | `structural` (identified by shape) or `unique` (GUID, default) |
| Records | Anonymous, structural, sorted by field name, row-polymorphic, type-changing update per named field (2.0) |
| GADTs / indexed abilities | Since 1.5; index refinement and exhaustiveness |
| Effects in types | Ability row per arrow, row variables, inferred |
| Dependent / literal / refinement types | None |
| Typeclasses | None (prototype only) |
| Identity | SHA3-512 of the name-free AST; cycles hashed as a unit |

## What we take

- **The hashing recipe**: positional binders, dependencies by hash, cycles hashed as a unit and sorted by member hash, docs and comments out of the hash. We should copy it outright for `content_hash` ([§13.1](../../design.md#131-identity)).
- **Structural vs unique**, now with GADTs and row-typed records alongside. It is evidence for "nominal by default, structural on request" ([open question 8](../../design.md#open-question-8-structural-vs-nominal-types)).
- **Abilities with row polymorphism `{g}`**, including the lesson that a single `map` with an effect variable removes the `map`/`traverse` split (handlers: [effects](effects.md#what-we-take)).

## What we leave

- **Unchecked partiality** (`bug`, `Nat` subtraction that clamps at 0, IEEE `Float`), and no refinements, laws or proofs. Unison is a model for the codebase and the runtime, not for the logic.

## Questions for us

1. Should `unique` types get their GUID from `@id`? Unison's GUID is effectively a stable id for types only. Do we generalize it to terms and resources ([§13.1](../../design.md#131-identity), [open question 8](../../design.md#open-question-8-structural-vs-nominal-types))?

## Sources

Unison docs (`https://www.unison-lang.org/docs/…`), read 2026-12-20: fundamentals/values-and-functions/*, fundamentals/control-flow/* (pattern matching, list patterns), fundamentals/data-types/{unique-and-structural-types, record-types, old-record-types, gadts}, fundamentals/abilities/{indexed-abilities, faqs}, the language-reference pages (literals, hashes, literal-hash-references, delayed-computations, match expressions and all pattern forms, types, kinds-of-types, function-types, abilities-in-function-types, the-typechecking-rule-for-abilities, user-defined-data-types, structural-types, unique-types), the-big-idea, tour/_big-technical-idea. unisonweb/unison trunk: `unison-src/transcripts/idempotent/new-records.md`, `docs/mcp/learn/lang/records.md`, `docs/mcp/learn/lang/data.md`; release notes 1.0.0–2.0.2. Full list: [overview](assessment.md#sources).
