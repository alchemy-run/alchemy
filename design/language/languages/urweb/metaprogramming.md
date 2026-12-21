# Ur/Web: metaprogramming

Ur's metaprogramming is **type-level computation over records**, not macros. Field names have their own kind, type-level records can be concatenated and mapped by type-level functions, and a value called a **folder** lets ordinary code iterate over a record's fields in a fixed order. The type checker knows a handful of algebraic laws about `++` and `map` (commutativity, associativity, map fusion, map over concatenation) and applies them during unification, so generic code such as "render any record as a table" or "build an admin interface for any SQL table" type-checks with no proof terms, and callers write no types at all. The same machinery types HTML and SQL ([typed-web.md](typed-web.md)). What Ur does not have: user syntax extension, compile-time evaluation of user code, run-time type or code reflection, and any way to inspect or compute names. Every TypeScript mapped type that only reshapes known fields translates naturally; anything that inspects a type or computes a new key does not translate at all.

Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the manual, the tutorial (`doc/tlc.ur`), `lib/ur/top.ur(s)`, `lib/ur/json.ur(s)`, the demos, UPO, or the PLDI 2010 paper; **(sketch)** when written for this page and not compiled.

---

## 1. Type-level computation

### The three operators

`$` turns a type-level record into a record type; `++` concatenates two type-level records that share no names; `map f r` applies a type-level function to every field **(real, tutorial ch. 2)**:

```ur
con r = [A = int, B = float, C = string]

con optionify = map option
val x : $(optionify r) = {A = Some 1, B = None, C = Some "hi"}

con pairify = map pair
val x : $(pairify r) = {A = (1, 2), B = (3.0, 4.0), C = ("5", "6")}

con stringify = map (fn _ => string)
val x : $(stringify r) = {A = "1", B = "2", C = "3"}
```

The constructor level is a simply typed lambda calculus with tuples and kind polymorphism; `map` is the only primitive that recurses. The paper explains why there is no type-level `fold` **(real, PLDI'10 §3.1)**: "it may seem more natural to choose 'fold' over 'map' as a primitive traversal. However, in combination with considering records as unordered sets of keys and values, this would lead to an unsound semantics, unless we increased the language complexity to the point where it could be proved that any function used with 'fold' is insensitive to the order in which record fields are visited." Order-sensitive iteration is moved to the value level, behind a folder (§3).

### What normalisation the checker performs

Definitional equality includes beta reduction plus these record laws **(real, manual §"Definitional Equality", rendered as ASCII)**:

```
[] ++ c                     ≡  c
c1 ++ c2                    ≡  c2 ++ c1
c1 ++ (c2 ++ c3)            ≡  (c1 ++ c2) ++ c3
map f []                    ≡  []
map f ([c1 = c2] ++ c)      ≡  [c1 = f c2] ++ map f c
map (fn x => x) c           ≡  c
map f (map f' c)            ≡  map (fn x => f (f' x)) c
map f (c1 ++ c2)            ≡  map f c1 ++ map f c2
```

The last three are what a dependently typed language would prove by induction. The PLDI paper counts how often the checker used them in its case studies (Figure 5): the ORM component needed 580 disjointness proofs, 13 uses of map distributivity and 5 of map fusion, none written by hand. This definition type-checks only because of distributivity **(real, tutorial ch. 2)**:

```ur
fun concat [f :: Type -> Type] [r1 :: {Type}] [r2 :: {Type}] [r1 ~ r2]
           (r1 : $(map f r1)) (r2 : $(map f r2)) : $(map f (r1 ++ r2)) = r1 ++ r2
```

The paper's Coq comparison shows what Ur saves: the same generic associative concatenation of heterogeneous lists in Coq needs an explicit `cast (assoc l1 l2 l3) ((h1 +++ h2) +++ h3)` with a separately proved lemma (PLDI'10 §1).

### Disjointness

A **disjointness constraint** `[r1 ~ r2]` says two type-level records share no field names. It appears as a binder (an assumption) or as an obligation; `!` marks an obligation for the prover; there is no syntax for writing a proof by hand **(real, PLDI'10 §2)**: "The ! stands for a disjointness proof to be inferred ... There is no syntax for writing manual proofs; disjointness proofs are always inferred."

The prover decomposes each side into atoms (literal names, variables, `map f x` is treated as `x`) and checks every pair **(real, PLDI'10 §4.1)**:

```
D(c)              = D'(hnf(c))
D'([c1 = c2])     = {[c1]}
D'(c1 ++ c2)      = D(c1) ∪ D(c2)
D'(x)             = {x}
D'(map f c)       = D(c)
D'(_)             = ∅          (as a goal: "not provable yet", retried later)
```

A pair is proved if it is in the context of assumed facts or consists of two distinct literal names. Constraints in scope are closed under this decomposition when introduced.

## 2. Generic programming in practice

### A table for any record of showable fields

The PLDI paper's running example renders any record as HTML rows, given per-field metadata **(real, PLDI'10 §2.1, string version)**:

```ur
type meta (t :: Type) = {Label : string, Show : t -> string}

fun mkTable [r :: {Type}] (fl : folder r) (mr : $(map meta r)) (x : $r) =
    fl [fn r => $(map meta r) -> $r -> string]
       (fn [nm] [t] [r] [[nm] ~ r] acc mr x =>
           "<tr> <th>" ^ mr.nm.Label ^ "</th> <td>"
           ^ mr.nm.Show x.nm ^ "</td> </tr>"
           ^ acc (mr -- nm) (x -- nm))
       (fn _ _ => "") mr x

val f = mkTable {A = {Label = "A", Show = showInt},
                 B = {Label = "B", Show = showFloat}}
(* f : {A : int, B : float} -> string   — inferred; the caller wrote no type *)
```

The caller passed neither `r` nor the folder. `r` was recovered by **reverse-engineering unification**: solving `$(map meta r) = {A : {Label : string, Show : int -> string}, B : …}` for `r` by peeling fields off the known side.

With the `show` type class instead of explicit `Show` functions, the instances themselves are inferred as a record **(real, tutorial ch. 2)**:

```ur
fun showRecord [ts ::: {Type}] (fl : folder ts) (shows : $(map show ts))
               (names : $(map (fn _ => string) ts)) (r : $ts) : string =
    "{" ^ @foldR3 [fn _ => string] [show] [id] [fn _ => string]
           (fn [nm ::_] [t ::_] [r ::_] [[nm] ~ r] name shower value acc =>
               name ^ " = " ^ @show shower value ^ ", " ^ acc)
           "...}" fl names shows r

showRecord {A = "A", B = "B"} {A = 1, B = 2.3}       (* the shows record and the folder are inferred *)
```

`names` has to be passed because names cannot be turned into strings (parametricity; [type-system.md](type-system.md#6-unions-literals-and-singleton-types)). The real HTML-typed version uses `mapX` from `Top`, which builds an `xml` fragment instead of a string **(real, `top.urs`)**:

```ur
val mapX : K --> tf :: (K -> Type) -> ctx :: {Unit}
           -> (nm :: Name -> t :: K -> rest :: {K} -> [[nm] ~ rest] => tf t -> xml ctx [] [])
           -> r ::: {K} -> folder r -> $(map tf r) -> xml ctx [] []
```

### Summing any record of ints

The smallest metaprogram in the demo **(real, `demo/sum.ur`)**:

```ur
fun sum [fs ::: {Unit}] (fl : folder fs) (x : $(mapU int fs)) =
    @foldUR [int] [fn _ => int]
     (fn [nm :: Name] [rest :: {Unit}] [[nm] ~ rest] n acc => n + acc)
     0 fl x

sum {C = 2, D = 3, E = 4}
```

`fs :: {Unit}` is a record of names only; `mapU int fs` makes every field an `int`.

### Generic forms

A functor that builds a form and its handler for any set of string fields **(real, `demo/metaform.ur`)**:

```ur
functor Make (M : sig
                  con fs :: {Unit}
                  val fl : folder fs
                  val names : $(mapU string fs)
              end) = struct
    fun handler values = return <xml><body>
      {@mapUX2 [string] [string] [body]
        (fn [nm :: Name] [rest ::_] [[nm] ~ rest] name value => <xml><li> {[name]} = {[value]}</li></xml>)
        M.fl M.names values}
    </body></xml>

    fun main () = return <xml><body>
      <form>
        {@foldUR [string] [fn cols => xml form [] (mapU string cols)]
          (fn [nm :: Name] [rest ::_] [[nm] ~ rest] name acc => <xml>
            <li> {[name]}: <textbox{nm}/></li>
            {useMore acc}
          </xml>)
          <xml/>
          M.fl M.names}
        <submit action={handler}/>
      </form>
    </body></xml>
end

open Metaform.Make(struct val names = {A = "Tic", B = "Tac", C = "Toe"} end)   (* metaform1.ur *)
```

The accumulator type `xml form [] (mapU string cols)` says the fragment built so far binds exactly the form fields `cols`, each a `string`. `handler`'s parameter type `$(mapU string fs)` is therefore the record of the form's inputs, checked against the form ([typed-web.md](typed-web.md#form-fields-and-handlers)). The client instantiation inferred `fs` and `fl` from `names`.

### Generic CRUD

`Crud.Make` takes a table, a title and per-column metadata, and returns a complete admin sub-application: list, create, update, delete pages **(real, `demo/crud.urs`)**:

```ur
con colMeta = fn (db :: Type, widget :: Type) =>
                 {Name : string,
                  Show : db -> xbody,
                  Widget : nm :: Name -> xml form [] [nm = widget],
                  WidgetPopulated : nm :: Name -> db -> xml form [] [nm = widget],
                  Parse : widget -> db,
                  Inject : sql_injectable db}
con colsMeta = fn cols :: {(Type * Type)} => $(map colMeta cols)

functor Make(M : sig
                 con cols :: {(Type * Type)}
                 constraint [Id] ~ cols
                 val fl : folder cols
                 table tab : ([Id = int] ++ map fst cols)
                 val title : string
                 val cols : colsMeta cols
             end) : sig
    val main : unit -> transaction page
end
```

Each column is a type-level *pair*: its SQL type and its form-widget type. `map fst cols` is the table schema; `map snd cols` is the record the create form binds. The whole instantiation **(real, `demo/crud1.ur`)**:

```ur
table t1 : {Id : int, A : int, B : string, C : float, D : bool}
  PRIMARY KEY Id

open Crud.Make(struct
                   val tab = t1
                   val title = "Crud1"
                   val cols = {A = Crud.int "A", B = Crud.string "B",
                               C = Crud.float "C", D = Crud.bool "D"}
               end)
```

`cols :: {(Type * Type)}`, the folder and the `[Id] ~ cols` fact are all inferred. Inside the functor, `create` builds an `INSERT` generically with `foldR2` over the inputs and metadata; the type system guarantees the generated SQL matches `tab` and the generated form matches `create` for every instantiation, not just the ones tested (excerpt, **real, `demo/crud.ur`**):

```ur
and create (inputs : $(map snd M.cols)) =
    id <- nextval seq;
    dml (insert tab
                (@foldR2 [snd] [colMeta]
                  [fn cols => $(map (fn t => sql_exp [] [] [] t.1) cols)]
                  (fn [nm :: Name] [t ::_] [rest ::_] [[nm] ~ rest] =>
                   fn input col acc => acc ++ {nm = @sql_inject col.Inject (col.Parse input)})
                  {} M.fl inputs M.cols
                 ++ {Id = (SQL {[id]})}));
    ...
```

### JSON derivation

There is no `deriving`. A JSON codec for a record is built from a record of field codecs and a record of field names **(real, `lib/ur/json.urs`)**:

```ur
class json
val json_record : ts ::: {Type} -> folder ts -> $(map json ts) -> $(map (fn _ => string) ts) -> json $ts
val json_record_withOptional : ts ::: {Type} -> ots ::: {Type} -> [ts ~ ots]
                               => folder ts -> $(map json ts) -> $(map (fn _ => string) ts)
                               -> folder ots -> $(map json ots) -> $(map (fn _ => string) ots)
                               -> json $(ts ++ map option ots)
val json_variant : ts ::: {Type} -> folder ts -> $(map json ts) -> $(map (fn _ => string) ts) -> json (variant ts)
```

Use **(sketch)**:

```ur
type user = {Name : string, Age : int}
val json_user : json user = json_record {Name = "name", Age = "age"}   (* folder and field codecs inferred *)
```

The JSON key strings are passed by hand: the same parametricity rule. `json_record_withOptional` is the closest Ur gets to a TypeScript optional property: optional fields are a separate row `ots`, and their type is `map option ots`.

### UPO: a library of metaprogrammed components

UPO (the Ur/Web People Organizer, https://github.com/achlipala/upo, last push 2024-05-06) is about 70 modules of reusable UI components built this way, used for MIT's PhD visit-weekend app and the base of the Nectry product ([overview.md](assessment.md#current-status-2026-12-20)). A UI unit is a record of transactions over private state, and a page of tabs is a record of units **(real, `upo/ui.urs`)**:

```ur
type t (a :: Type) = {
     Create : transaction a,
     Onload : a -> transaction unit,
     Render : context -> a -> xbody,
     Notification : context -> a -> xbody,
     Buttons : context -> a -> xbody
}

con seq :: {Type} -> Type
val seq : ts ::: {Type} -> folder ts -> $(map t ts) -> t (seq ts)

val tabbed : ts ::: {Type} -> folder ts
             -> string
             -> $(map (fn a => option string * t a) ts)
             -> transaction page
```

`EditableTable.Make` takes columns of kind `{(Type * Type * Type)}` (SQL type, widget input, widget state), with records of `eq`, `ord` and `sql_injectable` instances mapped over the first projection (`$(map eq (map fst3 fs))`). `SmartTable` (668-line signature) composes column renderers whose types are indexed by the available table columns, so a column that needs `[col = string]` can only be added to a table that has it **(real, `upo/smartTable.urs`)**:

```ur
val column : inp ::: Type -> col :: Name -> colT ::: Type -> r ::: {Type} -> [[col] ~ r]
             => show colT -> string
             -> t inp ([col = colT] ++ r) (column_cfg colT) (column_st colT)
```

## 3. Folders: the witness of field order

Because records are unordered, iteration needs a chosen order. A `folder r` is that order, as a first-class polymorphic function **(real, `lib/ur/top.ur`)**:

```ur
con folder = K ==> fn r :: {K} =>
                      tf :: ({K} -> Type)
                      -> (nm :: Name -> v :: K -> r :: {K} -> [[nm] ~ r] =>
                          tf r -> tf ([nm = v] ++ r))
                      -> tf [] -> tf r
```

`tf` is a type-level function giving the accumulator's type after visiting a sub-record; the step function receives the current name, its value constructor, the already-visited fields and a proof they are disjoint. The accumulator's type grows from `tf []` to `tf r` field by field, which is how `join` below can return `option $ts` **(real, tutorial ch. 2)**:

```ur
fun join [ts ::: {Type}] (fl : folder ts) (r : $(map option ts)) : option $ts =
    @foldR [option] [fn ts => option $ts]
     (fn [nm ::_] [v ::_] [r ::_] [[nm] ~ r] v vs =>
         case (v, vs) of
             (Some v, Some vs) => Some ({nm = v} ++ vs)
           | _ => None)
     (Some {}) fl r

join {A = Some 1, B = Some "X"}
```

Folders are inferred: "The Ur compiler treats folder like a constructor class, using built-in rules to infer folders for records with known structure. The order in which field names are mentioned in source code is used as a hint about the permutation that the programmer would like" (manual). They can also be built explicitly (`Folder.nil`, `cons`, `concat`, `mp`) to choose another order. `@f` turns off folder inference so one can be passed by hand.

The tutorial's design rationale for this whole style **(real, tutorial ch. 2)**: "Rather than take in an arbitrary record type and add some sort of constraint requiring that it contain only option types, the Ur way is to construct a record type with computation over some more primitive inputs, such that the process (A) is guaranteed to construct only records satisfying the constraint and (B) is capable, given the proper inputs, of constructing any record satisfying the original constraint." There is no type-level pattern matching, so "a record whose fields are all options" is written `$(map option ts)`, never tested.

## 4. Type classes over records

"Any record type is considered to be a type class instance type when every field's type is a type class instance type" (manual §"Shorthands"). So `$(map show ts)` is inferred at a call site where `ts` is known, and `@show shower value` uses one field's instance explicitly inside the fold. This is the mechanism behind `Inject = _` in `Crud` metadata: the `sql_injectable db` witness is found by the class search.

## 5. Functors as generic components

Functors are the second metaprogramming tool: a functor's argument signature can contain type-level records, folders, constraints, tables and instance records, and members the signature determines may be omitted at application. The ORM demo makes one typed module per table, including foreign-key link-following typed by a map over `{(Type * Type)}` **(real, `demo/more/orm.urs`, abridged)**:

```ur
functor Table(M : sig
                  con cols :: {(Type * Type)}
                  val cols : $(map meta cols)
                  constraint [Id] ~ cols
                  val folder : folder cols
              end) : sig
    type id
    type row = $([Id = id] ++ map fst M.cols)
    val create : $(map fst M.cols) -> transaction row
    val lookup : id -> transaction (option row)
    con col :: Type -> Type
    val cols : $(map (fn (colm :: Type, parent :: Type) =>
                         {Col : col colm, Parent : row -> transaction (option parent)}) M.cols)
    type filter
    val eq : t ::: Type -> col t -> t -> filter
    val search : filter -> transaction (list row)
end
```

Each application declares a fresh SQL table inside the functor body; its database name comes from the module path ([typed-web.md](typed-web.md#8-names-from-module-paths-and-encapsulated-resources)).

## 6. TypeScript mapped types, translated

The question is which of TypeScript's mapped-type idioms ([TypeScript metaprogramming](../typescript-effect/metaprogramming.md#1-type-level-computation)) Ur expresses. Assume a record type over row `r`.

| TypeScript | Ur | Verdict |
| --- | --- | --- |
| `Partial<T>` | `$(map option r)` | Natural, but `option` fields are still present; there are no absent-or-present fields |
| `Required<T>` | Write the input as `$(map option r)`, compute `option $r` (`join`) | Natural only "constructively"; cannot strip `option` from an arbitrary record type |
| `Readonly<T>` | n/a | Everything is immutable |
| `Record<K, V>` | `$(mapU v k)` with `k :: {Unit}` | Natural |
| `Pick<T, K>` | `r --- drop`, or a `keep ++ drop` split | Natural with a type annotation; awkward as a named function |
| `Omit<T, K>` | `r -- #B`, `r --- [B = _, C = _]` | Natural |
| `keyof T` as a value | `variant (map (fn _ => unit) r)` | Possible as an enumeration; the names have no string form |
| `{[K in keyof T]: () => T[K]}` | `$(map (fn t => unit -> t) r)` | Natural |
| Key remapping `as \`get${Capitalize<K>}\`` | None | **Impossible**: no operations on names |
| Filter keys by value type (`T[K] extends Function ? K : never`) | None | **Impossible**: no type-level case analysis; `map` is uniform |
| Deep partial (recursive) | None | **Impossible**: `map` is one level; no recursive type-level functions |
| `pick(obj, ["a", "b"])` with literal keys | `pick [[A = _, B = _]] obj` | Awkward: keys are an explicit type argument, not a value |
| `pick(obj, keys)` with run-time `keys` | None | **Impossible**: the schema must be static |

The snippets **(sketch, unless noted)**:

```ur
(* Partial: real pattern from tlc.ur *)
con optionify = map option
val p : $(optionify [A = int, B = string]) = {A = Some 1, B = None}

(* Omit one field and many fields *)
val noA = x -- #A                                   (* real operator, manual *)
val noAB = x --- [A = _, B = _]

(* Pick by annotation: --- removes the complement, which is inferred from the expected type.
   json.ur does exactly this with (r --- _). *)
fun pick [keep ::: {Type}] [drop ::: {Type}] [keep ~ drop] (r : $(keep ++ drop)) : $keep =
    r --- drop
val ab : {A : int, B : float} = pick {A = 1, B = 2.0, C = "x"}

(* Pick with the keys written by the caller *)
fun pickK [keep :: {Type}] [drop ::: {Type}] [keep ~ drop] (r : $(keep ++ drop)) : $keep = r --- drop
val ab' = pickK [[A = _, B = _]] {A = 1, B = 2.0, C = "x"}

(* keyof as a closed enumeration *)
con keys = fn r :: {Type} => variant (map (fn _ => unit) r)
val k : keys [A = int, B = float] = make [#A] ()
```

The pattern: Ur covers every mapped type that applies one uniform function to every field, and every shape operation (add, remove, split, concatenate rows) with automatic proofs. It covers nothing that *inspects* a type or a name. TypeScript's conditional and template-literal types have no counterpart, and Ur deliberately has none, to keep parametricity and inference.

## 7. Error messages when inference fails

The messages report the remainders after cancelling matching pieces. A real exchange on the mailing list (August 2015, a user wrapping a JavaScript date picker) **(real, https://www.mail-archive.com/ur@impredicative.com/msg02094.html)**:

```
pikadayPage.ur:27:3: (to 29:12) Error in final record unification
Can't unify record constructors
Have:  [Dyn = (), MakeForm = (), Body = ()]
Need:  [Form = (), Dyn = (), Body = ()]
pikadayPage.ur:27:3: (to 29:12) Stuck unifying these records after canceling matching pieces:
Have:  [MakeForm = ()]
Need:  [Form = ()]
```

The user had put an `<active>` tag inside a `<form>`; the context record of HTML says where a fragment may appear ([typed-web.md](typed-web.md#contexts-where-a-fragment-may-appear)). The fix came from a maintainer and the thread does not say what changed. In the same thread **(real)**:

```
pikadayPage.ur:27:24: (to 27:54) Unification failure
Expression:  fn _ : {} => return [<UNIF:...> Type>] [xml ... ([])] _ (Basis.cdata [] [] "")
Have con:  {} -> <UNIF:...> Type> (xml ... ([]))
Need con:  (xml ([Dyn = (), MakeForm = (), Body = ()]) ([]) ([])) -> transaction <UNIF:...>
Incompatible constructors
Have:  {}
Need:  xml ([Dyn = (), MakeForm = (), Body = ()]) ([]) ([])
```

(The archive stripped some angle-bracketed text; `<UNIF:...>` marks an undetermined unification variable.)

Two reports from 2025 on the issue tracker show the same style a decade later. A table with a primary key declared in a structure's signature (issue #267) **(real)**:

```
junk/StructTable.ur:5:65: (to 6:1) Couldn't prove field name disjointness
    Con 1:  [#Pkey = ()]
    Con 2:  tb1_hidden_constraints ++ []
Hnormed 1:  [#Pkey = ()]
Hnormed 2:  tb1_hidden_constraints
```

The fix was to replace the `table` signature item by its elaborated form, `val tb1 : Basis.sql_table [B = string] [Pkey = [B]]`: the error exposes `tb1_hidden_constraints`, a constructor the user never wrote ([typed-web.md](typed-web.md#table-constraints)). An `ORDER BY` with an aggregate after `GROUP BY` (issue #269) **(real)**:

```
Error in final record unification
Can't unify record constructors
Have:
<UNIF:U280::{{Type}}> ++
 [T = ([B =
<UNIF:U274::Type>]) ++
<UNIF:U281::{Type}>]
Need:  []
```

The `Need: []` is the empty aggregate context of `ORDER BY` in `sql_query`'s type: the encoding does not allow aggregates there, although PostgreSQL does (the same issue notes that the ill-defined form *without* an aggregate is accepted). And a first-order recursive function with explicit type arguments (issue #266, "it always gets stuck on 'too-deep unification variables'") needed `@@firstSome [a] [b] f xs` or an inner helper, per a reply from a Nectry engineer.

Other message forms, with their text taken from `src/elab_err.sml` and `src/elaborate.sml` **(real strings; layout sketched)**:

```
Can't resolve type class instance
Class constraint:  ...
Reduced to unresolvable:  ...

Some constructor unification variables are undetermined in declaration
(look for them as "<UNIF:...>")

Substitution in constructor is blocked by a too-deep unification variable
Can't reverse-engineer unification variable lifting
```

The PLDI paper's conclusion names the cost **(real)**: "While novice programmers can use Ur metaprograms without writing fancy types, erroneous metaprogram applications can trigger hard-to-understand error messages that do use advanced concepts explicitly." A client of `Crud.Make` who passes the wrong metadata sees `map colMeta`, `{(Type * Type)}` and folder types in the error, not their own code.

## 8. Compile-time execution, macros, staging

| Mechanism | Ur/Web |
| --- | --- |
| User code at compile time | None. There is no `comptime`, no macros, no user elaborators |
| Type-level evaluation | Beta reduction and the `map`/`++` laws only; no general recursion at the type level |
| Partial evaluation | The compiler inlines functors, specialises polymorphism and first-class functions away (whole-program), which is effectively staging done by the optimiser ([runtime.md](runtime.md#2-the-pipeline)) |
| Syntax extension | None for users. XML and SQL literals are built into the parser and desugar into `Basis` combinators |
| Quotation | `<xml>…</xml>`, `(SELECT …)`, `(WHERE …)`, `(SQL …)`, `(FROM …)` are quotations; `{e}` splices a fragment, `{[e]}` injects a value via `show`/`sql_inject` |
| Compile-time files | `file URI FILENAME` bakes a file into the executable; `-css` computes which CSS properties each class needs |

The SQL and XML syntaxes are fixed: "there is currently no way for the programmer to add his own tags, without using the foreign function interface" (manual §"XML"). New tags can be declared in an FFI `.urs` file as values of type `Basis.tag …`.

## 9. Run-time reflection

| Kind | Ur/Web |
| --- | --- |
| Types at run time | None. Polymorphism and type classes are compiled away by monomorphisation; no type descriptions survive |
| Names at run time | None in user code. Internally, `Monoize` turns `sql_field [#T] [#C]` into the string `"T.C"`, "a kind of conversion [that] is convenient for implementing some SQL operations" but "cannot be expressed in Ur" (ICFP'15 §3.3) |
| Code at run time | None. Client closures are shipped to the browser as a small expression AST interpreted by the JavaScript runtime (`exec1` in `lib/js/urweb.js`), but nothing in the language can inspect them |
| Serialisation | `serialize : t -> serialized t` for function-free types, used to store values in SQL; link and RPC arguments serialised automatically |
| Printing queries | `show_sql_query`: an `sql_query` value can be rendered as its SQL text |

## 10. Limits

- **No type-level case analysis.** No conditional types, no typecase, no type families with patterns. Everything is constructive (`map` forward, reverse engineering backward).
- **No name computation.** Names are compared and disjointness-checked; nothing else.
- **Map is one level.** Nested records need nested maps (`map (map f)`), which appear in the SQL types (`{{Type}}` for "tables of columns").
- **Inference incompleteness.** Higher-order unification is not attempted; `map` over an undetermined variable may stall.
- **Compilation, not typing, can fail.** A well-typed metaprogram that keeps functions as data at run time is rejected late ([runtime.md](runtime.md#3-heuristic-compilation-well-typed-but-not-compilable)).
- **Adoption.** The POPL'15 paper reports that production users used little of it: "As far as we know, the production Ur/Web applications are currently making only modest use of metaprogramming, e.g. for small convenience operations related to polymorphic record and variant types. The HTML and SQL encodings make extensive use of type-system features that go beyond those of ML and Haskell, but there has not yet been much direct adoption of such features outside the Ur/Web standard library."

## 11. Scorecard

| Goal | Ur/Web | Why |
| --- | --- | --- |
| Dependent types | **None** | Type-level computation without dependency, by design; no indexed families, no refinements |
| Mapped types | **Strong** for uniform maps and row reshaping; **None** for inspecting maps | `$`, `++`, `--`, `---`, `map`, folders, automatic disjointness and map laws; no conditional types, no key remapping |
| Runtime type reflection | **None** | Types erased by monomorphisation; only `serialize` survives |
| Runtime code reflection | **None** | Client code ships as an interpreted AST but is opaque to programs |
| Literal types | **Partial** | Field names (`#A`) are type-level literals with their own kind; no string, number or template literal types |
| Derived structural types | **Partial** | Types are derived by type-level functions (`map colMeta cols` → form type, table type, handler type); no `deriving`, instances built by folders with names passed as strings |

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Rows as a kind with built-in `++`, `map` and their laws in definitional equality | Generic code without proof terms; callers write no types | Only uniform maps; laws are hard-coded |
| A separate value-level order witness (folder) inferred from source order | Sound unordered records plus ordered iteration | One more argument in every generic signature |
| Constructive style ("build the type, don't test it") | Parametricity, predictable inference | No `Required<T>`, no key filtering |
| Disjointness as the only constraint, proved automatically | One cheap decision procedure | Inclusion and equality must be encoded |
| Reverse-engineering unification for `map f α ≡ known` | Callers pass values, the row is recovered | Heuristic; failures mention `map` and unification variables |
| Functors with omitted inferable members | Generic sub-applications instantiated in three lines | Errors surface inside the functor signature |
| Opaque names | Free theorems | Labels duplicated as strings for JSON, forms, tables |

## Sources

- Ur/Web manual (`doc/manual.tex`, commit `55a881f`; http://www.impredicative.com/ur/manual.pdf), read in full: definitional equality, inference sections, folders, XML/SQL syntax, FFI tags.
- Tutorial ch. 2, `doc/tlc.ur` (http://www.impredicative.com/ur/tutorial/tlc.html), read in full: map examples, folders, `join`, `showRecord`, functor examples, parametricity and "construct" rationale.
- `lib/ur/top.urs`, `lib/ur/top.ur` (folder definition, `mapX`, `foldR*`), `lib/ur/json.urs` and `json.ur` (`json_record`, `withOptional`), read in full.
- Demos `sum.ur`, `metaform.ur(s)`, `metaform1.ur`, `crud.ur(s)`, `crud1.ur`, `crud2.ur`, `more/orm.ur(s)`, and `demo/prose` (commentary), https://github.com/urweb/urweb/tree/master/demo.
- PLDI 2010 paper, read in full: `mkTable`, `toDb`, inference algorithm, laws, case-study table, conclusion on error messages.
- POPL 2015 paper §4.2 (adoption of metaprogramming); ICFP 2015 paper §3.3 (`Monoize` name-to-string).
- UPO, https://github.com/achlipala/upo: `README.md`, `ui.urs`, `editableTable.urs`, `smartTable.urs` (first 60 lines).
- Mailing-list thread, https://www.mail-archive.com/ur@impredicative.com/msg02090.html through msg02097.html: real error output.
- Compiler source `src/elab_err.sml`, `src/elaborate.sml` (disjointness error), `lib/js/urweb.js` (`exec1`): message strings and client interpreter.
