# Racket: metaprogramming

Racket is the reference point in this study for metaprogramming. A Racket macro is an ordinary function that runs inside the compiler, takes a syntax object (code plus source location plus binding information) and returns one. Hygiene, the property that macro-introduced names never capture or get captured by the user's names, is implemented by giving every identifier a *set of scopes* and resolving names by subset. Compile-time code lives at a separate *phase* with its own module instances, so a module compiled today on one machine behaves the same as one compiled interactively. A module's first line (`#lang`) picks its reader and its initial bindings, so a language is a library. Typed Racket, the class system, `match`, units, Scribble and Rhombus are all built this way. Back to [overview](overview.md).

Snippets are labelled **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not run. Output shown under a **(real)** snippet is the documentation's own recorded output.

---

## 1. The vocabulary in one table

| Term | One-sentence definition |
| --- | --- |
| Syntax object | A tree of symbols, numbers and lists in which every node also carries a source location, a set of scopes per phase, and a table of properties |
| Identifier | A syntax object whose content is a symbol |
| Transformer | A compile-time value bound with `define-syntax`; if it is a one-argument procedure it is a macro |
| Expansion | The expander's walk over a module that calls transformers until only about 20 core forms remain |
| Phase | An integer naming when code runs: 0 is run time, 1 is the compile time of phase 0, 2 is the compile time of phase 1, -1 is the run time of a module that imports this one for its compile time |
| Scope | An opaque token added to syntax by a binding form or by a macro use |
| Hygiene | Macro expansion that preserves lexical scope: names a macro introduces bind only names it introduces, and free names in a template mean what they meant where the macro was defined |
| Static binding | A `define-syntax` whose value is not a procedure, used by other macros as compile-time data (`syntax-local-value`) |
| Module language | The module named after `#lang` (or as the second form of `module`), which supplies every initial binding, including `#%module-begin`, `#%app`, `#%datum` and `#%top` |

---

## 2. Macros, from rewrite rules to compile-time programs

### 2.1 `define-syntax-rule`: a pattern and a template

The simplest macro matches one pattern and fills one template. **(real, Racket Guide §16.1.1)**

```racket
(define-syntax-rule (swap x y)
  (let ([tmp x])
    (set! x y)
    (set! y tmp)))
```

Used on a variable that is itself named `tmp`, the macro still works, because the expander renames the template's `tmp`. The Guide shows the expansion. **(real, Guide §16.1.2)**

```racket
(let ([tmp 5] [other 6])
  (swap tmp other)
  (list tmp other))
;; expands as if it were
(let ([tmp 5] [other 6])
  (let ([tmp_1 tmp])
    (set! tmp other)
    (set! other tmp_1))
  (list tmp other))          ; => '(6 5)
```

The reverse also holds: if the user rebinds `set!` around the use, the macro's `set!` still means the real one. §5 explains how.

### 2.2 `syntax-rules`: several patterns and ellipses

`...` in a pattern matches zero or more repetitions, and the same `...` in the template replays them. **(real, Guide §16.1.4)**

```racket
(define-syntax rotate
  (syntax-rules ()
    [(rotate a c ...)
     (shift-to (c ... a) (a c ...))]))

(define-syntax shift-to
  (syntax-rules ()
    [(shift-to (from0 from ...) (to0 to ...))
     (let ([tmp from0])
       (set! to from) ...
       (set! to0 tmp))]))
```

Pattern macros already compose into macro-generating macros: the Guide's `define-cbr` (call-by-reference functions) is three `syntax-rules` macros that generate `define-syntax` forms, and the expander invents fresh `get_1`/`get_2` names for each iteration because each expansion step adds a fresh scope (Guide §16.1.8).

### 2.3 Identifier macros and `set!` transformers

A transformer is called for a bare identifier as well as for `(id ...)`, so a name can stand for an expression; `make-set!-transformer` also intercepts assignment. **(real, Guide §16.1.6)**

```racket
(define-syntax val2
  (make-set!-transformer
   (lambda (stx)
     (syntax-case stx (set!)
       [val2 (identifier? (syntax val2)) (syntax (get-val))]
       [(set! val2 e) (syntax (put-val! e))]))))
> (set! val2 10)
> val2
10
```

This is the mechanism behind Racket's parameters-as-variables idioms, `define-get/put-id`, and the class system's fields.

### 2.4 Transformers are functions over syntax objects

`define-syntax` binds any compile-time value; a one-argument procedure is a macro. `syntax-rules` itself expands to a `lambda`. **(real, Guide §16.2.2)**

```racket
> (define-syntax (self-as-string stx)
    (datum->syntax stx
                   (format "~s" (syntax->datum stx))))
> (self-as-string (+ 1 2))
"(self-as-string (+ 1 2))"
> self-as-string
"self-as-string"
```

### 2.5 `syntax-case`: patterns mixed with ordinary code

`syntax-case` matches like `syntax-rules`, but each clause's right-hand side is an expression, so a macro can validate its input and report errors at the right source location. **(real, Guide §16.2.3)**

```racket
(define-syntax (swap stx)
  (syntax-case stx ()
    [(swap x y)
     (if (and (identifier? #'x) (identifier? #'y))
         #'(let ([tmp x]) (set! x y) (set! y tmp))
         (raise-syntax-error #f "not an identifier" stx
                             (if (identifier? #'x) #'y #'x)))]))
```

`#'e` is `(syntax e)`, the quasi-quote for code; `#`` and `#,` are quasisyntax and unsyntax. `with-syntax` binds new pattern variables and `generate-temporaries` makes fresh identifiers (Guide §16.2.4).

### 2.6 `syntax-parse`: syntax classes and generated error messages

`syntax/parse` (Culpepper and Felleisen, *Fortifying Macros*, ICFP 2010) makes the pattern the specification: each pattern variable can carry a *syntax class* (a named, reusable grammar with a description), and the matcher produces errors from the patterns. The Guide's `mylet` grows step by step. **(real, syntax/parse §1.1)**

```racket
(require (for-syntax syntax/parse))
(define-syntax (mylet stx)
  (define-syntax-class binding
    #:description "binding pair"
    (pattern (var:id rhs:expr)))
  (define-syntax-class distinct-bindings
    #:description "sequence of distinct binding pairs"
    (pattern (b:binding ...)
             #:fail-when (check-duplicate-identifier
                          (syntax->list #'(b.var ...)))
                         "duplicate variable name"
             #:with (var ...) #'(b.var ...)
             #:with (rhs ...) #'(b.rhs ...)))
  (syntax-parse stx
    [(_ bs:distinct-bindings body ...+)
     #'((lambda (bs.var ...) body ...) bs.rhs ...)]
    [(_ loop:id bs:distinct-bindings body ...+)
     #'(letrec ([loop (lambda (bs.var ...) body ...)])
         (loop bs.rhs ...))]))
```

None of the following messages was written by hand. **(real, recorded output in the same section)**

```text
> (mylet (a 1) (+ a 2))
mylet: expected binding pair
  at: a
  in: (mylet (a 1) (+ a 2))
  parsing context:
   while parsing sequence of distinct binding pairs
    term: (a 1)

> (mylet loop (["a" 1]) (add1 a))
mylet: expected identifier
  at: "a"
  in: (mylet loop (("a" 1)) (add1 a))
  parsing context:
   while parsing binding pair
    term: ("a" 1)
   while parsing sequence of distinct binding pairs
    term: (("a" 1))

> (mylet ([a 1] [a 2]) (+ a a))
mylet: duplicate variable name
  at: a
```

How it chooses which error to report: the matcher records every failure together with how far it got (a left-to-right position in the term, where a check over a whole subterm counts as further than a failure inside it) and reports only the failures with the most progress. With two clauses (`let` and named `let`), a mistake inside a named let is reported in named-let terms because that clause got further (syntax/parse §1.1). Ties are reported together: `expected identifier or expected sequence of distinct binding pairs`.

Syntax classes can also carry contracts for the macro's arguments: `expr/c` wraps a sub-expression so a run-time contract violation blames the macro's caller. **(real, syntax/parse §1.2.6)**

```racket
(define-syntax (myparameterize stx)
  (syntax-parse stx
    [(_ ((p v:expr) ...) body:expr)
     #:declare p (expr/c #'parameter? #:name "parameter argument")
     #'(parameterize ([p.c v] ...) body)]))
> (myparameterize (['whoops 'something]) 'whatever)
myparameterize: contract violation
  expected: parameter?
  given: 'whoops
  in: parameter?
      macro argument contract on parameter argument
```

`~!` (cut), `~describe`, `~seq`, `~optional`, `#:attr`, literal sets and pattern expanders complete the language; `syntax-parse-state` keeps backtrackable state so that literals a macro consumed can be reported to tools as `'disappeared-use` (syntax/parse §1.9).

---

## 3. Syntax objects

### 3.1 What a syntax object carries

A syntax object wraps a datum with lexical information (one scope set per phase), a source location, properties, and a *taint* flag. `syntax-e` peels one layer; `syntax->datum` strips everything; `datum->syntax` borrows the lexical context of an existing syntax object. **(real, Guide §16.2.1)**

```racket
> (syntax-e #'(+ 1 2))
'(#<syntax:eval:1:0 +> #<syntax:eval:1:0 1> #<syntax:eval:1:0 2>)
> (free-identifier=? #'car #'car)
#t
> (require (only-in racket/base [car also-car]))
> (free-identifier=? #'car #'also-car)
#t
```

`free-identifier=?` asks "do these two identifiers refer to the same binding?"; `bound-identifier=?` asks "would one bind the other?" (same symbol and same scope set). The Reference makes the separation explicit: lexical information is "independent of the rest of the syntax object", so the same context attached to a different symbol can give a different binding (Reference §1.2.2).

### 3.2 Source locations and origin tracking

Every syntax object records source, line, column, position and span. The expander adds an `'origin` property listing the macros that produced a form, and macros add `'disappeared-use` and `'disappeared-binding` for identifiers they consumed. DrRacket's Check Syntax reads these to draw binding arrows through macro output (see [tooling](tooling.md#3-drracket-check-syntax-and-the-macro-stepper)). Racket 9.0 made Check Syntax look deeper inside `'origin` ([Racket v9.0 notes](https://blog.racket-lang.org/2025/11/racket-v9-0.html)).

### 3.3 Properties: side channels between macros

`syntax-property` attaches arbitrary key-value pairs that the expander preserves. Typed Racket stores type annotations this way; Turnstile stores each expanded term's type as a property (§9); `'inferred-name` names procedures in error messages (Reference §1.2.6). *Languages as Libraries* describes properties as the way "syntactic extensions may communicate with each other without interfering with each other" (PLDI 2011, §2).

### 3.4 Taint: protecting a module's private bindings

A macro may expand into a reference to an unexported helper. If user code could pull that identifier out of the expansion, it could call the helper with arguments that break its invariants. Racket prevents this with code inspectors: `local-expand` and friends are protected exports, and `expand` returns *tainted* syntax that cannot be compiled again unless the caller holds a strong enough inspector (Guide §16.2.7, §15.4). Compiled `.zo` files are treated as untrusted: syntax constants in them get the loading module's declaration inspector.

---

## 4. Code as data at run time: `quote`, `quote-syntax`, `eval`

### 4.1 S-expressions vs syntax objects

`'(+ 1 2)` is a list of a symbol and two numbers; it has no idea which `+` it means. `#'(+ 1 2)` is a syntax object that remembers, for every phase, which `+` was in scope. A syntax object can be kept as an ordinary run-time value (`quote-syntax`), so code with its bindings intact exists at run time. **(sketch)**

```racket
#lang racket/base
(define code #'(+ 1 2))          ; run-time value; remembers racket/base's +
(syntax->datum code)             ; '(+ 1 2) — bindings gone
(syntax-source code)             ; the file this module was read from
```

What a running program cannot do is look inside a compiled closure: "a compiled form is almost entirely opaque" (Reference §1.2.4), and since Racket 9.0 `decompile-linklet` maps compiled linklets back to S-expressions for debugging only ([v9.0 notes](https://blog.racket-lang.org/2025/11/racket-v9-0.html)).

### 4.2 `eval` and namespaces

`eval` expands, compiles and runs a datum or syntax object in a *namespace*, a first-class value holding a binding table and a module registry. It never sees local variables, because "no such data structure exists; the compiler is free to replace every use of `x` with 2" (Guide §15.1.1). **(real, Guide §15.1.2–15.1.3)**

```racket
#lang racket
(define ns (make-base-namespace))
(eval '(cons 1 2) ns) ; works

(define-namespace-anchor a)
(define ns2 (namespace-anchor->namespace a))
(define x 1)
(define y 2)
(eval '(cons x y) ns2) ; produces (1 . 2)
```

A fresh namespace loads fresh module instances, so a `class?` from one namespace does not recognize classes from another until the module instance is shared with `namespace-attach-module` (Guide §15.2.2). This is the same instance-per-registry rule that §6 applies to phases.

### 4.3 Reflecting on structs: inspectors

Struct values are opaque by default. `struct-info` returns a type descriptor only if the current *inspector* (a capability for looking inside struct types) controls the type; `#:transparent` structs use no inspector, so printing and `equal?` see their fields. **(real, Reference §14.9)**

```racket
(make-inspector [inspector])   ; a sub-inspector
(struct-info v) → (or/c struct-type? #f) boolean?
;; "the result is #f if the current inspector does not control any
;;  structure type for which the struct is an instance"
```

So run-time type reflection is a capability that code holds or does not hold, and the default is "does not". Prefab structs (`#s(sprout bean)`) are the opposite extreme: globally named by their shape, readable and printable, serializable without help (Guide §8.4).

---

## 5. Hygiene from first principles: sets of scopes

### 5.1 The problem

`(swap tmp other)` must not let the template's `tmp` capture the user's `tmp`; `(let ([set! 5]) (swap a b))` must not let the user's `set!` capture the template's. Earlier Scheme expanders solved this by renaming identifiers and remembering a history of renamings ("marks and renames"). That works for `let`, but becomes "unwieldy for recursive definition contexts", where macro definitions, macro uses and plain definitions mingle in one body (Flatt, *Binding as Sets of Scopes*, POPL 2016, §1).

### 5.2 The model

Every binding form and every macro use creates a fresh *scope*. Every identifier carries a set of scopes. A binding is recorded in a global table as `(symbol, scope set) → binding`. A reference resolves to the binding with the same symbol whose scope set is the *largest subset* of the reference's set; if two candidates are subsets and neither contains the other, the reference is ambiguous (Reference §1.2.1). In a program without macros, every scope set has a single innermost scope that implies the others, and this rule is ordinary lexical scope.

The paper's first example, with scopes written next to identifiers. **(real, POPL 2016 §3.1–3.2)**

```racket
(let ([x {a_let} 1])
  (let-syntax ([m {a_let, b_ls} (syntax-rules () [(m) #'x{a_let}])])
    (lambda (x {a_let, b_ls, c_lam})
      (m{a_let, b_ls, c_lam}))))
;; expanding (m) produces x with a fresh macro-introduction scope d_intro:
      x{a_let, d_intro}
;; binding table:  x{a_let} → x4,  m{a_let,b_ls} → m8,  x{a_let,b_ls,c_lam} → x16
;; {a_let} is the largest subset of {a_let, d_intro} with symbol x, so the reference is x4
```

The introduced `x` lacks `c_lam`, so the inner `lambda`'s `x` cannot capture it: hygiene falls out of the subset rule.

### 5.3 Introduction scopes flip; use-site scopes do not

Before calling a transformer, the expander adds a fresh *introduction scope* to the macro's input; on the way out it *flips* that scope (removes it where present, adds it where absent). Syntax that came from the use site ends up without it; syntax the macro introduced ends up with it (Reference §1.2.3.5). This is why `(m x)` below returns 12. **(real, Reference §1.2.3.5)**

```racket
(define x 12)
(define-syntax m
  (syntax-rules ()
    [(_ id) (let ([x 10]) id)]))
(m x)   ; => 12: the introduced x and the user's x have different scope sets
```

A second fresh scope, the *use-site scope*, is added to the input and not flipped. The paper shows why it is needed: in a recursive `letrec-syntax`, without it a macro-introduced binder and a use-site binder end up with overlapping scope sets and the reference is ambiguous (§3.3).

### 5.4 Definition contexts: removing use-site scopes

A macro that expands to `(define id ...)` must bind the user's `id`, or `(define-identity f) (f 5)` fails. So a definition context records the use-site scopes it created and strips them from identifiers in binding positions. **(real, Reference §1.2.3.5)**

```racket
(define-syntax m
  (syntax-rules ()
    [(_ id) (define id 5)]))
(m x)
x        ; => 5: the use-site scope on the defined x is ignored in this context
```

The combination can still produce a genuinely ambiguous reference (a macro-generated macro that defines `x` twice through two expansions), and the new expander rejects it where the old one silently picked one (POPL 2016 §3.5).

### 5.5 Phases and spaces are more scopes

A module adds one scope per phase plus one for all phases; scopes from macro expansion are added at every phase. So an identifier's lexical information is a scope set *per phase*, and `#'age` captured once can be resolved at phase 0 or phase 1 later (Guide §16.2.6.1). Binding *spaces* (Racket 8.2+) are interned scopes: an identifier is "bound in a space" if its binding includes that space's scope, which lets one name mean different things in expression, pattern and type positions (Reference §1.2.1). Rhombus is built on this ([rhombus](rhombus.md#5-binding-spaces)).

### 5.6 What it cost and what it bought

Switching Racket 6.3 to the new expander broke 43 of 7,501 modules in the distribution's test suite and needed "small changes to 15 out of about 200 packages", plus rewrites of `unit`, `class` and `define-generics` (POPL 2016 §5.1). In return, error messages can say "unbound identifier, but here are the identifier's scopes, and here are some bindings that are connected to those scopes" (§5.2). The model was ported to JavaScript's Sweet.js before Racket shipped it (§5.3), and rewriting the expander in Racket "enlarged the number of people willing to modify the expander from 2 people over 16 years to 6 people over 2 years" (*Rebuilding Racket on Chez Scheme*, ICFP 2019, §6).

### 5.7 Breaking hygiene on purpose

`datum->syntax` with the use site's context creates an identifier the user can see, which is how `struct` defines `posn-x` from `posn` and `x`. **(sketch)**

```racket
(define-syntax (define-getter stx)
  (syntax-parse stx
    [(_ name:id field:id)
     (define getter (format-id #'name "~a-~a" #'name #'field)) ; context of `name`
     #`(define (#,getter v) (hash-ref v '#,#'field))]))
```

The rule of thumb is "give a generated name the context of the identifier the user wrote", so the binding behaves as if it appeared in the user's source.

---

## 6. The phase tower

### 6.1 Why phases exist

In a traditional Lisp, `(load "E.scm")` followed by `(load "P.scm")` works interactively but not when compiled, because nothing says that `E.scm`'s macros are needed at compile time and its run-time functions at run time. The fix was `eval-when` annotations, which are "fragile", hard to get right "for large examples with tall language towers", and "can appear to work correctly (for a time)" (Flatt, *Composable and Compilable Macros: You Want it When?*, ICFP 2002, §1). The paper's requirement: code "should execute the same if it is compiled all in advance, if it is compiled with interleaved execution, or if half the code is compiled today and the rest is compiled on a different machine tomorrow", and the compiler must be able to "strip all compile-time code from the final deliverable".

### 6.2 Phase levels

Each binding lives at an integer phase. `begin-for-syntax` and `define-for-syntax` shift definitions by +1; `(require (for-syntax m))` imports `m`'s phase-0 bindings at phase 1; `for-template` shifts by -1; `for-meta n` by `n`; `for-label` imports for documentation and tools with no execution at all. **(real, Guide §16.2.6.2)**

```racket
(require "a.rkt")                ; import with no phase shift
(require (for-syntax "a.rkt"))   ; shift phase by +1
(require (for-template "a.rkt")) ; shift phase by -1
(require (for-meta 5 "a.rkt"))   ; shift phase by +5
```

The two `age`s below do not clash. **(real, Guide §16.2.6.1)**

```racket
> (define age 3)
> (begin-for-syntax
    (define age 9))
```

A helper used by a macro must be at phase 1, so this fails until `check-ids` is moved into `begin-for-syntax` or required `for-syntax`. **(real, Guide §16.2.5)**

```text
> (let ([a 1] [b 2]) (swap a b))
check-ids: undefined;
 cannot reference an identifier before its definition
  in module: top-level
```

`racket` exports its bindings at phases 0 and 1; `racket/base` only at 0, so a macro module in `#lang racket/base` writes `(require (for-syntax racket/base))`. A macro defined inside a macro's implementation runs at phase 2 and needs `(for-meta 2 racket/base)`.

### 6.3 Negative phases: the template's point of view

A phase-1 helper that builds syntax returns identifiers that will be *evaluated* back at phase 0, which is phase -1 relative to the helper. If the helper's module has no bindings at -1, the template's `let` is unbound. The Guide's fix adds a `for-template` import. **(real, Guide §16.2.5)**

```racket
(module helper racket/base
  (require (for-template racket/base)) ; binds `let` and `set!` at phase -1
  (provide swap-stx)
  (define (swap-stx a-stx b-stx)
    #`(let ([tmp #,a-stx])
        (set! #,a-stx #,b-stx)
        (set! #,b-stx tmp))))
(require (for-syntax 'helper))
```

### 6.4 Separate instances per phase, per compilation

The rule that makes the tower sound: a module required for syntax is instantiated *separately* for each module expansion, and separately from its run-time instance. The Guide demonstrates with a module that picks a random number. **(real, Guide §16.3.2)**

```racket
> (module number-p racket/base
    (provide p)
    (define p (random 10))
    (printf "picked ~a\n" p))
> (module use-p-at-compile-time racket/base
    (require (for-syntax racket/base 'number-p))
    (define-syntax (pm stx) #`#,p)
    (printf "was ~a at compile time\n" (pm)))
picked 1
> (module use-p-again-at-compile-time racket/base
    (require (for-syntax racket/base 'number-p))
    (define-syntax (pm stx) #`#,p)
    (printf "was ~a at second compile time\n" (pm)))
picked 3
> (require 'number-p)
picked 5
```

Three instances of `number-p`, three numbers. Visiting a module runs its compile-time parts (macro right-hand sides, `begin-for-syntax`); instantiating it runs its run-time parts; a visit instantiates `for-syntax` imports at phase 1 (Guide §16.3.3). Phases above 1 are visited lazily, only when some expression at the phase below is expanded (§16.3.4).

### 6.5 The separate compilation guarantee

The Reference states it as a guarantee about effects. **(real, Reference §1.1.9.2)**

> Any effects of the instantiation of the module's phase 1 due to compilation on the Racket runtime system are discarded.

Internal effects (mutating a box) are discarded; external effects (I/O) cannot be. The consequence: "no module can detect whether a module it requires is already compiled", so compile order never changes a result. The Reference's example: a macro `sett` that sets a phase-1 box to 2 and a macro `gett` that reads it. **(real, Reference §1.1.9.2)**

```racket
(module user racket/base
  (provide (all-defined-out))
  (require 'transformers)
  (sett)
  (define gott (gett)))
(module test racket/base
  (require 'box 'transformers 'user)
  (displayln gott)        ; 2: user's compile-time effect, recorded in its expansion
  (displayln (gett))      ; 0: the effects of compiling `user` were discarded
  (sett)
  (displayln (gett))      ; 2: test's own compile-time effect
  (displayln (unbox b)))  ; 0: phase-1 effects never reach phase 0's box
```

"If these modules were changed to store the value of `b` in a file on the filesystem, then the program would only display 2." The guarantee covers what the runtime can undo; it is not a hermeticity check.

### 6.6 Escape hatches across phases

*Cross-phase persistent* modules (declared with `(#%declare #:cross-phase-persistent)`, restricted to functions, struct types, immutable data) share one instance across all phases and registries, so a syntax error raised at phase 1 is an `exn:fail:syntax` that a phase-0 handler recognizes (Reference §1.1.9.3). Racket 9.1.0.4 widened the data such modules may quote (Reference §1.2.7). `syntax-shift-phase-level` re-targets a syntax constant to another phase (Guide §16.2.6.2).

### 6.7 Compared with Scala 3, Zig, Lean and Wing

| | Racket phases | Scala 3 level consistency | Zig `comptime` | Lean `meta` | Wing preflight/inflight |
| --- | --- | --- | --- | --- | --- |
| Unit of staging | Whole module instances per phase | Expressions inside `'{…}` / `${…}` | Values, parameters, blocks | Declarations | Every function, class, field |
| Same code usable in two stages | Yes, by requiring the module twice (`require` + `for-syntax`); two instances | Globals at any level; locals only at their own level | Yes: most code runs at either time | Import twice (`meta import`) | No (`unphased` rejected) |
| What crosses a stage | Syntax objects (with bindings); values only by being quoted into syntax (`#`#,p`) | Lifted values (`ToExpr`), quoted trees | Comptime-known values folded into code | Compiled code imported per phase | Values copied as JS literals; resources as clients |
| Isolation of compile-time state | Fresh instance per module expansion; internal effects discarded | Macro state is per compilation run | No I/O except `@embedFile`/`@import` | Arbitrary `IO`, invisible to Lake | Arbitrary Node I/O |
| Checked statically | A reference to a binding at the wrong phase is an unbound-identifier error | Level errors at compile time, extrusion at run time | Comptime-known errors | `meta` calls only `meta` | Phase in every type |

Sources for the other columns: [Scala §5.3](../scala3/metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle), [Zig §3](../zig/metaprogramming.md#3-compile-time-code-execution), [Lean](../lean4/metaprogramming.md#the-meta-phase), [Wing phases](../wing/phases.md#2-phase-modifiers) and [perspectives §2.9](../../perspectives/metaprogramming.md#29-deploy-time-as-a-stage-wings-preflight-and-inflight).

Two observations for a three-stage design ([design.md §8.1](../../design.md#81-three-stages)). First, Racket's phases are about *when code runs inside one build*, so a deploy stage like Wing's preflight is not a Racket phase; it is phase 0 of a different program (Racket's own analogue is a `main` submodule or a `#lang` whose module body builds data). Second, Racket's answer to "same code in two stages" is neither Wing's "never" nor Zig's "always, implicitly": it is "explicitly, by importing again, and you get a separate instance". That is the property that lets one helper library serve the compiler, the deploy step and the runtime without sharing state.

---

## 7. Languages: `#lang`, readers and interposition points

### 7.1 A module language controls the initial bindings

`(module name lang body ...)` starts with exactly the bindings `lang` exports. Removing `lambda` and renaming it is a one-line language. **(real, Guide §17.1)**

```racket
> (module raquet racket
    (provide (except-out (all-from-out racket) lambda)
             (rename-out [lambda function])))
> (module score 'raquet
    (map (function (points) (case points [(0) "love"] [(1) "fifteen"]
                                         [(2) "thirty"] [(3) "forty"]))
         (list 0 2)))
```

### 7.2 Interposition points

The expander inserts implicit identifiers wherever the source has no explicit form, and looks them up *in the module's own bindings* (Reference §1.2.3.2):

| Source shape | Implicit form inserted |
| --- | --- |
| A module body | `#%module-begin` wrapped around everything |
| `(e1 e2 ...)` whose head is not a macro or core form | `#%app` |
| A literal (number, string, ...) | `#%datum` |
| An unbound identifier | `#%top` |
| REPL input | `#%top-interaction` |

So a language can redefine function application, literals or the whole module. The Guide's lambda-calculus language restricts all four. **(real, Guide §17.1.1)**

```racket
> (module lambda-calculus racket
    (provide (rename-out [1-arg-lambda lambda]
                         [1-arg-app #%app]
                         [1-form-module-begin #%module-begin]
                         [no-literals #%datum]
                         [unbound-as-quoted #%top]))
    (define-syntax-rule (1-arg-lambda (x) expr) (lambda (x) expr))
    (define-syntax-rule (1-arg-app e1 e2) (#%app e1 e2))
    (define-syntax-rule (1-form-module-begin e) (#%module-begin e))
    (define-syntax (no-literals stx) (raise-syntax-error #f "no" stx))
    (define-syntax-rule (unbound-as-quoted . id) 'id))
> (module not-ok 'lambda-calculus
    (lambda (x) (x x x)))
eval:6:0: #%app: use does not match pattern: (#%app e1 e2)
  in: (#%app x x x)
> (module not-ok 'lambda-calculus
    10)
eval:7:0: #%datum: no
  in: (#%datum . 10)
```

`#%module-begin` sees the *whole* module before anything else expands it, which makes it the hook for whole-module analyses. Typed Racket's `#%module-begin` fully expands the module with `local-expand`, type-checks the core forms, then optimizes (*Languages as Libraries*, PLDI 2011, §4–5).

### 7.3 Readers: `#lang` chooses the parser too

`#lang name` resolves to `name/lang/reader` (or a `reader` submodule of `name`), which supplies `read-syntax`: a function from a character port to a `module` syntax object. A reader may parse anything. **(real, Guide §17.3.2)**

```racket
;; literal.rkt
#lang racket
(require syntax/strip-context)
(provide (rename-out [literal-read read]
                     [literal-read-syntax read-syntax]))
(define (literal-read in) (syntax->datum (literal-read-syntax #f in)))
(define (literal-read-syntax src in)
  (with-syntax ([str (port->string in)])
    (strip-context
     #'(module anything racket
         (provide data)
         (define data 'str)))))
```

```text
#lang reader "literal.rkt"
Technology!
System!
Perfect!
```

`syntax/module-reader` covers the common case (Racket's reader plus a chosen module language), and `get-info` lets a language answer queries from tools: its color lexer, indentation, toolbar buttons (Guide §17.3.5). That is how Scribble, Datalog, Rhombus and the teaching languages get editor support without DrRacket knowing their names.

### 7.4 The `#lang` protocol stays fixed

"The syntax of `#lang` simple ... is important because the syntax is inherently inflexible and non-extensible; the `#lang` protocol allows a language to refine and define syntax in a practically unconstrained way, but the `#lang` protocol itself must remain fixed so that various different tools can 'boot' into the extended world" (Guide §17.3.1). Every module, in every language, still expands to the same ~20 core forms (Reference §1.2.3.1), and modules in different languages link because they meet at that core. That is the precise sense of "languages as libraries".

---

## 8. A small typed `#lang` end to end (sketch)

The point of this section is the architecture, applied to an Alchemy-shaped problem: a module language whose resources are declared once, whose functions name the operations they perform, where uses are checked at compile time and an IAM-like policy is computed from them during expansion. Everything below is **(sketch)**: written for this page, not run.

### 8.1 The user's module

```racket
#lang infra
(resource photos S3.Bucket)
(resource thumbs S3.Bucket)
(handler make-thumb (key)
  (put thumbs key (resize (get photos key))))
```

### 8.2 The reader

```racket
;; infra/lang/reader.rkt — Racket's own reader, our module language
#lang s-exp syntax/module-reader
infra/main
```

### 8.3 Resource types and static bindings

`resource` binds the name twice: a run-time value (the resource handle) and a compile-time record that other macros read with `syntax-local-value`. This is exactly how `struct` publishes its accessors to `match` (Reference §5.7).

```racket
;; infra/main.rkt
#lang racket/base
(require (for-syntax racket/base syntax/parse))
(provide resource handler get put resize policy
         (rename-out [infra-module-begin #%module-begin]
                     [infra-app #%app]
                     [infra-datum #%datum]))

(begin-for-syntax
  ;; compile-time knowledge about each resource type
  (define resource-ops (hash 'S3.Bucket '(get put list)))
  (struct resource-info (type runtime-id))
  ;; the operations each handler uses, accumulated during expansion of this module
  (define used-ops (make-hash)))

(define-syntax (resource stx)
  (syntax-parse stx
    [(_ name:id type:id)
     #:fail-unless (hash-ref resource-ops (syntax-e #'type) #f) "unknown resource type"
     #:with rt (format-id #'name "~a/runtime" #'name)
     #'(begin
         (define rt (make-resource 'name 'type))
         (define-syntax name (resource-info 'type #'rt)))]))
```

### 8.4 Typed operations

```racket
(define-syntax (op stx op-name)
  (syntax-parse stx
    [(_ r:id arg ...)
     (define info (syntax-local-value #'r (λ () #f)))
     (unless (resource-info? info)
       (raise-syntax-error op-name "not a declared resource" stx #'r))
     (unless (memq op-name (hash-ref resource-ops (resource-info-type info)))
       (raise-syntax-error op-name
         (format "~a does not support ~a" (resource-info-type info) op-name) stx #'r))
     (hash-update! used-ops (current-handler) (λ (s) (cons (list op-name #'r) s)) '())
     #`(call-op '#,op-name #,(resource-info-runtime-id info) arg ...)]))
(define-syntax (get stx) (op stx 'get))
(define-syntax (put stx) (op stx 'put))
```

### 8.5 Interposition: forbid unknown calls and some literals

```racket
(define-syntax (infra-app stx)
  (syntax-parse stx
    [(_ f:id arg ...)
     #:fail-unless (memq (syntax-e #'f) '(resize string-append)) "calls only to whitelisted functions"
     #'(#%app f arg ...)]))
(define-syntax (infra-datum stx)
  (syntax-parse stx
    [(_ . s:string) #'(#%datum . s)]
    [(_ . x) (raise-syntax-error #f "only string literals are allowed" #'x)]))
```

### 8.6 Whole-module pass: expand, then emit the policy

`#%module-begin` expands the body first (so every `get`/`put` has run and recorded its use), then writes the computed policy into the module as data. `local-expand` with `'module-begin` is the standard technique; Typed Racket does the same before type checking.

```racket
(define-syntax (infra-module-begin stx)
  (syntax-parse stx
    [(_ form ...)
     (define expanded
       (local-expand #'(#%plain-module-begin form ...) 'module-begin '()))
     (define policy-datum
       (for/list ([(h uses) (in-hash used-ops)])
         (cons h (for/list ([u uses]) (list (car u) (syntax-e (cadr u)))))))
     (syntax-parse expanded
       [(mb body ...)
        #`(mb body ...
              (provide policy)
              (define policy '#,policy-datum))])]))
```

### 8.7 What a mistake looks like

Because errors are raised from macros with the user's syntax objects, they point at the user's source. Expected shape, following the `raise-syntax-error` format shown in §2.5:

```text
infra.rkt:5:23: put: S3.Queue does not support put
  at: jobs
  in: (put jobs key (resize (get photos key)))
```

### 8.8 What this shows, and its limits

| Need | Racket mechanism used |
| --- | --- |
| A language with its own rules | Module language + reader |
| Compile-time knowledge of declarations | Static bindings (`define-syntax` of a struct) read by `syntax-local-value` |
| A pass over the whole module | `#%module-begin` + `local-expand` |
| Restricting the base language | Not re-exporting forms; redefining `#%app`/`#%datum` |
| Errors in the user's terms | `raise-syntax-error` with the user's syntax; syntax classes |
| Output usable by other stages | A quoted datum provided from the module |

The limits are as instructive. The `used-ops` table is mutable phase-1 state, which is fine within one module's expansion (§6.4 gives each expansion a fresh instance), but it cannot see across modules: a handler that calls a helper in another module contributes nothing unless the helper's module also exports its uses as compile-time data. The analysis is syntactic, like Wing's `_liftMap` ([Wing phases §6.3](../wing/phases.md#63-lift-qualification)): a resource passed as an argument defeats it. Turnstile (§9) is the principled version of the same idea: make "which operations does this term use" part of each term's type.

---

## 9. Turnstile: type checking as macro expansion

### 9.1 The idea

A type checker walks a program, computes information, and rewrites the program if it checks, which is what a macro does. Turnstile (Chang, Knauth, Greenman, *Type Systems as Macros*, POPL 2017) gives each typed form a `define-typed-syntax` written like a bidirectional typing rule: `[⊢ e ≫ e- ⇒ τ]` means "expand `e` to `e-` and synthesize its type `τ`", `[⊢ e ≫ e- ⇐ τ]` means "check `e` against `τ`". Racket's lexical scope *is* the type environment, so there is no `[VAR]` rule (Turnstile Guide §1.2.1).

### 9.2 A complete simply typed language

**(real, Turnstile Guide §1.6)**

```racket
#lang turnstile
(provide → Int λ #%app #%datum + ann)
(define-base-type Int)
(define-type-constructor → #:arity > 0)
(define-primop + : (→ Int Int Int))

(define-typed-syntax (#%app e_fn e_arg ...) ≫
  [⊢ e_fn ≫ e_fn- ⇒ (~→ τ_in ... τ_out)]
  #:fail-unless (stx-length=? #'[τ_in ...] #'[e_arg ...])
                (format "arity mismatch, expected ~a args, given ~a"
                        (stx-length #'[τ_in ...]) #'[e_arg ...])
  [⊢ e_arg ≫ e_arg- ⇐ τ_in] ...
  --------
  [⊢ (#%app- e_fn- e_arg- ...) ⇒ τ_out])

(define-typed-syntax λ #:datum-literals (:)
  [(_ ([x:id : τ_in:type] ...) e) ≫
   [[x ≫ x- : τ_in.norm] ... ⊢ e ≫ e- ⇒ τ_out]
   -------
   [⊢ (λ- (x- ...) e-) ⇒ (→ τ_in.norm ... τ_out)]]
  [(_ (x:id ...) e) ⇐ (~→ τ_in ... τ_out) ≫
   [[x ≫ x- : τ_in] ... ⊢ e ≫ e- ⇐ τ_out]
   ---------
   [⊢ (λ- (x- ...) e-)]])

(define-typed-syntax (ann e (~datum :) τ:type) ≫
  [⊢ e ≫ e- ⇐ τ.norm]
  --------
  [⊢ e- ⇒ τ.norm])

(define-typed-syntax #%datum
  [(_ . n:integer) ≫ -------- [⊢ (#%datum- . n) ⇒ Int]]
  [(_ . x) ≫ -------- [#:error (type-error #:src #'x #:msg "Unsupported literal: ~v" #'x)]])
```

**(real, recorded output)**

```text
> (+ 1 (λ ([x : Int]) x))
eval:4:0: #%app: type mismatch: expected Int, given (→ Int Int)
  expression: (λ ((x : Int)) x)
> (λ (x) x)
eval:5:0: λ: no expected type, add annotations
```

The `#lang turnstile` module is a language in the §7 sense, so it composes: `STLC+SUB` writes `(extends STLC #:except #%datum +)`, installs a subtyping relation as `current-typecheck-relation`, and reuses `λ` and `#%app` unchanged (Turnstile Guide §1.7).

### 9.3 Dependent types as macros

Dependent types need evaluation during type checking, which Turnstile could not do: expansion of types and terms ran in one direction. Turnstile+ (Chang, Ballantyne, Turner, Bowman, *Dependent Type Systems as Macros*, POPL 2020) adds *normalization by macro expansion*: each reduction rule is a macro, and stuck terms carry a `'reflect-name` property so they re-enter the right reduction macro when they become redexes. A full-spectrum calculus (roughly the Calculus of Constructions with `Type : Type`) is a few rules. **(real, POPL 2020 Fig. 11)**

```racket
#lang Turnstile+
(define-type Π #:bind [X : Type] : Type -> Type)

(define-tyrule (#%app f e) ≫
  [⊢ f ≫ f- ⇒ (Π [X : τ1] τ2)]
  [⊢ e ≫ e- ⇐ τ1]
  ------------------------------------
  [⊢ (β f- e-) ⇒ (⇑ (subst e- X τ2))])

(define-tyrule (λ [x : τ] e) ≫
  [⊢ τ ≫ τ- ⇐ Type]
  [[x ≫ x- : τ-] ⊢ e ≫ e- ⇒ τ2]
  ------------------------------
  [⊢ (λ (x-) e-) ⇒ (Π [x- : τ-] τ2)])

(define-red β (#%app (λ (x) body) e) ~> (subst e x body))
```

The paper builds on this a dependently typed calculus with inductive types, then Cur, "a prototype proof assistant" with pattern matching, termination checking, sized types, a tactic language (`ntac`) and the notation DSL Olly, each a library. Two details matter for a verified language. Types and terms are checked by one mechanism (`define-tyrule` "does not actually know the difference between 'terms' or 'types'", §3). And because any library may add rules, the trusted core is whatever modules you imported: the paper shows a library that proves `(= false true)` with `assign`, then three mitigations, all macros: `define-axiom` marks terms, `print-assumptions` lists them (like Lean's `#print axioms`), and a `require/report` that warns when an import is not written in the trusted core language (§4.5). A Z3-checked axiom form (`define-axiom/z3`) uses Rosette and adds "of course, the solver must now be trusted".

### 9.4 Status

Turnstile ships as the `turnstile` package with documentation on docs.racket-lang.org; Turnstile+ and Cur are research artifacts (the POPL 2020 paper calls Cur "a prototype"). Rhombus adopted Turnstile's binding protocol for its *static information* layer "but without forcing an expansion order" (Rhombus OOPSLA 2023 §6; [rhombus](rhombus.md#6-static-information)). No production language in the Racket distribution is built on Turnstile; Typed Racket predates it and uses its own `#%module-begin`-driven checker.

---

## 10. Compile-time reflection on declarations

### 10.1 Static bindings are compile-time reflection

`struct` binds the type name as a transformer whose value is the struct's descriptor, constructor, predicate, accessors (in reverse order), mutators and supertype, as identifiers (Reference §5.7). `match`, `struct-copy`, `struct*` and subtype `struct` forms read it with `syntax-local-value`. A user can supply the same shape for something that is not a struct. **(real, Reference §5.7)**

```racket
> (define-syntax new-list
    (make-struct-info
     (λ () (list #f #'cons #'new-pair?
                 (list #'new-cdr #'new-car)
                 (list #f #f)
                 #t))))
> (match (list 1 2 3)
    [(new-list hd tl) (append tl (list hd))])
new pair?
new car
new cdr
'(2 3 1)
```

This is the closest Racket comes to mapped types: a macro reads a declaration's fields at compile time and generates new declarations (a "partial" struct, a JSON codec, a lens per field). It is reflection on *declarations*, not on types: there is no `keyof` and no type-level function, and the generated thing is a new set of definitions, not a type the checker reasons about. **(sketch)**

```racket
(define-syntax (define-partial stx)
  (syntax-parse stx
    [(_ new:id base:id)
     (define info (extract-struct-info (syntax-local-value #'base)))
     (define n (length (list-ref info 3)))             ; number of fields
     (define fields (generate-temporaries (build-list n values)))
     #`(struct new (#,@fields) #:transparent)]))       ; field names lost: §10.3
```

### 10.2 Local expansion and definition contexts

`local-expand` expands a sub-form in the current context and returns it, fully or stopped at given identifiers. **(real, Reference §12.4)**

```racket
> (define-syntax (show stx)
    (syntax-case stx ()
      [(_ x)
       (let ([partly (local-expand #'(hello x) 'expression (list #'do-print))]
             [fully  (local-expand #'(hello x) 'expression #f)])
         (printf "partly expanded: ~s\n" (syntax->datum partly))
         (printf "fully expanded: ~s\n" (syntax->datum fully))
         fully)]))
> (show 1)
partly expanded: (do-print "hello ~a" 1)
fully expanded: (printf "hello ~a" 1)
hello 1
```

`syntax-local-make-definition-context` and `syntax-local-bind-syntaxes` let a macro host a body in which users write definitions, macros included, that the macro then reinterprets (the class body turns `define` into fields and methods; `unit` turns them into exports). *Macros that Work Together* (Flatt, Culpepper, Darais, Findler, JFP 2012) is the model of these three facilities: compile-time bindings, partial expansion, and definition contexts. The expander enforces that a stashed local identifier is not used outside its region: the Reference's `stash-id`/`unstash-id` example produces `x: identifier used out of context` (Reference §1.2.3.6).

### 10.3 Limits

| Limit | Source |
| --- | --- |
| Struct info lists accessor *identifiers*, not field names; `make-struct-info` "field names are not well-defined", so derivations that need names use `prop:struct-field-info` | Reference §5.7 |
| Macros see syntax, not types; Typed Racket's types exist only inside its checker, and "expressions at compile-time — including computations that occur inside macros — are not checked" | TR Guide §8.6 |
| Macros defined in Typed Racket modules cannot be used from untyped modules, "because such uses can circumvent the protections of the type system" | TR Guide §8.6 |
| `local-expand` is protected: modules loaded under a weaker code inspector cannot call it | Guide §16.2.7 |
| Rhombus: "there's no way for a transformer to inspect a parsed Rhombus expression (except by escaping to Racket)" | Rhombus Guide §6.2 |

---

## 11. Derivation in practice

Racket has no `deriving` keyword; derivation is whatever macro the library author writes. A few built-in examples:

| Form | What it derives from one declaration |
| --- | --- |
| `struct` | Constructor, predicate, accessors, mutators, static info for `match`, a printer (`#:transparent`), `equal?`/hash (`#:transparent` or `prop:equal+hash`) |
| `serializable-struct` | All of the above plus a `deserialize-info:name-v0` binding provided from the module (Guide §8.4) |
| `define-generics` | A generic interface: dispatch, fallbacks, contracts (`racket/generic`) |
| `struct` with `#:property prop:...` | Any protocol whose property a library defines (`prop:procedure`, `prop:sequence`, `prop:evt`) |
| `define-contract-struct`, `struct/c` | Contracts over fields |
| Typed Racket `struct` | Types for the above, plus `make-predicate` for first-order types |

The serialization output shows what derivation generates. **(real, Guide §8.4)**

```racket
> (require racket/serialize)
> (serializable-struct posn (x y) #:transparent)
> (write (serialize (posn 1 2)))
((3) 1 ((#f . deserialize-info:posn-v0)) 0 () () (0 1 2))
```

---

## 12. DSL support in the ecosystem

| DSL | Technique | Notes |
| --- | --- | --- |
| `match` | Macro over static struct info; extensible with match expanders | Racket 9.2 fixed non-linear patterns under `...`, a change that "could cause existing code to fail" ([9.2 notes](https://blog.racket-lang.org/2026/05/racket-v9-2.html)) |
| `for` loops | Macros with *sequence syntax* that inline known sequences (`in-range`, `in-list`) | 9.1 added `#:on-length-mismatch` |
| Classes and units | Macros using definition contexts | Implemented "in a library and does not need any support from the core language" (racket-lang.org) |
| Typed Racket | `#lang` + `#%module-begin` + type checker + optimizer as a library | [type-system](type-system.md#4-typed-racket) |
| Scribble | A reader (`@`-expressions) plus module languages for documents | [tooling](tooling.md#5-scribble-documentation-as-programs) |
| Datalog, Algol 60, teaching languages | Custom readers | 9.3: `#lang` teaching languages reached parity with the Language dialog |
| Redex | Embedded language for reduction semantics and random testing | [verification](verification.md#4-redex-executable-semantics) |
| Rosette | A `#lang` whose forms are lifted to symbolic values | [rosette](rosette.md) |
| Rhombus | A reader (shrubbery) and a macro-extensible enforestation pass | [rhombus](rhombus.md) |

The CACM article frames the project goal as "programming languages that make the creation and use of embedded languages as convenient as the creation of libraries" (Felleisen et al., *A Programmable Programming Language*, CACM 2018).

---

## 13. Debugging macros

The macro stepper (in DrRacket, or `expand/step` and `expand-module/step` from `macro-debugger/stepper`) shows expansion "as a sequence of rewriting steps", with a syntax browser that colors identifiers by scope and shows properties and source locations ([macro-debugger docs](https://docs.racket-lang.org/macro-debugger/index.html)). It can hide steps from library macros so a user sees only their own. `syntax-local-introduce`, `syntax-debug-info` (scopes and candidate bindings of an identifier) and the set-of-scopes error messages (§5.6) cover most binding bugs. `expand` and `syntax->datum` work at the REPL. For phase bugs, the most common error is `unbound identifier ... also, no #%top syntax transformer is bound` when a template's binding exists at the wrong phase (Guide §16.2.6.2).

---

## 14. Limits, soundness and cost

| Concern | Racket's position |
| --- | --- |
| Termination of macros | None: a transformer is arbitrary Racket code; a looping macro hangs the compiler |
| Hermeticity of compile time | Internal effects are isolated per module expansion (§6.5); file and network I/O at phase 1 are allowed and not tracked; `raco make` tracks file dependencies of modules, plus any declared with compile-time `register-external-file` style hooks (not verified in detail for this page) |
| Trust | Macros and `#lang`s are trusted code; the expander guarantees binding structure, not semantics. Typed Racket is sound only because its contracts guard the boundary ([type-system](type-system.md#6-typeduntyped-boundaries-deep-shallow-optional)) |
| Compile time | Racket CS compiles to machine code; the ICFP 2019 paper reports longer build times than BC, partly because "cheap code" in BC "encouraged the generation of lots of code, often via macros" |
| Editor speed | DrRacket expands in the background; 9.3 disabled errortrace annotations in background expansion "for faster syntax checking" |
| Readability | `#lang` languages can make code unreadable to someone who does not know the language; Rhombus's shrubbery layer deliberately bounds what a macro can regroup ([rhombus](rhombus.md#3-shrubbery-notation)) |

---

## 15. Scorecard against the six goals

| Goal | Grade | Why |
| --- | --- | --- |
| Dependent types | **None** (Racket), **Partial** (Typed Racket, experimental), **Strong but research-only** (Turnstile+/Cur) | Racket is untyped. Typed Racket's `Refine` and dependent `->` with linear integer arithmetic are listed under "Experimental Features" and need `#:with-refinements` ([type-system](type-system.md#45-refinements-and-dependent-function-types-experimental)). Turnstile+ shows a full-spectrum dependent language as a library, but Cur is a prototype |
| Mapped types | **None** (types), **Partial** (declarations) | No type-level functions over records anywhere in the distribution. Macros can read a struct's static info and generate new declarations (§10.1), but field names are not guaranteed and nothing is a type |
| Runtime type reflection | **Partial** | Every value has a run-time tag; struct types are reflected through descriptors guarded by inspectors (§4.3); contracts are first-class values with names (`contract-name`); Typed Racket types are erased except where turned into contracts or `make-predicate` predicates (first-order only) |
| Runtime code reflection | **Partial** | Syntax objects with bindings are first-class run-time values (`quote-syntax`); `eval`, namespaces and `module->namespace` reflect modules; compiled closures are opaque, and a closure does not carry its syntax unless the programmer quoted it |
| Literal types | **Partial** | Typed Racket gives booleans, symbols and keywords singleton types by default, and numbers, strings and quoted values singleton types on request (`'foo`, `"GET"`); no computation over literal types (no template literals, no arithmetic) |
| Derived structural types | **Strong** (declarations), **Partial** (types) | `struct` and libraries derive constructors, predicates, accessors, codecs, match patterns and contracts from one declaration, and users write their own derivers as macros; Typed Racket types are derived only for what its own forms declare |

The six goals mostly concern types, and Racket's strength is one level below them: Racket is where the *machinery* for building a language with these features is most complete. Typed Racket, Turnstile+ and Rhombus are three demonstrations that the machinery carries a real type system.

---

## 16. Options this suggests

Phrased as options with their costs, not recommendations.

| Option | From | Cost / trade-off |
| --- | --- | --- |
| Hygiene by sets of scopes, including binding spaces as interned scopes | §5 | Users must learn scope-based errors; implementation is simpler than renaming, per the paper |
| Separate module instances per stage, with internal compile-time effects discarded | §6.4–6.5 | Requires an explicit "import for stage n" form; a helper used in two stages is instantiated twice |
| Phase-shifting imports (`for-syntax`, `for-template`) as the *only* way stages share code | §6.2–6.3 | Negative phases confuse users; error messages say "unbound" for phase mismatches |
| `#lang` as a fixed protocol, with interposition points (`#%module-begin`, `#%app`, `#%datum`) | §7 | A language can redefine application and literals; readers can parse anything; tooling must query the language |
| Whole-module pass via `#%module-begin` + full local expansion | §7.2, §8.6 | Each module is expanded before analysis, so analyses see core forms only |
| Static bindings as the compile-time reflection API on declarations | §10.1 | Untyped protocol (lists of identifiers); field names not guaranteed |
| Typing rules written as macros (Turnstile), with axiom marking and trusted-core import checks | §9 | Trusted base grows with every imported rule unless the language restricts imports |
| Syntax classes with descriptions, progress-ordered error reporting | §2.6 | Pattern authors must name grammar categories for good errors |
| Contracts on macro arguments (`expr/c`) | §2.6 | Run-time checks inserted by macros |

## Questions this raises

1. Racket's phases isolate compile time *within* a build. Should a deploy stage be a phase (a stage the compiler runs and isolates) or a separate program the build emits ([design.md §8.1](../../design.md#81-three-stages), [open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))?
2. If typing rules are macros (Turnstile), the checker and the macro system are one engine. Is that compatible with a small kernel that re-checks everything ([design.md §9.2](../../design.md#92-trust))? Turnstile+'s answer is "mark axioms and police imports", not "re-check".
3. Static bindings give compile-time reflection on declarations but not on types. Is the right primitive a typed version of `syntax-local-value` that returns a declaration's structure *and* its type?
4. Racket deliberately keeps the `#lang` protocol fixed and everything else extensible. Which fixed protocol would a new language need for its content-addressed store ([design.md §13.1](../../design.md#131-identity))?

---

## Sources

All fetched 2026-12-20 unless noted.

Racket Guide (docs.racket-lang.org/guide, Racket 9.3), read in full: [16 Macros](https://docs.racket-lang.org/guide/macros.html) and every subsection ([pattern-macros](https://docs.racket-lang.org/guide/pattern-macros.html), [proc-macros](https://docs.racket-lang.org/guide/proc-macros.html), [stx-obj](https://docs.racket-lang.org/guide/stx-obj.html), [macro-transformers](https://docs.racket-lang.org/guide/macro-transformers.html), [syntax-case](https://docs.racket-lang.org/guide/syntax-case.html), [with-syntax](https://docs.racket-lang.org/guide/with-syntax.html), [stx-phases](https://docs.racket-lang.org/guide/stx-phases.html), [phases](https://docs.racket-lang.org/guide/phases.html), [stx-certs](https://docs.racket-lang.org/guide/stx-certs.html), [macro-module](https://docs.racket-lang.org/guide/macro-module.html)); [17 Creating Languages](https://docs.racket-lang.org/guide/languages.html) and subsections (module-languages, hash-reader, hash-languages, hash-lang syntax, hash-lang reader, syntax/module-reader, language-collection, language-get-info, module-runtime-config); [15 Reflection and Dynamic Evaluation](https://docs.racket-lang.org/guide/reflection.html) (eval, mk-namespace, load, code-inspectors); [8.4 Serialization](https://docs.racket-lang.org/guide/serialization.html); [6 Modules](https://docs.racket-lang.org/guide/modules.html) (all subsections).

Racket Reference, read in full: [1.2 Syntax Model](https://docs.racket-lang.org/reference/syntax-model.html); [1.1 Evaluation Model](https://docs.racket-lang.org/reference/eval-model.html) §1.1.9 (modules, phases, separate compilation guarantee, cross-phase persistence); [12.4 Syntax Transformers](https://docs.racket-lang.org/reference/stxtrans.html) (local-expand, definition contexts, syntax-local-value; require/provide transformers skimmed); [5.7 Structure Type Transformer Binding](https://docs.racket-lang.org/reference/structinfo.html); [14.9 Structure Inspectors](https://docs.racket-lang.org/reference/inspectors.html); [14.1 Namespaces](https://docs.racket-lang.org/reference/Namespaces.html) and [14.2 Evaluation and Compilation](https://docs.racket-lang.org/reference/eval.html) (skimmed for API names); [12 Macros](https://docs.racket-lang.org/reference/Macros.html) chapter pages stxops, stxcmp, stxprops, stx-patterns, stxparam, phase_space, syntax-util, Serializing Syntax (skimmed).

syntax/parse: [Introduction](https://docs.racket-lang.org/syntax/stxparse-intro.html) (read in full), examples (exprc, state, optional/keyword arguments, phases), [Specifying Syntax](https://docs.racket-lang.org/syntax/stxparse-specifying.html) and [Patterns](https://docs.racket-lang.org/syntax/stxparse-patterns.html) (skimmed).

Turnstile: [index](https://docs.racket-lang.org/turnstile/index.html), [The Turnstile Guide](https://docs.racket-lang.org/turnstile/The_Turnstile_Guide.html) (read in full), [Reference](https://docs.racket-lang.org/turnstile/The_Turnstile_Reference.html) (skimmed).

Macro debugger: [docs](https://docs.racket-lang.org/macro-debugger/index.html).

Papers (PDFs converted to text; extent noted):
- Flatt, *Composable and Compilable Macros: You Want it When?*, ICFP 2002, [PDF](https://www.cs.utah.edu/plt/publications/macromod.pdf): §1–2 read in full, rest skimmed.
- Flatt, *Binding as Sets of Scopes*, POPL 2016, [PDF](https://www.cs.utah.edu/plt/publications/popl16-f.pdf): §1–5 read in full, §6 model skimmed.
- Flatt, Culpepper, Darais, Findler, *Macros that Work Together*, JFP 2012, [draft PDF](https://www.cs.utah.edu/plt/publications/jfp12-draft-fcdf.pdf): abstract and introduction read; model sections not read.
- Tobin-Hochstadt et al., *Languages as Libraries*, PLDI 2011, [PDF](https://www2.ccs.neu.edu/racket/pubs/pldi11-thacff.pdf): abstract, §2 (local-expand, #%module-begin), §6 (require/typed), §7 (speedups) read.
- Culpepper, Felleisen, *Fortifying Macros*, ICFP 2010, [PDF](https://www2.ccs.neu.edu/racket/pubs/icfp10-cf.pdf): abstract and §1 read; the syntax/parse docs used for the rest.
- Chang, Knauth, Greenman, *Type Systems as Macros*, POPL 2017, [PDF](https://www.ccs.neu.edu/home/stchang/pubs/ckg-popl2017.pdf): abstract and introduction read; the Turnstile Guide used for code.
- Chang, Ballantyne, Turner, Bowman, *Dependent Type Systems as Macros*, POPL 2020, [PDF](https://www.ccs.neu.edu/home/stchang/pubs/cbtb-popl2020.pdf): §1, §3.4–§4.5 read; §5–6 (Cur, ntac, Olly) skimmed.
- Felleisen et al., *A Programmable Programming Language*, CACM 2018, [draft PDF](https://www2.ccs.neu.edu/racket/pubs/fffkbmt-cacm18.pdf): abstract and §1 read.
- Flatt et al., *Rebuilding Racket on Chez Scheme*, ICFP 2019, [PDF](https://www.cs.utah.edu/plt/publications/icfp19-fddkmstz.pdf): used for expander-maintainer and build-time quotes.
- Flatt et al., *Rhombus*, OOPSLA 2023: see [rhombus](rhombus.md#sources).

Release notes: [Racket v9.0](https://blog.racket-lang.org/2025/11/racket-v9-0.html), [v9.1](https://blog.racket-lang.org/2026/02/racket-v9-1.html), [v9.2](https://blog.racket-lang.org/2026/05/racket-v9-2.html), [v9.3](https://blog.racket-lang.org/2026/08/racket-v9-3.html).

In this repo: [perspectives/metaprogramming.md](../../perspectives/metaprogramming.md) (§2.5, §2.9), [Scala 3 metaprogramming](../scala3/metaprogramming.md), [Zig metaprogramming](../zig/metaprogramming.md), [Lean 4 metaprogramming](../lean4/metaprogramming.md), [Wing phases](../wing/phases.md), [design.md](../../design.md).

Not verified: the §8 `#lang infra` sketch and its error output were not run; the `define-getter`/`define-partial` sketches use `format-id` from `racket/syntax` and were not compiled; how `raco make` tracks compile-time file reads was not checked.
