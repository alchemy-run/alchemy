# Rhombus: Racket-grade macros without S-expressions

Rhombus is a general-purpose language built on Racket, with conventional infix syntax, indentation-sensitive blocks, pervasive pattern matching, and Racket's full macro system. It reached 1.0 on 2026-06-22 and 1.1 on 2026-08-17. Its significance for this study is the evidence it provides: hygienic, phase-separated, module-scoped macros that can define new syntax for expressions, patterns, annotations and whole languages do not require S-expressions. Rhombus gets there with a two-layer syntax: a *shrubbery* reader that fixes only coarse grouping, and *enforestation*, a macro-extensible operator-precedence parser that runs during expansion. Different program contexts (expressions, bindings, annotations, repetitions, user-defined ones) are *binding spaces*, and macros can propagate *static information* so `.` field access and calls can be resolved at compile time. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

| | |
| --- | --- |
| Version | Rhombus 1.1 (rhombus-lang.org: "Current version: 1.1"), on Racket 9.x |
| Who | Matthew Flatt and about twenty contributors listed in the 1.0 announcement |
| Relationship to Racket | "Roughly, the languages are related in the same way as Elixir and Erlang or Kotlin and Java" and "starting a Racket module with `#lang rhombus` instead of `#lang racket` makes it a Rhombus module" (1.0 FAQ) |
| Paper | Flatt et al., *Rhombus: A New Spin on Macros without All the Parentheses*, OOPSLA 2023 |

---

## 1. What it looks like

**(real, rhombus-lang.org front page)**

```rhombus
class Posn(x, y)
fun flip_all([Posn(x, y), ...]):
  [Posn(y, x), ...]
flip_all([Posn(1, 2), Posn(3, 4)])
// ⇒ [Posn(2, 1), Posn(4, 3)]

fun repeat(str :: String, n :: Nat) :: List:
  if n == 0
  | []
  | [str] ++ repeat(str, n-1)
repeat(3, "hello")
// ⇒ error: 3 is not a String
```

`:` opens a block, `|` starts alternatives, `::` attaches a checked *annotation*, and `...` is a *repetition* usable in ordinary code, not only in macro templates. Default data structures are functional with good asymptotics (`++` on lists is O(log N) per the front page's `Tree.flatten` comment).

---

## 2. The goal

The 1.0 announcement states it: "other macro systems have not achieved the expressiveness and fluidity of macros as they exist within the Lisp tradition ... At the same time, that expressiveness has been difficult to detangle from Lisp's minimalistic, parenthesis-oriented notation." Rhombus is meant to be "approachable and easy to use for everyday purposes (that do not need macros)" and "as extensible as Racket". The paper locates the gap: newer macro systems (Scala, Rust, Elixir, Lean) add macros "on top of a core language, instead of designing the language to take advantage of macro extensibility from the start or to be a vehicle for defining the language's base forms" (OOPSLA 2023 §1). In Rhombus, `fun`, `def`, `class`, `match`, `for` and `.` are themselves macros.

---

## 3. Shrubbery notation

### 3.1 A reader that groups, but does not parse

The reader produces a *shrubbery*, analogous to an S-expression but with an extra *group* layer: a group is a flat sequence of terms, optionally ending in a `:` block and/or `|` alternatives. **(real, OOPSLA 2023 §3.1)**

```text
⟨term⟩  ::= ⟨item⟩ | ⟨block⟩ | ⟨alts⟩
⟨item⟩  ::= ⟨atom⟩ | ( ⟨group⟩* ) | [ ⟨group⟩* ] | { ⟨group⟩* } | ' ⟨group⟩* '
⟨group⟩ ::= ⟨item⟩* ⟨block⟩? ⟨alts⟩?        — must be nonempty
⟨block⟩ ::= : ⟨group⟩*
⟨alts⟩  ::= ( | ⟨group⟩* )+
```

`f(1 + 2 * 3 > 4)` is a group in which `1 + 2 * 3 > 4` is a *flat* sequence of terms nested inside `f(...)`. Precedence is not the reader's job. Indentation and `;`/`,` separate groups; brackets and `:`/`|` nest.

### 3.2 Why shallower trees

"Shrubbery's nesting puts a limit on the transformations that macros can perform, so programmers do not need to know every macro before making some sense of unfamiliar code" (§1). A macro can consume only terms from the rest of its own group; "it cannot affect parsing in later parts of the token tree" (§4.1). That is the structural answer to "macros make code unreadable": the reader already shows the block structure, whatever the macros do.

### 3.3 Encoding into Racket

Rhombus runs on Racket's expander by encoding shrubberies as S-expressions, which also inherits Racket's hygiene, optimizer and IDE support. **(real, OOPSLA 2023 §4.2)**

```text
fun f(x :: Int, y :: Int): x * y + 1

(top (group fun f (parens (group x (op ::) Int) (group y (op ::) Int))
            (block (group x (op *) y (op +) 1))))
```

---

## 4. Macros over infix: enforestation

### 4.1 Defining macros

A macro pattern is a quoted shrubbery (`'...'` is a syntax object, not a string) with `$` escapes. **(real, Rhombus Guide §6.2)**

```rhombus
macro 'thunk: $(body :: Block)':
  'fun () $body'

macro '$left no_fail':
  ~weaker_than: /
  'try:
     $left
     ~catch _: #false'
> 1/0 no_fail
#false
```

`macro` allows only a template; `expr.macro` (from `rhombus/meta`) allows arbitrary compile-time code. If the defined operator is first in the pattern, it is a prefix macro; if second, infix; an infix macro with nothing after it is postfix. Precedence is declared relative to other operators' *bindings* (`~weaker_than`, `~stronger_than`, `~associativity`), and "if parsing finds two operators with undeclared or incompatible precedence relationships, then it raises a syntax error asking for disambiguation" (OOPSLA 2023 §2.1).

### 4.2 The enforestation algorithm

Enforestation is a variant of Pratt operator-precedence parsing run during expansion (Rafkind and Flatt 2012). `enforest` takes a sequence of terms and the operator currently being parsed, and returns a parsed tree plus the remaining terms (OOPSLA 2023 Fig. 9):

| Input starts with | Action |
| --- | --- |
| A name bound as a variable | Parse as a reference |
| A name bound as a prefix macro | Call its transformer on the terms; it returns a tree plus leftover terms; continue |
| A parsed tree, then a name bound as an infix macro with higher precedence than the current operator | Call the transformer with the left tree and the remaining terms |
| A parsed tree, then an infix name with lower precedence | Stop; return the tree to the enclosing operator |
| A literal, parentheses, a call `f(...)`, brackets | Insert an implicit name (`#%literal`, `#%parens`, `#%call`, and others for square brackets, braces and quotes) and dispatch to its binding |

The implicit names are Racket's interposition points (`#%app`, `#%datum`) generalized to infix syntax. Because the left operand of an infix macro is already parsed, the right operand can be either parsed (`+`) or raw terms (`.` takes an identifier: `expr.macro '$obj . $(field :: Identifier)': resolve_dot(obj, field)`).

### 4.3 Syntax objects and patterns

Patterns match raw shrubbery terms with backtracking over repetitions. **(real, OOPSLA 2023 §3.2)**

```rhombus
> match '1 + 2 + 3'
  | '$a + 3': "does not get here"
  | '$a + $b + 3': [a, b]
['1', '2']
> match '1 + 2 + 3'
  | '$a ... + 3': [a, ...]
['1', '+', '2']
```

The paper's metacircular interpreter (Fig. 2) matches `'fun ($x, ...): $e'`, `'$rator($rand, ...)'` and `'$x ... $(op :: Operator) $y ...'` directly, which is the Rhombus answer to "Lisp is homoiconic": code is data at the shrubbery level, a "bicameral" syntax in the FAQ's term. One limit: "already-parsed terms will be opaque. Currently, there's no way for a transformer to inspect a parsed Rhombus expression (except by escaping to Racket)" (Rhombus Guide §6.2).

---

## 5. Binding spaces

### 5.1 One name, several meanings by context

A *space* is a kind of program context: expression, binding (patterns), annotation, repetition, syntax class, and user-defined ones. "A class name like `Posn` works as a constructor in an expression context, as a pattern constructor in a binding context, and as an instance check in an annotation context" (OOPSLA 2023 §5). The paper defines `⊢` twice. **(real, OOPSLA 2023 Fig. 6)**

```rhombus
expr.macro '$env ⊢ $expr':
  ~weaker_than ~other
  '[$env, $expr]'
bind.macro '$env ⊢ $expr':
  '[$env :: Env, $expr :: Expr]'

fun
| type_of(Γ ⊢ Lambda(id, t, body)):
    let body_type = type_of(Γ ++ {id: t} ⊢ body)
    t → body_type
| type_of(Γ ⊢ Var(id)): Γ[id]
```

### 5.2 Implemented as interned scopes

"Each space has a distinct interned scope, so the scope for a particular space is common to all modules and across all phases." Defining a name in a space adds that scope; resolving a name in a space adds it before lookup (§5.1). This is the sets-of-scopes model ([metaprogramming §5.5](metaprogramming.md#55-phases-and-spaces-are-more-scopes)) used directly: interned scopes were first added to Racket for Hackett, a Haskell-like language with separate type and value namespaces. The expression space deliberately has no extra scope, so shadowing an operator in expressions also disables its binding-space meaning rather than leaving the two out of sync.

### 5.3 New spaces are libraries

`space.enforest` creates a new space with its own macro-definition form and enforestation, for example a regular-expression sublanguage in which `*` and `?` mean repetition and option (OOPSLA 2023 §5.2). `import` and `export` can include or exclude names per space (`only_space bind`, `except_space`), so a module can replace a name's pattern meaning while re-exporting its expression meaning.

---

## 6. Static information

### 6.1 Annotations: a predicate and static information

An annotation's expansion has two parts: "a predicate that can be used ... to determine whether a value satisfies the annotation, and static information that applies to any expression or definition that satisfies the annotation" (OOPSLA 2023 §6). `x :: Posn` checks at run time and tells later code that `x` is a `Posn`, so `x.y` becomes a direct field access. `:~` attaches the static information without the check.

### 6.2 `use_static`

By default Rhombus is dynamic: `.` looks fields and methods up at run time. Under `use_static` (or `#lang rhombus/static`), `.` and `[]` that would need a dynamic lookup, and calls with the wrong arity or keywords, are compile-time errors. **(real, Rhombus Guide §2.4)**

```rhombus
class Line(p1 :: Posn, p2 :: Posn)
def l1 :: Line: Line(Posn(1, 2), Posn(3, 4))
use_static
> l1.p2.x
3
> (1).x
x: no such field or method (based on static information)
```

### 6.3 A protocol, not a type system

Static information "builds on the binding protocol for type systems as macros (Chang et al. 2017) but without forcing an expansion order", and Rhombus "exposes all of the mechanisms needed to explore alternatives through new sets of cooperating macros and spaces" (§6). The evidence: Shplait, a teaching language with Standard ML-style types and inference, is implemented in Rhombus; its type checking "happens during macro expansion", and "the Rhombus static-information layer replaced the monolithic type-checking traversal" of its predecessor (§7.2). 1.1 added `annot` and `annot.def` to define annotations without writing meta-time code ([Rhombus v1.1 notes](https://blog.racket-lang.org/)).

---

## 7. Hygiene and phases, unchanged

Rhombus macros are Racket macros: identifiers carry scope sets, introduced names cannot capture user names, and compile-time code needs `import: rhombus/meta open`, which imports Rhombus "into the compile-time phase, in addition to making forms like `expr.macro` available" (Rhombus Guide §6.2). Languages work like Racket's: a `~lang` module language exports `#%module_block`, `#%call`, `#%parens`, `#%literal`, and `#lang shrubbery "lang.rhm"` supplies the reader (Rhombus Guide §9). The Guide's `noisy_rhombus` language prints each form's source before running it. **(real, Rhombus Guide §9.1)**

```rhombus
#lang rhombus
import:
  rhombus/meta open
export:
  all_from(rhombus):
    except #%module_block
  rename:
    module_block as #%module_block
decl.macro 'module_block: $form; ...':
  '#%module_block:
     println($(form.to_source_string()))
     ...
     $form
     ...'
```

---

## 8. Status and ecosystem (December 2026)

| | |
| --- | --- |
| Releases | 1.0 (2026-06-22), 1.1 (2026-08-17) |
| Libraries | HTML, JSON, XML, HTTP, drawing, GUI, parsing, FFI, Scribble docs, slides (rhombus-lang.org) |
| Tooling | DrRacket, Magic Racket (VS Code), Emacs racket-hash-lang-mode; racket-langserver supports Rhombus except signature help and formatting ([tooling](tooling.md#4-editors-and-the-language-server)) |
| Racket 9.1 | Documentation navigation "specialized by language family ... currently used by Rhombus" |
| Users named in 1.0 notes | Shplait (Utah PL course), Pille (a language on Rhombus with an LLVM back end), an AI-implemented HTML 5 parser, course and slide code |
| AI | "As of May 2026 ... coding agents are pretty good at writing idiomatic Rhombus code. Maybe good documentation helps." (1.0 FAQ) |

---

## 9. What Rhombus shows

| Claim | Evidence |
| --- | --- |
| Lisp-grade macros do not need S-expressions | Rhombus's own `fun`, `class`, `match`, `.` and operators are macros over shrubberies; Shplait's type system lives in macros |
| Infix needs precedence attached to bindings, not to symbols | Enforestation consults only declarations between the two operators involved; undeclared pairs are an error |
| Hygiene carries over unchanged | Shrubberies encode into Racket syntax objects; spaces are scopes |
| A typed layer can be a protocol | Static information, adapted from Turnstile |
| Limits | Parsed terms are opaque to Rhombus macros; whitespace sensitivity; static mode is opt-in |

## Options this suggests

| Option | Cost |
| --- | --- |
| A two-layer surface: a fixed, readable grouping layer plus macro-extensible precedence parsing during expansion | Error messages must distinguish grouping errors from parsing errors |
| Binding spaces so one name can be constructor, pattern and type, extensible by libraries ([design.md open question 5](../../design.md#open-question-5-surface-syntax), [open question 15](../../design.md#open-question-15-native-constructs-or-libraries)) | Users must learn which space a position is in |
| Repetitions (`...`) as a general expression feature shared by code and macro templates | New notation |
| Annotations = run-time predicate + static information, with a per-module static switch | Two modes of the same language |
| Macros limited to their own group, so block structure is always visible | Some DSLs that want to reparse whole regions cannot |

## Sources

All fetched 2026-12-20.

- Flatt, Allred, Angle, De Gabrielle, Findler, Firth, Gopinathan, Greenman, Kasivajhula, Knauth, McCarthy, Phillips, Porncharoenwase, Søgaard, Tobin-Hochstadt, *Rhombus: A New Spin on Macros without All the Parentheses*, OOPSLA 2023, [PDF](https://www.cs.utah.edu/plt/publications/oopsla23-faadffggkkmppst.pdf): §1–6 read in full, §7 (Shplait) and §8–9 read in part.
- [rhombus-lang.org](https://rhombus-lang.org/) front page (examples, current version).
- [Racket blog](https://blog.racket-lang.org/): Rhombus v1.0 (2026-06-22, goals and FAQ read in full) and Rhombus v1.1 (2026-08-17) posts, both read from the blog index.
- [Rhombus documentation index](https://docs.racket-lang.org/rhombus/index.html); Rhombus Guide pages: [§2.4 Annotations](https://docs.racket-lang.org/rhombus-guide/annotation.html), [§6.2 Expression Macros](https://docs.racket-lang.org/rhombus-guide/expr-macro.html), [§9 Defining Languages](https://docs.racket-lang.org/rhombus-guide/lang.html) read in full; the other 61 crawled Guide pages (classes, repetitions, syntax classes, modules, regexps) skimmed. The Rhombus Reference, `rhombus/meta` reference and the model document were not read.

Not verified: no Rhombus code was run; the performance page on rhombus-lang.org was not read; Pille was not examined.
